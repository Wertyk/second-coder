import { defaults } from "../../application/config/defaults";
import { INVALID_CODE, type CompiledSpec, type SyntheticExample } from "../../domain/codebook/types";
import { estimateTokens } from "../../domain/compile/prompting/batching";
import { buildSystemPrompt } from "../../domain/compile/prompting/system";
import { shuffle } from "../../domain/shared/rng";
import type { TeacherCall } from "../../infrastructure/ai/teacher";
import { demoCodebook } from "../demo/codebook";
import { evaluate, type Evaluation, type MeasuredCall } from "./evaluate";
import { rewritePrompt } from "./rewrite";
import { isSyntheticUsable, syntheticSeed, type SyntheticSet } from "./synthetic";
import type { TeacherModel } from "./teacherModels";

export const experiments = {
  S1: "First call and warm latency",
  S2: "Single-row enum on train and validation",
  S3: "Single-row JSON with evidence",
  S4: "Batch JSON with evidence",
  S5: "System prompt prefill",
  S6: "Batch test–retest",
  S7: "One teacher rewrite",
  S8: "Two concurrent batch calls",
} as const;

export type ExperimentId = keyof typeof experiments;

export interface ExperimentResult {
  id: ExperimentId;
  timestamp: string;
  evaluations: Record<string, Evaluation>;
  details?: Record<string, number | string | null | string[]>;
  rewrite?: CompiledSpec;
  teacherCall?: TeacherCall;
}

const baseline = buildSystemPrompt(demoCodebook);
const enumBaseline = buildSystemPrompt(demoCodebook, undefined, [], "enum");

function percentile(values: readonly number[], p: number) {
  const sorted = [...values].sort((a, b) => a - b);
  const index = (sorted.length - 1) * p;
  const lower = sorted[Math.floor(index)];
  return lower + (sorted[Math.ceil(index)] - lower) * (index % 1);
}

function prefillPrompt(target: 600 | 2400) {
  const core = estimateTokens(baseline) < 590 ? baseline : buildSystemPrompt({
    ...demoCodebook,
    codes: demoCodebook.codes.map(code => ({ ...code, include: [], exclude: [], examples: [] })),
  });
  const [body, output] = core.split("\nOUTPUT\n");
  const pad = "\n\nIgnore the following padding.\n";
  const chars = Math.floor(target * defaults.chars_per_token / 1.15) - (core.length + pad.length + 1);
  if (chars < 0) throw new Error("The prefill baseline is too long for the 600-token condition.");
  const filler = "Waves rolled to the shore. Clouds drifted over the hills. Leaves rustled on the path. ";
  return `${body}${pad}${filler.repeat(Math.ceil(chars / filler.length)).slice(0, chars)}\n\nOUTPUT\n${output}`;
}

export async function runExperiment(
  id: ExperimentId, data: SyntheticSet, history: readonly ExperimentResult[],
  onCall: (call: MeasuredCall) => void,
  onTeacher: (call: TeacherCall) => void,
  teacherModel: TeacherModel = defaults.teacher_model,
): Promise<ExperimentResult> {
  if (!isSyntheticUsable(data)) throw new Error("Each split needs at least three valid answers per class.");
  const timestamp = new Date().toISOString();
  const train = shuffle(data.items.filter(row => row.split === "train" && !row.excluded), syntheticSeed);
  const val = shuffle(data.items.filter(row => row.split === "val" && !row.excluded), syntheticSeed);
  const prior = (step: ExperimentId) => history.findLast(result => result.id === step);
  const batchSize = defaults.coder_batch_size;

  function json(rows: readonly SyntheticExample[], size: number, systemPrompt = baseline, retry = true) {
    return evaluate(rows, { systemPrompt, batchSize: size, mode: "batch", retry }, onCall);
  }

  switch (id) {
    case "S1": {
      const measured = await json(Array<SyntheticExample>(10).fill(val[0]), 1, baseline, false);
      const warm = measured.calls.slice(1).filter(call => !call.error).map(call => call.latencyMs);
      return { id, timestamp, evaluations: { latency: measured }, details: {
        coldMs: measured.calls[0].error ? null : measured.calls[0].latencyMs,
        warmMedianMs: warm.length ? percentile(warm, 0.5) : null,
        warmP90Ms: warm.length ? percentile(warm, 0.9) : null,
      } };
    }
    case "S2": {
      const options = { systemPrompt: enumBaseline, batchSize: 1, mode: "enum", retry: false } as const;
      return { id, timestamp, evaluations: {
        train: await evaluate(train, options, onCall),
        val: await evaluate(val, options, onCall),
      } };
    }
    case "S3":
      return { id, timestamp, evaluations: { val: await json(val, 1) } };
    case "S4":
      return { id, timestamp, evaluations: { val: await json(val, batchSize) } };
    case "S5": {
      const sample = val.slice(0, 10);
      const short = await json(sample, 1, prefillPrompt(600), false);
      const long = await json(sample, 1, prefillPrompt(2400), false);
      const paired = long.calls.flatMap((call, i) => call.error || short.calls[i].error
        ? [] : [call.latencyMs - short.calls[i].latencyMs]);
      return { id, timestamp, evaluations: { "600 tokens": short, "2,400 tokens": long }, details: {
        pairedCalls: paired.length,
        medianAddedMs: paired.length ? percentile(paired, 0.5) : null,
        medianMsPerEstimatedToken: paired.length ? percentile(paired, 0.5) / 1800 : null,
      } };
    }
    case "S6": {
      const original = prior("S4")?.evaluations.val;
      if (!original) throw new Error("Run S4 before measuring test–retest.");
      const repeat = await json(val, batchSize);
      const originalLabels = new Map(original.predictions.map(answer => [answer.rowId, answer.code]));
      const flips = repeat.predictions.filter(answer => originalLabels.get(answer.rowId) !== answer.code).length;
      const validAgreements = repeat.predictions.filter(answer =>
        answer.code !== INVALID_CODE && originalLabels.get(answer.rowId) === answer.code,
      ).length;
      const comparable = ![...original.calls, ...repeat.calls].some(call => call.error);
      return { id, timestamp, evaluations: { val: repeat }, details: {
        flips,
        agreement: comparable ? validAgreements / val.length : null,
        compileMinDeltaItems: comparable ? Math.ceil(flips * 1.5) : null,
      } };
    }
    case "S7": {
      const training = prior("S2")?.evaluations.train;
      const base = prior("S4")?.evaluations.val;
      if (!training || !base) throw new Error("Run S2 and S4 before rewriting.");
      if (training.calls.some(call => call.error) || base.calls.some(call => call.error)) {
        throw new Error("Rerun S2 and S4 successfully before rewriting.");
      }
      const previous = prior("S7");
      if (history.filter(result => result.id === "S7").length >= 2) throw new Error("Both rewrite attempts are already recorded.");
      let teacherCall: ExperimentResult["teacherCall"];
      const rewrite = await rewritePrompt(train, training.predictions, call => {
        teacherCall = call;
        onTeacher(teacherCall);
      }, teacherModel, previous?.rewrite);
      const rewritten = await json(val, batchSize, rewrite.systemPrompt);
      return { id, timestamp, evaluations: { val: rewritten }, rewrite: rewrite.spec, teacherCall, details: {
        attempt: previous ? 2 : 1, valCorrectDelta: rewritten.correct - base.correct,
        baselineCorrect: base.correct, trimmed: rewrite.trimmed,
      } };
    }
    case "S8": {
      const shortRows = val.filter(row => estimateTokens(row.text) <= 150).slice(0, 2 * batchSize);
      return { id, timestamp, evaluations: { val: await evaluate(shortRows, {
        systemPrompt: baseline, batchSize, mode: "batch", retry: false, concurrent: true,
      }, onCall) } };
    }
  }
}

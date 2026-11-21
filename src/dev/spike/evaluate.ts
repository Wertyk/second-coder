import { spikeAudit, spikeCall } from "./audit";
import { defaults } from "../../application/config/defaults";
import { codeIds, INVALID_CODE, type SyntheticExample } from "../../domain/codebook/types";
import { estimateTokens, packBatches, rowBudget } from "../../domain/compile/prompting/batching";
import { buildUserPrompt, parseBatchOutput, type OutputSpec, type ParsedAnswer } from "../../domain/compile/prompting/output";
import { accuracy, cohenKappa } from "../../domain/reliability/kappa";
import { prepareLocalCoder, runGuardedLocal, type InferenceResult, type LocalCoderHandle } from "../../infrastructure/ai/invoke";
import { describeError, type InferenceError } from "../../infrastructure/ai/errors";
import { mapOutputSchema } from "../../infrastructure/ai/schemaMapper";
import { demoCodebook } from "../demo/codebook";

interface Answer extends ParsedAnswer {
  expected: string;
  kind: SyntheticExample["kind"];
}

export interface MeasuredCall {
  phase: "initial" | "retry";
  latencyMs: number;
  inferenceSource: InferenceResult["inferenceSource"];
  validJson: boolean;
  validOutput: boolean;
  accuracy: number;
  answers: Answer[];
  error?: InferenceError;
}

interface Options {
  systemPrompt: string;
  batchSize: number;
  mode: "batch" | "enum";
  retry?: boolean;
  concurrent?: boolean;
}

const tokenConfig = {
  nanoTokenLimit: defaults.nano_token_limit,
  tokenSafety: defaults.token_safety,
  maxBatchInputTokens: defaults.max_batch_input_tokens,
  charsPerToken: defaults.chars_per_token,
};

function summarize(calls: readonly MeasuredCall[], predictions: readonly Answer[], elapsedMs: number, options: Options) {
  const primary = calls.filter(call => call.phase === "initial");
  const firstPass = primary.flatMap(call => call.answers);
  const countCorrect = (answers: readonly Answer[]) => answers.filter(answer => answer.code === answer.expected).length;
  const position = Array.from({ length: Math.max(...primary.map(call => call.answers.length)) }, (_, i) => {
    const answers = primary.flatMap(call => call.answers.slice(i, i + 1));
    return { position: i + 1, n: answers.length, accuracy: countCorrect(answers) / answers.length };
  });
  const byKind = Object.fromEntries([...new Set(predictions.map(answer => answer.kind))].map(kind => {
    const answers = predictions.filter(answer => answer.kind === kind);
    return [kind, { n: answers.length, accuracy: countCorrect(answers) / answers.length }];
  }));
  return {
    mode: options.mode,
    batchSize: options.batchSize,
    systemTokens: estimateTokens(options.systemPrompt),
    elapsedMs,
    rowsPerSecond: predictions.length / (elapsedMs / 1000),
    correct: countCorrect(predictions),
    accuracy: accuracy(predictions.map(item => item.expected), predictions.map(item => item.code)),
    kappa: cohenKappa(predictions.map(item => item.expected), predictions.map(item => item.code)).kappa,
    firstPassAccuracy: countCorrect(firstPass) / firstPass.length,
    validJsonRate: primary.filter(call => call.validJson).length / primary.length,
    validOutputRate: primary.filter(call => call.validOutput).length / primary.length,
    invalidRate: firstPass.filter(answer => answer.code === INVALID_CODE).length / firstPass.length,
    sourceCounts: Object.fromEntries([...new Set(calls.map(call => call.inferenceSource))]
      .map(source => [source ?? "unknown", calls.filter(call => call.inferenceSource === source).length])),
    position,
    byKind,
    predictions,
    calls,
  };
}

export type Evaluation = ReturnType<typeof summarize>;

export async function evaluate(
  rows: readonly SyntheticExample[],
  options: Options,
  onCall: (call: MeasuredCall) => void,
): Promise<Evaluation> {
  const { batchSize, mode, systemPrompt, retry = true, concurrent = false } = options;
  const bySize = new Map<number, { spec: OutputSpec; schema: ReturnType<typeof mapOutputSchema>; tokens: number }>();
  const codes = codeIds(demoCodebook);

  function constraint(n: number) {
    const cached = bySize.get(n);
    if (cached) return cached;
    const spec: OutputSpec = mode === "enum" ? { mode, codes, n: 1, evidence: false } : { mode, codes, n, evidence: true };
    const schema = mapOutputSchema(spec);
    const value = { spec, schema, tokens: estimateTokens(JSON.stringify(schema)) };
    bySize.set(n, value);
    return value;
  }

  const coders = new Map<number, LocalCoderHandle>();
  const calls: MeasuredCall[] = [];
  async function measure(batch: readonly SyntheticExample[], phase: MeasuredCall["phase"]) {
    const { spec, schema } = constraint(batch.length);
    const start = performance.now();
    let result: InferenceResult | undefined;
    let error: InferenceError | undefined;
    let parsed: ReturnType<typeof parseBatchOutput> | undefined;
    try {
      const coder = coders.get(batch.length) ?? prepareLocalCoder(systemPrompt, { kind: "structured", schema });
      const feature = phase === "retry" ? "evaluate/retry" : "evaluate";
      result = await runGuardedLocal(coder, buildUserPrompt(batch), spikeCall(feature, "localCoder", batch.length), spikeAudit,
        text => parseBatchOutput(text, batch, spec).validOutput ? "ok" : "invalid", { allowConcurrentDevice: concurrent });
      parsed = parseBatchOutput(result.text, batch, spec);
      if (!concurrent) coders.set(batch.length, coder);
    } catch (cause) {
      error = describeError(cause);
      if (error.code === "unexpected-inference-source") throw cause;
    }
    const answers = batch.map((row, i): Answer => ({
      ...(parsed?.items[i] ?? { rowId: row.id, code: INVALID_CODE }),
      expected: row.code,
      kind: row.kind,
    }));
    const call: MeasuredCall = {
      phase,
      latencyMs: result?.latencyMs ?? performance.now() - start,
      inferenceSource: result?.inferenceSource ?? null,
      validJson: parsed?.validJson ?? false,
      validOutput: result?.validOutput ?? false,
      accuracy: answers.filter(answer => answer.code === answer.expected).length / answers.length,
      answers,
      error,
    };
    calls.push(call);
    onCall(call);
    return answers;
  }

  const batches = packBatches(rows, batchSize, n => rowBudget(
    { ...tokenConfig, nanoEvidence: mode === "batch" },
    estimateTokens(systemPrompt), constraint(n).tokens, n,
  ));
  if (!batches.length) throw new Error("No synthetic examples were selected.");
  if (concurrent && (batches.length !== 2 || batches.some(batch => batch.length !== batchSize))) {
    throw new Error("S8 requires two full batches that fit the row budget.");
  }
  const start = performance.now();
  const predictions: Answer[] = [];

  if (concurrent) {
    // An SDK instance destroys its prior session when creating a new one.
    predictions.push(...(await Promise.all(batches.map(batch => measure(batch, "initial")))).flat());
  } else {
    for (const batch of batches) {
      const initial = await measure(batch, "initial");
      const canRetry = retry && mode === "batch" && !calls.at(-1)?.error;
      for (const [i, answer] of initial.entries()) {
        if (canRetry && answer.code === INVALID_CODE) {
          const [retried] = await measure([batch[i]], "retry");
          predictions.push(retried);
        } else {
          predictions.push(answer);
        }
      }
    }
  }

  return summarize(calls, predictions, performance.now() - start, options);
}

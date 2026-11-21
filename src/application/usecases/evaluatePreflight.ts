import type { CodeId, CompiledPrompt, SyntheticExample } from "../../domain/codebook/types";
import { preflightMetrics, weakCodes } from "../../domain/compile/metrics";
import type { PreflightIteration, StressSet } from "../../domain/compile/report";
import { markCodebook, markSynthetic, type SyntheticText } from "../../domain/privacy/brands";
import { shuffle } from "../../domain/shared/rng";
import type { CoderPort, CodingOptions } from "../ports/coding";
import type { AppConfig } from "../ports/config";
import type { CallControl, PreflightProgress } from "../ports/preflight";
import type { ClockPort } from "../ports/runtime";

export async function evaluatePreflight(
  prompt: CompiledPrompt, ignoredChanges: string[],
  { train: training, val: validation }: Pick<StressSet, "train" | "val">,
  coder: CoderPort<SyntheticText>, options: {
    codeIds: readonly CodeId[];
    config: AppConfig;
    clock: ClockPort;
    seed: number;
    onDevice: boolean;
    control: CallControl;
    update(patch: Partial<PreflightProgress>): void;
  },
) {
  const { codeIds, config, clock, seed, onDevice, control, update } = options;
  const train = training.filter(row => !prompt.spec.fewShotIds.includes(row.id));
  const start = clock.now();
  const rowsTotal = train.length + validation.length;
  const sources = { on_device: 0, in_cloud: 0 };
  let rowsDone = 0;
  let nanoCalls = 0;
  let nanoRowsDone = 0;
  let nanoCodingMs = 0;
  update({
    stage: prompt.version ? "recheck" : "code", iteration: prompt.version,
    rowsDone, rowsTotal, rowsPerSecond: undefined, source: undefined, standIn: !onDevice,
    model: onDevice ? "Nano" : config.demo_cloud_model,
  });
  const codingOptions: CodingOptions = {
    projectId: control.projectId,
    signal: control.signal,
    beforeAttempt: control.beforeAttempt,
    onAttempt: (model, source) => update({ model, source, standIn: source === "in_cloud" || (!source && !onDevice) }),
    onCall: ({ model, source, items, finishedRows, latencyMs }) => {
      sources[source] += items;
      if (source === "on_device") {
        nanoCalls++;
        if (Number.isFinite(latencyMs) && latencyMs > 0) {
          nanoCodingMs += latencyMs;
          nanoRowsDone += finishedRows;
        }
      }
      rowsDone += finishedRows;
      const rate = source === "on_device" && nanoCodingMs >= 1_000 ? nanoRowsDone / (nanoCodingMs / 1_000) : undefined;
      const rowsPerSecond = rate !== undefined && Number.isFinite(rate) && rate > 0 ? rate : undefined;
      update({ model, source, standIn: source === "in_cloud", rowsDone, rowsPerSecond });
    },
  };
  async function label(rows: SyntheticExample[]) {
    await codingOptions.beforeAttempt?.();
    const inputs = shuffle(rows, seed).map((row, idx) => ({ idx, rowId: row.id, text: markSynthetic(row.text) }));
    return coder.code({ id: prompt.id, systemPrompt: markCodebook(prompt.systemPrompt), codes: codeIds }, inputs, codingOptions);
  }
  const trainOutput = await label(train);
  const valOutput = await label(validation);
  control.signal?.throwIfAborted();
  if (prompt.version === 0) update({ stage: "weak", rowsDone: 0, rowsTotal: 0, rowsPerSecond: undefined });
  const trainMetrics = preflightMetrics(train, trainOutput, codeIds);
  const val = preflightMetrics(validation, valOutput, codeIds);
  const weak = weakCodes(trainMetrics, config.preflight_min_recall);
  // Count returned rows as a fallback for ports that provide no progress callbacks.
  for (const source of ["on_device", "in_cloud"] as const) {
    sources[source] ||= [...trainOutput, ...valOutput].filter(answer => answer.source === source).length;
  }
  const iteration: PreflightIteration = {
    prompt, train: trainMetrics, val, weak, ignoredChanges, accepted: false,
    msPerRow: rowsTotal ? (clock.now() - start) / rowsTotal : 0,
    nanoCalls, onDeviceCount: sources.on_device, inCloudCount: sources.in_cloud,
  };
  return { iteration, trainOutput, correct: val.correct, tokens: prompt.systemTokensEst };
}

export type StopReason = "PASSED_PREFLIGHT" | "TARGET" | "PLATEAU" | "MAX_ITERS" | "CLOUD_ERROR";

export function selectBest<T extends { correct: number; tokens: number }>(best: T, candidate: T, minDelta: number): T {
  const delta = candidate.correct - best.correct;
  return delta >= minDelta && (delta > 0 || candidate.tokens < best.tokens) ? candidate : best;
}

export function shouldStop(
  state: { iterationCount: number; weakCount: number; bestAccuracy: number; rejected: number; cloudError: boolean },
  config: { maxIterations: number; patience: number; targetAccuracy: number },
): StopReason | undefined {
  if (state.iterationCount === 1 && state.weakCount === 0) return "PASSED_PREFLIGHT";
  if (state.cloudError) return "CLOUD_ERROR";
  if (state.iterationCount > 1 && (state.bestAccuracy >= config.targetAccuracy || state.weakCount === 0)) return "TARGET";
  if (state.rejected >= config.patience) return "PLATEAU";
  if (state.iterationCount >= config.maxIterations) return "MAX_ITERS";
}

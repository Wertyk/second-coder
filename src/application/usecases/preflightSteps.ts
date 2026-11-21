import { TeacherRequestError, type PreflightCheckpoints, type PreflightStage, type PreflightStepResults,
  type SavedPreflight } from "../ports/preflight";

export function preflightSteps(
  store: PreflightCheckpoints | undefined, saved: SavedPreflight | undefined, signal: AbortSignal,
) {
  return async function runStep<K extends keyof PreflightStepResults>(
    kind: K, key: string, action: () => Promise<PreflightStepResults[K]>, cloudStage?: PreflightStage,
  ): Promise<PreflightStepResults[K]> {
    signal.throwIfAborted();
    const completed: Record<string, PreflightStepResults[K]> | undefined = saved?.results[kind];
    if (completed && Object.hasOwn(completed, key)) return completed[key];

    if (store && saved && cloudStage) {
      saved.waiting = { stage: cloudStage, key };
      await store.save(saved);
    }
    signal.throwIfAborted();
    const result = await action().catch(async (error: unknown) => {
      if (store && saved && error instanceof TeacherRequestError) {
        (saved.failedTeacherRequests ??= []).push(error.provenance);
        await store.save(saved);
      }
      throw error;
    });
    signal.throwIfAborted();
    if (store && saved && completed) {
      completed[key] = result;
      if (cloudStage) delete saved.waiting;
      await store.save(saved);
    }
    return result;
  };
}

import type { ConnectivityPort } from "../ports/browser";
import type { PreflightProgress } from "../ports/preflight";

export function preflightControl(
  connectivity: ConnectivityPort,
  onWait: (reason: PreflightProgress["wait"]) => void,
  queueOffline?: (signal: AbortSignal) => Promise<void>,
) {
  const controller = new AbortController();
  const { signal } = controller;
  const listeners = new Set<() => void>();
  let paused = false;

  async function checkpoint(online = false) {
    signal.throwIfAborted();
    const reason = () => paused ? "paused" : online && !connectivity.isOnline() ? "offline" : undefined;
    if (!reason()) return;
    await new Promise<void>((resolve, reject) => {
      const abort = () => finish(() => reject(signal.reason));
      let queued = false;
      const changed = () => {
        if (finished) return;
        if (online && !connectivity.isOnline() && queueOffline && !queued) {
          queued = true;
          void queueOffline(signal).then(() => {
            queued = false;
            changed();
          }, error => finish(() => reject(error)));
        }
        const wait = reason();
        if (wait) onWait(wait);
        else if (!queued) finish(resolve);
      };
      let finished = false;
      const unsubscribe = connectivity.subscribe(() => queueMicrotask(changed));
      function finish(complete: () => void) {
        if (finished) return;
        finished = true;
        listeners.delete(changed);
        unsubscribe();
        signal.removeEventListener("abort", abort);
        onWait(undefined);
        complete();
      }
      listeners.add(changed);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      else changed();
    });
    signal.throwIfAborted();
  }

  function setPaused(value: boolean) {
    paused = value;
    for (const listen of listeners) listen();
  }

  return { signal, checkpoint, pause: () => setPaused(true), resume: () => setPaused(false), cancel: () => controller.abort() };
}

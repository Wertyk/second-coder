import type { DeviceModelPort, NanoAvailability, NanoIssue, NanoState } from "../../../application/ports/deviceModel";
import { getDeviceAvailability } from "../deviceIO";
type DownloadStarter = (progress: (value: number) => void) => Promise<void>;

export function createNanoMachine(startDownload?: DownloadStarter): DeviceModelPort & { dispose(): void } {
  let current: NanoState = { kind: "checking" };
  let pendingCheck: Promise<NanoState> | undefined;
  let download: Promise<void> | undefined;
  let poll: ReturnType<typeof setInterval> | undefined;
  let revision = 0;
  let availability: NanoAvailability | undefined;
  let lastError: NanoIssue | undefined;
  let disposed = false;
  const listeners = new Set<() => void>();

  function publish(next: NanoState) {
    if (disposed) return;
    current = next;
    if (next.kind === "downloading") {
      poll ??= setInterval(refresh, 5_000);
    } else if (poll !== undefined) {
      clearInterval(poll);
      poll = undefined;
    }
    for (const listener of listeners) listener();
  }

  function showError(code: string, message: string) {
    lastError = { code, message };
    publish({ kind: "error", ...lastError });
  }

  function check(): Promise<NanoState> {
    if (pendingCheck) return pendingCheck;
    const checkedAt = revision;
    pendingCheck = Promise.resolve().then(getDeviceAvailability).then(async result => {
      if (result === "downloadable" && !startDownload && checkedAt === revision && !disposed) {
        // Load the SDK module without creating a Firebase app or waiting for it inside the click.
        const { createDeviceProbe } = await import("../instances");
        startDownload = progress => createDeviceProbe().initializeDeviceModel(progress);
      }
      if (checkedAt !== revision) return current;
      availability = result;
      if (availability === "available") publish({ kind: "ready", warm: false });
      else if (availability === "downloading" || download) {
        if (current.kind !== "downloading") publish({ kind: "downloading", progress: 0 });
      } else publish({ kind: availability });
      return current;
    }).catch(() => {
      if (checkedAt === revision && !download) showError("nano/check-failed", "Chrome could not check model availability. Restart Chrome and check again.");
      return current;
    }).finally(() => { pendingCheck = undefined; });
    return pendingCheck;
  }

  function refresh() { void check(); }
  document.addEventListener("visibilitychange", refresh);

  function requestDownload(): Promise<void> {
    if (download) return download;
    if (current.kind !== "downloadable" || !startDownload) return Promise.resolve();

    revision++;
    let complete!: () => void;
    const pending = new Promise<void>(resolve => { complete = resolve; });
    download = pending;
    publish({ kind: "downloading", progress: 0 });

    async function finish() {
      revision++;
      await pendingCheck;
      download = undefined;
      const state = await check();
      if (state.kind !== "ready" && state.kind !== "downloading") {
        showError("nano/not-ready", "Chrome did not make Nano available. Check on-device model support and try again.");
      }
    }

    function fail(error: unknown) {
      revision++;
      download = undefined;
      const cause = error instanceof Error ? error : undefined;
      if (cause?.name === "QuotaExceededError" || (cause && /disk space|storage space|insufficient disk/i.test(cause.message))) {
        showError("nano/insufficient-disk", "There is not enough free disk space for Nano. Free disk space and try the download again.");
      } else if (cause?.name === "NotSupportedError") {
        showError("nano/unsupported", "This Chrome profile could not use Nano. Check Chrome and model support, or try the fictional demo.");
      } else {
        showError("nano/download-failed", "Chrome could not download Nano. Check your connection and free disk space, then try again.");
      }
    }

    try {
      // Call the Firebase SDK on this stack, with the user's click still active.
      void startDownload(value => {
        if (download === pending && current.kind === "downloading" && Number.isFinite(value) && value > current.progress) {
          publish({ kind: "downloading", progress: Math.min(1, value) });
        }
      }).then(finish, fail).finally(complete);
    } catch (error) {
      fail(error);
      complete();
    }
    return pending;
  }

  return {
    state: () => current,
    diagnostics: () => ({ availability, lastError }),
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    check,
    requestDownload,
    dispose() {
      disposed = true;
      clearInterval(poll);
      document.removeEventListener("visibilitychange", refresh);
      listeners.clear();
    },
  };
}

let singleton: DeviceModelPort | undefined;
export function nanoMachine(): DeviceModelPort {
  return singleton ??= createNanoMachine();
}

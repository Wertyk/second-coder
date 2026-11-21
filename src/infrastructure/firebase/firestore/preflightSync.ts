import type { ConnectivityPort } from "../../../application/ports/browser";
import { CloudAccessRequiredError, type CloudAccess } from "../../../application/ports/cloudAccess";
import type { CloudSyncErrorCode } from "../../../application/ports/cloudSync";
import type { PreflightSyncJob, PreflightSyncQueue } from "../../../application/ports/preflight";

interface Remote {
  save(job: PreflightSyncJob): Promise<void>;
}

type SyncFailure = { kind: "offline" } | { kind: "transient" | "permanent"; code: CloudSyncErrorCode };
const MAX_ATTEMPTS = 5;

export function classifySyncError(error: unknown): SyncFailure {
  const raw = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
    ? error.code.replace(/^firestore\//, "") : undefined;
  // Pinned @firebase/firestore 4.20.0 isPermanentError: retry CANCELLED, UNKNOWN,
  // DEADLINE_EXCEEDED, RESOURCE_EXHAUSTED, INTERNAL, UNAVAILABLE and UNAUTHENTICATED.
  // Permanent: INVALID_ARGUMENT, NOT_FOUND, ALREADY_EXISTS, PERMISSION_DENIED,
  // FAILED_PRECONDITION, ABORTED, OUT_OF_RANGE, UNIMPLEMENTED and DATA_LOSS.
  // isPermanentWriteError retries ABORTED for writes. The SDK refreshes credentials
  // internally; an UNAUTHENTICATED error returned to this queue needs manual Retry.
  switch (raw) {
    case "offline": return { kind: "offline" };
    case "cancelled":
    case "unknown":
    case "internal":
    case "aborted":
    case "unavailable":
    case "deadline-exceeded":
    case "resource-exhausted": return { kind: "transient", code: raw };
    case "auth/too-many-requests": return { kind: "transient", code: "resource-exhausted" };
    case "network":
    case "network-error":
    case "fetch-error":
    case "auth/network-request-failed": return { kind: "transient", code: "network" };
    case "not-found":
    case "already-exists":
    case "out-of-range":
    case "unimplemented":
    case "data-loss":
    case "permission-denied":
    case "unauthenticated":
    case "invalid-argument":
    case "failed-precondition":
    case "real-text-in-cloud-prompt": return { kind: "permanent", code: raw };
    case "auth/user-token-expired":
    case "auth/invalid-user-token": return { kind: "permanent", code: "unauthenticated" };
    case "auth/operation-not-allowed": return { kind: "permanent", code: "failed-precondition" };
  }
  if (error instanceof Error && (error.name === "NetworkError" ||
    (error.name === "TypeError" && /^(Failed to fetch|Load failed|NetworkError when attempting to fetch resource)/i.test(error.message)))) {
    return { kind: "transient", code: "network" };
  }
  return { kind: "permanent", code: "unknown" };
}

export async function syncPreflight(
  queue: PreflightSyncQueue,
  remote: Remote,
  isOnline = () => true,
  now = Date.now,
  cloudAccess?: CloudAccess,
) {
  if (!isOnline()) return;
  for (const job of await queue.pending(now())) {
    if (!isOnline()) return;
    if (!await queue.isPending(job.id)) continue;
    if (job.kind !== "project-delete" && cloudAccess?.hasCloudAccess() === false) continue;
    const lastAttemptAt = now();
    const attempts = job.attempts + 1;
    try {
      await remote.save(job);
    } catch (error) {
      if (error instanceof CloudAccessRequiredError) continue;
      const failure = classifySyncError(error);
      if (!isOnline() || failure.kind === "offline") return;
      const canRetry = failure.kind === "transient" && attempts < MAX_ATTEMPTS;
      await queue.failed(job.id, {
        attempts, lastErrorCode: failure.code, lastAttemptAt,
        nextAt: canRetry ? now() + 5_000 * 2 ** (attempts - 1) : null,
      });
      continue;
    }
    await queue.complete(job.id, attempts, lastAttemptAt);
  }
}

export function createPreflightSync(queue: PreflightSyncQueue, remote: Remote, connectivity: ConnectivityPort, cloudAccess?: CloudAccess) {
  let inFlight: Promise<void> | undefined;
  let requested = false;

  function kick() {
    if (!connectivity.isOnline()) return;
    requested = true;
    if (inFlight) return;
    const drain = async () => {
      do {
        requested = false;
        await syncPreflight(queue, remote, connectivity.isOnline, Date.now, cloudAccess);
      } while (requested && connectivity.isOnline());
    };
    const locks = globalThis.navigator?.locks;
    inFlight = (locks ? locks.request("second-coder-preflight-sync", drain) : drain())
      .catch(() => {})
      .finally(() => {
        inFlight = undefined;
        if (requested) kick();
      });
  }

  return {
    kick,
    subscribe: queue.subscribe,
    dismiss: queue.dismiss,
    async retry(id: string) {
      if (cloudAccess?.hasCloudAccess() === false) throw new CloudAccessRequiredError();
      await queue.retry(id);
      kick();
    },
    start() {
      kick();
      const unsubscribe = connectivity.subscribe(kick);
      const timer = setInterval(kick, 5_000);
      return () => { unsubscribe(); clearInterval(timer); };
    },
  };
}

import { liveQuery } from "dexie";
import type { ConnectivityPort, OfflineCloudQueue } from "../../../application/ports/browser";
import type { LocalDatabase } from "./db";

export function dexieCloudWait(db: LocalDatabase, connectivity: ConnectivityPort): OfflineCloudQueue & { start(): () => void } {
  async function release() {
    if (connectivity.isOnline()) await db.jobs.where("kind").equals("coding-demo").delete();
  }

  return {
    start() {
      const kick = () => { void release().catch(() => {}); };
      kick();
      return connectivity.subscribe(kick);
    },
    async wait(kind, payloadRef, signal, projectId) {
      signal.throwIfAborted();
      const id = `${kind}-${crypto.randomUUID()}`;
      await db.jobs.add({ id, kind, payloadRef, projectId, status: "pending", attempts: 0, nextAt: 0 });
      let cleanup: (() => void) | undefined;
      try {
        // Subscribe after persisting, and also cover a reconnect that raced the insert.
        await new Promise<void>((resolve, reject) => {
          const subscription = liveQuery(() => db.jobs.get(id)).subscribe({
            next: job => { if (!job) resolve(); },
            error: reject,
          });
          const abort = () => reject(signal.reason);
          signal.addEventListener("abort", abort, { once: true });
          cleanup = () => {
            subscription.unsubscribe();
            signal.removeEventListener("abort", abort);
          };
          if (signal.aborted) abort();
          else void release().catch(reject);
        });
      } finally {
        cleanup?.();
        if (signal.aborted) await db.jobs.delete(id);
      }
    },
  };
}

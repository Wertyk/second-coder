import { liveQuery } from "dexie";
import type { LedgerPort } from "../../../application/ports/ledger";
import { reconciledLedgerFields, type LedgerFinish, type LedgerStart, type LedgerWrite } from "../../../domain/ledger/ledger";
import type { LocalDatabase } from "./db";

const FOREIGN_PENDING_POLL_MS = 5_000;

function startFields({ ts, feature, instance, mode, dataClass, items, chars, model, projectId }: LedgerStart): LedgerStart {
  return { ts, feature, instance, mode, dataClass, items, chars, ...(model !== undefined && { model }),
    ...(projectId !== undefined && { projectId }) };
}

function resultFields({
  inferenceSource, latencyMs, status, attempts, model, errorCode, awaitingSource, lateSource, invalidResponses,
}: LedgerWrite | LedgerFinish) {
  return { inferenceSource, latencyMs, status, attempts, ...(model !== undefined && { model }),
    ...(errorCode !== undefined && { errorCode }), ...(awaitingSource !== undefined && { awaitingSource }),
    ...(lateSource !== undefined && { lateSource }), ...(invalidResponses !== undefined && { invalidResponses }) };
}

export function dexieLedger(db: LocalDatabase): LedgerPort {
  const locks = globalThis.navigator?.locks;
  const active = new Map<number, () => void>();
  db.on("close", () => {
    for (const release of active.values()) release();
    active.clear();
  });

  function holdPendingLock(): Promise<{ name?: string; release: () => void }> {
    const localOnly = { release: () => {} };
    if (!locks) return Promise.resolve(localOnly);
    const name = `second-coder:ledger:${crypto.randomUUID()}`;
    return new Promise(resolve => {
      // A second tab can see the call is active. The browser releases its lock if this page closes.
      void locks.request(name, () => new Promise<void>(release => resolve({ name, release })))
        .catch(() => resolve(localOnly));
    });
  }

  const ledger: LedgerPort = {
    async begin(entry) {
      const lease = await holdPendingLock();
      let id: number | undefined;
      try {
        return await db.transaction("rw", db.ledger, async () => {
          id = await db.ledger.add({
            ...startFields(entry), status: "pending", latencyMs: 0, attempts: 0, inferenceSource: null,
            ...(lease.name !== undefined && { ownerLock: lease.name }),
          });
          active.set(id, lease.release);
          return id;
        });
      } catch (error) {
        lease.release();
        if (id !== undefined) active.delete(id);
        throw error;
      }
    },
    async recordDispatch(id, attempts, model) {
      await db.ledger.where("id").equals(id).and(entry => entry.status === "pending").modify({
        attempts, ...(model !== undefined && { model }),
      });
    },
    async finish(id, patch) {
      try {
        const updated = await db.ledger.where("id").equals(id)
          .and(entry => entry.status === "pending")
          .modify({ ...resultFields(patch), ownerLock: undefined });
        if (updated !== 1) throw new Error("The ledger entry is no longer pending.");
      } finally {
        active.get(id)?.();
        active.delete(id);
      }
    },
    async reconcile(id, patch) {
      const updated = await db.ledger.where("id").equals(id)
        .and(entry => entry.awaitingSource === true)
        .modify(entry => { Object.assign(entry, reconciledLedgerFields(entry, patch)); });
      if (updated !== 1) throw new Error("The ledger entry is no longer awaiting a source.");
    },
    async append(entry) {
      // Allowlist metadata even if called with an object carrying extra fields.
      await db.ledger.add({ ...startFields(entry), ...resultFields(entry) });
    },
    async list() {
      const entries = await db.ledger.orderBy("id").reverse().toArray();
      const needsOwnershipCheck = entries.some(entry => entry.status === "pending" && entry.ownerLock && !active.has(entry.id));
      const snapshot = needsOwnershipCheck ? await locks?.query().catch(() => undefined) : undefined;
      const held = new Set(snapshot?.held?.map(lock => lock.name));
      return entries.map(({ ownerLock, ...entry }) => {
        if (entry.status === "pending" && !active.has(entry.id) && !(ownerLock && held.has(ownerLock))) {
          return { ...entry, status: "interrupted" };
        }
        return entry;
      });
    },
    subscribe(onEntries, onError) {
      let timer: ReturnType<typeof setInterval> | undefined;
      let subscription = observe();

      function stopPolling() {
        clearInterval(timer);
        timer = undefined;
      }

      function observe() {
        return liveQuery(ledger.list).subscribe({
          next(entries) {
            if (entries.some(entry => entry.status === "pending" && !active.has(entry.id))) {
              timer ??= setInterval(refreshPending, FOREIGN_PENDING_POLL_MS);
            } else {
              stopPolling();
            }
            onEntries(entries);
          },
          error: onError,
        });
      }

      function refreshPending() {
        if (timer === undefined) return;
        // A crashed tab can lose its Web Lock without changing the IndexedDB row.
        subscription.unsubscribe();
        subscription = observe();
      }

      function onVisibility() {
        if (document.visibilityState === "visible") refreshPending();
      }

      globalThis.window?.addEventListener("focus", refreshPending);
      globalThis.document?.addEventListener("visibilitychange", onVisibility);
      return () => {
        subscription.unsubscribe();
        stopPolling();
        globalThis.window?.removeEventListener("focus", refreshPending);
        globalThis.document?.removeEventListener("visibilitychange", onVisibility);
      };
    },
  };
  return ledger;
}

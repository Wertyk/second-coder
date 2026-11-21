import type { LedgerEntry, LedgerFinish, LedgerReconciliation, LedgerStart, LedgerWrite } from "../../domain/ledger/ledger";

export interface LedgerPort {
  begin(entry: LedgerStart): Promise<number>;
  recordDispatch(id: number, attempts: number, model?: string): Promise<void>;
  finish(id: number, patch: LedgerFinish): Promise<void>;
  reconcile(id: number, patch: LedgerReconciliation): Promise<void>;
  append(entry: LedgerWrite): Promise<void>;
  list(): Promise<LedgerEntry[]>;
  subscribe(onEntries: (entries: LedgerEntry[]) => void, onError?: (error: unknown) => void): () => void;
}

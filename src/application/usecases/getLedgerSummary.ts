import { summarizeLedger, type LedgerEntry } from "../../domain/ledger/ledger";
import type { LedgerPort } from "../ports/ledger";

function snapshot(entries: LedgerEntry[]) {
  return { entries, summary: summarizeLedger(entries) };
}

export type LedgerSnapshot = ReturnType<typeof snapshot>;

export function getLedgerSummary(ledger: LedgerPort) {
  return {
    async list() { return snapshot(await ledger.list()); },
    subscribe(update: (value: LedgerSnapshot) => void, onError?: (error: unknown) => void) {
      return ledger.subscribe(entries => update(snapshot(entries)), onError);
    },
    async exportJson() { return JSON.stringify(await ledger.list(), null, 2); },
  };
}

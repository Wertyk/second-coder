import type { Codebook } from "../../src/domain/codebook/types";
import type { LedgerEntry } from "../../src/domain/ledger/ledger";

export const book: Codebook = {
  id: "example", name: "Fictional codebook", question: "How was your week?", language: "en",
  primaryRule: "Pick the first stated factor.", other: { definition: "No factor fits." },
  hash: "", version: 0,
  codes: ["AA", "BB", "CC", "DD"].map(id => ({
    id, label: id, definition: `The definition for ${id}`,
    include: [], exclude: id === "AA" ? [{ text: "Avoid", seeCode: "BB" }] : [], examples: [],
  })),
};

export function entry(changes: Partial<LedgerEntry> = {}): LedgerEntry {
  return {
    id: 1, ts: 10, feature: "coding", instance: "localCoder", mode: "only_on_device",
    dataClass: "REAL", items: 1, chars: 100, latencyMs: 150, status: "ok",
    inferenceSource: "on_device", attempts: 1, ...changes,
  };
}

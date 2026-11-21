import type { DataClass } from "../privacy/brands";
import type { InferenceInstance, RouteMode } from "../privacy/routingPolicy";

export type LedgerStatus = "pending" | "interrupted" | "invalid" | "ok" | "error" | "retry" | "queued" | "blocked" | "violation";
export type LedgerSource = "on_device" | "in_cloud";

export interface LedgerEntry {
  id: number;
  projectId?: string;
  ts: number;
  feature: string;
  instance: InferenceInstance;
  mode: RouteMode;
  inferenceSource: LedgerSource | null;
  dataClass: DataClass;
  items: number;
  chars: number;
  model?: string;
  latencyMs: number;
  status: LedgerStatus;
  errorCode?: string;
  attempts: number;
  awaitingSource?: boolean;
  lateSource?: LedgerSource | null;
  invalidResponses?: number;
}

export type LedgerWrite = Omit<LedgerEntry, "id">;
export type LedgerStart = Pick<LedgerWrite, "ts" | "feature" | "instance" | "mode" | "dataClass" | "items" | "chars" | "model" | "projectId">;
export type LedgerFinish = Pick<LedgerWrite,
  "inferenceSource" | "latencyMs" | "attempts" | "model" | "errorCode" | "awaitingSource" | "lateSource" | "invalidResponses"> & {
  status: Exclude<LedgerStatus, "pending" | "interrupted">;
};

export interface LedgerReconciliation {
  inferenceSource: LedgerSource | null;
  lateSource?: LedgerSource | null;
  awaitingSource: boolean;
  violation: boolean;
  invalidResponses: number;
}

export function ledgerResponseVerdict(violation: boolean, invalidResponses: number): Pick<LedgerFinish, "status" | "errorCode"> | undefined {
  if (violation) return { status: "violation", errorCode: "unexpected-inference-source" };
  if (invalidResponses > 0) return { status: "invalid", errorCode: "invalid-output" };
}

export function reconciledLedgerFields(entry: LedgerEntry, patch: LedgerReconciliation): Partial<LedgerEntry> {
  const invalidResponses = Math.max(entry.invalidResponses ?? 0, patch.invalidResponses);
  return {
    inferenceSource: entry.inferenceSource === "in_cloud" ? "in_cloud" : patch.inferenceSource ?? entry.inferenceSource,
    ...(patch.lateSource !== undefined && { lateSource: entry.lateSource === "in_cloud" ? "in_cloud" : patch.lateSource }),
    awaitingSource: patch.awaitingSource,
    ...(invalidResponses > 0 && { invalidResponses }),
    ...ledgerResponseVerdict(patch.violation || entry.status === "violation", invalidResponses),
  };
}

export function summarizeLedger(entries: readonly LedgerEntry[]) {
  const byStatus: Record<LedgerStatus, number> = { pending: 0, interrupted: 0, ok: 0, invalid: 0, error: 0, retry: 0, queued: 0, blocked: 0, violation: 0 };
  const byDataClass: Record<DataClass, number> = { REAL: 0, REAL_CONSENTED: 0, DEMO: 0, SYNTHETIC: 0, CODEBOOK: 0, AGGREGATE: 0 };
  const rowsSentByDataClass = { ...byDataClass };
  const bySource = { on_device: 0, in_cloud: 0, unknown: 0 };
  const itemsBySource = { ...bySource };
  let consentedRowsSent = 0;
  let demoCodingRowsSent = 0;
  let interruptedRealCloudCalls = 0;
  let unknownCloudCapableItems = 0;
  for (const entry of entries) {
    byStatus[entry.status]++;
    byDataClass[entry.dataClass]++;
    const source = entry.inferenceSource ?? "unknown";
    bySource[source]++;
    if (entry.attempts > 0) itemsBySource[source] += entry.items;
    if (entry.status === "interrupted" && entry.dataClass === "REAL" &&
        (entry.mode !== "only_on_device" || entry.inferenceSource === "in_cloud")) interruptedRealCloudCalls++;
    // A dispatched request counts unless it is known to have stayed on the device. An unknown source on a
    // cloud-capable mode (timeout, interruption) is counted conservatively.
    const unknownCloudCapable = entry.mode !== "only_on_device" && source === "unknown";
    const leftDevice = source === "in_cloud" || unknownCloudCapable;
    if (entry.attempts > 0 && leftDevice) {
      rowsSentByDataClass[entry.dataClass] += entry.items;
      if (entry.instance === "auditor") consentedRowsSent += entry.items;
      if (entry.dataClass === "DEMO" && (entry.instance === "demoCoder" || entry.instance === "localCoder")) {
        demoCodingRowsSent += entry.items;
      }
      if (unknownCloudCapable) unknownCloudCapableItems += entry.items;
    }
  }
  return {
    total: entries.length, realRowsLeftDevice: rowsSentByDataClass.REAL, consentedRowsSent, demoCodingRowsSent,
    interruptedRealCloudCalls, byStatus, byDataClass, bySource, itemsBySource, unknownCloudCapableItems, rowsSentByDataClass,
  };
}

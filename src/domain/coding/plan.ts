import { INVALID_CODE, type Confidence } from "../codebook/types";
import type { RoutingThreshold } from "../compile/metrics";
import { estimateTokens, packBatches, rowBudget, type TokenBudgetConfig } from "../compile/prompting/batching";
import { isOtherResponse } from "../dataset/importRows";

export interface PlannedRow {
  id: string;
  prefixLength?: number;
  truncated?: boolean;
}

export interface CodingBatch {
  kind: "rule" | "model";
  rows: PlannedRow[];
}

export function planCoding(
  rows: readonly { id: string; text: string; ordinal: number; truncated?: boolean }[],
  systemPrompt: string,
  config: TokenBudgetConfig & { batchSize: number },
  schemaTokens: (size: number) => number,
): CodingBatch[] {
  if (!Number.isInteger(config.batchSize) || config.batchSize < 1) throw new RangeError("Batch size must be a positive integer.");
  const batches: CodingBatch[] = [];
  const systemTokens = estimateTokens(systemPrompt, config.charsPerToken);
  const budget = (size: number) => rowBudget(config, systemTokens, schemaTokens(size), size);
  const ordered = [...rows].sort((a, b) => a.ordinal - b.ordinal);
  let start = 0;
  while (start < ordered.length) {
    const rule = isOtherResponse(ordered[start].text);
    let end = start + 1;
    while (end < ordered.length && isOtherResponse(ordered[end].text) === rule) end++;
    const group = ordered.slice(start, end);
    if (rule) {
      for (let i = 0; i < group.length; i += config.batchSize) {
        batches.push({ kind: "rule", rows: group.slice(i, i + config.batchSize).map(({ id, truncated }) => ({ id, truncated })) });
      }
    } else {
      const lengths = new Map(group.map(row => [row.id, row.text.length]));
      for (const packed of packBatches(group, config.batchSize, budget, config.charsPerToken)) {
        batches.push({
          kind: "model",
          rows: packed.map(({ id, text, truncated }) => ({
            id, truncated,
            ...(text.length < lengths.get(id)! && { prefixLength: text.length - 1 }),
          })),
        });
      }
    }
    start = end;
  }
  return batches;
}

export function plannedText<T extends string>(text: T, row: PlannedRow): T {
  // A prefix with an ellipsis retains the original text's privacy class.
  return row.prefixLength === undefined ? text : `${text.slice(0, row.prefixLength)}…` as T;
}

export function routeLabel(code: string, confidence: Confidence | undefined, threshold: RoutingThreshold) {
  return code !== INVALID_CODE && confidence && threshold.levels.includes(confidence) ? "auto" : "review";
}

export function codingCoverage(auto: number, coded: number) {
  return coded ? auto / coded : 0;
}

export function splitBatch<T>(batch: readonly T[]): [T[], T[]] | undefined {
  if (batch.length < 2) return;
  const middle = Math.ceil(batch.length / 2);
  return [batch.slice(0, middle), batch.slice(middle)];
}

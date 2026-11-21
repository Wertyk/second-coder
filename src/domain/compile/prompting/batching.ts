import type { PromptRow } from "./output";

export interface TokenBudgetConfig {
  nanoTokenLimit: number;
  tokenSafety: number;
  maxBatchInputTokens: number;
  nanoEvidence: boolean;
  charsPerToken?: number;
}

export function estimateTokens(text: string, charsPerToken = 4): number {
  return Math.ceil((text.length / charsPerToken) * 1.15);
}

export function rowBudget(config: TokenBudgetConfig, systemTokens: number, schemaTokens: number, n: number): number {
  const usable = Math.floor(config.nanoTokenLimit * config.tokenSafety);
  if (systemTokens > usable) throw new RangeError("System prompt exceeds the model token budget.");
  const outputReserve = n * (config.nanoEvidence ? 30 : 12) + 30;
  return Math.max(0, Math.min(config.maxBatchInputTokens, usable - systemTokens - schemaTokens - outputReserve));
}

function truncate(text: string, tokens: number, charsPerToken: number) {
  const maxChars = Math.max(0, Math.floor(tokens * charsPerToken / 1.15) - 1);
  const prefix = text.slice(0, maxChars).replace(/[\uD800-\uDBFF]$/, "");
  if (/^\s/.test(text.slice(maxChars))) return `${prefix.trimEnd()}…`;
  const boundary = prefix.search(/\s+\S*$/);
  return `${(boundary < 0 ? prefix : prefix.slice(0, boundary)).trimEnd()}…`;
}

export function packBatches<T extends PromptRow>(
  rows: readonly T[], size: number, budget: (n: number) => number, charsPerToken = 4,
): T[][] {
  if (!Number.isInteger(size) || size < 1) throw new RangeError("Batch size must be a positive integer.");
  const batches: T[][] = [];
  let batch: T[] = [];
  let batchTokens = 0;
  const singleBudget = budget(1) - 4;
  if (rows.length && singleBudget < 1) throw new RangeError("No token budget remains for answers.");

  function flush() {
    if (batch.length) batches.push(batch);
    batch = [];
    batchTokens = 0;
  }
  for (const row of rows) {
    const tokens = estimateTokens(row.text, charsPerToken);
    if (tokens > 150 || tokens > singleBudget) {
      flush();
      const limit = Math.min(800, singleBudget);
      batches.push([tokens > limit ? { ...row, text: truncate(row.text, limit, charsPerToken), truncated: true } : row]);
      continue;
    }
    if (batch.length && (batch.length === size || batchTokens + tokens + 4 > budget(batch.length + 1))) flush();
    batch.push(row);
    batchTokens += tokens + 4;
  }
  flush();
  return batches;
}

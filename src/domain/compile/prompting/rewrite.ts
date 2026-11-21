import type { Codebook, CompiledSpec, SyntheticExample } from "../../codebook/types";
import { isObject } from "../synthetic";
import { estimateTokens } from "./batching";
import { buildSystemPrompt } from "./system";

export const MAX_REWRITE_RULES = 8;
export const MAX_REWRITE_FEW_SHOTS = 14;
export const MAX_FEW_SHOTS_PER_CODE = 2;

export class PromptBudgetError extends Error {
  constructor(readonly overBy: number) {
    super(`Prompt exceeds the budget by ${overBy} estimated tokens after trimming.`);
    this.name = "PromptBudgetError";
  }
}

function boundedStrings(value: unknown, max: number): value is string[] {
  return Array.isArray(value) && value.length <= max && value.every(item => typeof item === "string" && item.trim());
}

export function parseRewrite(
  text: string, pool: ReadonlyMap<string, string>, allowedCodes: readonly string[], trainIds: ReadonlySet<string>,
): CompiledSpec {
  const value: unknown = JSON.parse(text);
  if (!isObject(value) || typeof value.changeNotes !== "string" || !Array.isArray(value.codes) ||
      !boundedStrings(value.rules, MAX_REWRITE_RULES) || !boundedStrings(value.fewShotIds, MAX_REWRITE_FEW_SHOTS)) {
    throw new Error("T2 returned an invalid prompt rewrite.");
  }
  const codes = new Map<string, CompiledSpec["codes"][number]>();
  for (const code of value.codes as unknown[]) {
    if (!isObject(code) || typeof code.id !== "string" || !allowedCodes.includes(code.id) || codes.has(code.id) ||
        typeof code.definition !== "string" || !code.definition.trim() ||
        !boundedStrings(code.includeCues, 4) || !boundedStrings(code.excludeCues, 4)) {
      throw new Error("T2 must return each original code once with a definition and up to four cues of each kind.");
    }
    codes.set(code.id, { id: code.id, definition: code.definition, includeCues: code.includeCues, excludeCues: code.excludeCues });
  }
  if (codes.size !== allowedCodes.length) throw new Error("T2 omitted one or more original codes.");

  if (value.suspectLabels !== undefined && (!Array.isArray(value.suspectLabels) ||
      value.suspectLabels.some((label: unknown) => !isObject(label) || typeof label.id !== "string" || !trainIds.has(label.id)))) {
    throw new Error("T2 flagged a label outside the training pool.");
  }
  if (value.targetedExamples !== undefined && (!Array.isArray(value.targetedExamples) ||
      value.targetedExamples.some((example: unknown) => !isObject(example) ||
        typeof example.code !== "string" || !codes.has(example.code) ||
        typeof example.confusableWith !== "string" || !codes.has(example.confusableWith)))) {
    throw new Error("T2 proposed a targeted example with an unrequested code.");
  }

  const counts = new Map<string, number>();
  const fewShotIds = [...new Set(value.fewShotIds)];
  for (const id of fewShotIds) {
    const code = pool.get(id);
    if (!code) throw new Error("T2 selected a few-shot ID outside the training pool.");
    const count = (counts.get(code) ?? 0) + 1;
    if (count > MAX_FEW_SHOTS_PER_CODE) throw new Error(`T2 selected more than two few-shots for ${code}.`);
    counts.set(code, count);
  }
  return { changeNotes: value.changeNotes, rules: value.rules, fewShotIds, codes: allowedCodes.map(id => codes.get(id)!) };
}

export function fitPrompt(
  codebook: Omit<Codebook, "hash">, spec: CompiledSpec, train: readonly SyntheticExample[],
  pool: ReadonlyMap<string, string>, budget: number,
  options: { charsPerToken?: number; mutableCodes?: readonly string[] } = {},
) {
  const canTrim = (code: string) => options.mutableCodes?.includes(code) ?? true;
  const onePerCode = new Set<string>();
  const candidates = [
    { spec, trimmed: [] },
    { spec: { ...spec, fewShotIds: spec.fewShotIds.filter(id => {
      const code = pool.get(id);
      if (!code) throw new Error("Few-shot ID is outside the training pool.");
      if (!canTrim(code)) return true;
      if (onePerCode.has(code)) return false;
      onePerCode.add(code);
      return true;
    }) }, trimmed: ["few-shots"] },
  ];
  const fewerShots = candidates[1].spec;
  const fewerExcludes = { ...fewerShots, codes: fewerShots.codes.map(code => canTrim(code.id)
    ? { ...code, excludeCues: code.excludeCues.slice(0, 2) } : code) };
  const fewerCues = { ...fewerExcludes, codes: fewerExcludes.codes.map(code => canTrim(code.id)
    ? { ...code, includeCues: code.includeCues.slice(0, 2) } : code) };
  candidates.push(
    { spec: fewerExcludes, trimmed: ["few-shots", "exclude cues"] },
    { spec: fewerCues, trimmed: ["few-shots", "exclude cues", "include cues"] },
  );
  const rules = [...fewerCues.rules];
  for (let n = rules.length - 1; n >= 0; n--) {
    if (options.mutableCodes && !mentionsCode(rules[n], options.mutableCodes)) continue;
    rules.splice(n, 1);
    candidates.push({
      spec: { ...fewerCues, rules: [...rules] },
      trimmed: ["few-shots", "exclude cues", "include cues", "rules"],
    });
  }
  let tokens = 0;
  for (const candidate of candidates) {
    const systemPrompt = buildSystemPrompt(codebook, candidate.spec, train);
    tokens = estimateTokens(systemPrompt, options.charsPerToken);
    if (tokens <= budget) return { ...candidate, systemPrompt, systemTokensEst: tokens };
  }
  throw new PromptBudgetError(tokens - budget);
}

export function mentionsCode(rule: string, ids: readonly string[]): boolean {
  return (rule.match(/\b[A-Z][A-Z0-9_]{1,23}\b/g) ?? []).some(token => ids.includes(token));
}

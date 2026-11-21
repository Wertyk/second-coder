import { SYNTHETIC_EXCLUSIONS, type SyntheticExample, type SyntheticExclusion } from "../codebook/types";
import { isObject, reviewBatchResponse } from "./batchResponse";
import type { GenerationSpec } from "./specGrid";

export { isObject } from "./batchResponse";

export function labelSyntheticAnswer(spec: GenerationSpec, hash: string, text: string, rationale = ""): SyntheticExample {
  return {
    id: spec.id, codebookHash: hash, code: spec.code, split: spec.split, kind: spec.kind,
    confusableWith: spec.confusableWith, origin: "gen", text: text.trim(), rationale,
  };
}

export function parseGenerationItems(payload: unknown, grid: readonly GenerationSpec[], hash: string) {
  const specs = new Map(grid.map(spec => [spec.id, spec]));
  return reviewBatchResponse<SyntheticExample>([...specs.keys()], payload, (item, id) => {
    if (!isObject(item)) return { violation: "invalid-item" };
    if (!Object.hasOwn(item, "text") || !Object.hasOwn(item, "rationale")) return { violation: "missing-required-field" };
    if (typeof item.text !== "string" || !item.text.trim() || typeof item.rationale !== "string") return { violation: "invalid-field" };
    return {
      value: labelSyntheticAnswer(specs.get(id)!, hash, item.text, item.rationale),
      ...(Object.keys(item).length !== 3 && { violation: "unexpected-field" }),
    };
  });
}

export function restoreSyntheticItems(raw: unknown, grid: readonly GenerationSpec[], hash: string): SyntheticExample[] {
  if (!Array.isArray(raw)) throw new Error("Expected an items array in the synthetic dataset.");

  const specs = new Map(grid.map(spec => [spec.id, spec]));
  const items = new Map<string, SyntheticExample>();
  for (const value of raw as unknown[]) {
    if (!isObject(value) || typeof value.id !== "string" || typeof value.text !== "string" ||
        typeof value.rationale !== "string" || items.has(value.id)) {
      throw new Error("Each saved fictional answer must have a unique spec ID, text, and rationale.");
    }
    const spec = specs.get(value.id);
    if (!spec) throw new Error(`Unknown synthetic spec ID: ${value.id}.`);
    const item = labelSyntheticAnswer(spec, hash, value.text, value.rationale);
    const excluded = SYNTHETIC_EXCLUSIONS.find(reason => reason === value.excluded);
    if (value.excluded !== undefined && !excluded) throw new Error(`Unknown exclusion reason for ${value.id}.`);
    items.set(item.id, excluded ? { ...item, excluded } : item);
  }
  return grid.flatMap(spec => items.get(spec.id) ?? []);
}

export function wordShingles(text: string): Set<string> {
  const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  if (words.length < 3) return new Set([words.join(" ")]);
  return new Set(words.slice(0, -2).map((_, i) => words.slice(i, i + 3).join(" ")));
}

export function hasNearDuplicate(candidate: Set<string>, references: readonly Set<string>[]): boolean {
  return references.some(reference => {
    let intersection = 0;
    for (const phrase of candidate) {
      if (reference.has(phrase)) intersection++;
    }
    return intersection / (candidate.size + reference.size - intersection) >= 0.5;
  });
}

export function isOutOfBucket(text: string, [min, max]: readonly [number, number]): boolean {
  const words = text.match(/\S+/g)?.length ?? 0;
  return words < min * 0.5 || words > max * 1.5;
}

export function mergeSyntheticItems(
  grid: readonly GenerationSpec[],
  existing: readonly SyntheticExample[],
  incoming: readonly SyntheticExample[],
  train: readonly SyntheticExample[] = [],
): SyntheticExample[] {
  const training = train.filter(item => !item.excluded).map(item => wordShingles(item.text));
  const items = new Map(existing.map(item => [item.id, item]));
  const accepted: Set<string>[] = [];

  // Protect accepted rows from later repairs. A new train row can still invalidate a held-out row.
  for (const item of existing) {
    if (item.excluded) continue;
    const phrases = wordShingles(item.text);
    if (hasNearDuplicate(phrases, training)) items.set(item.id, { ...item, excluded: "leak" });
    else accepted.push(phrases);
  }

  const candidates = new Map(incoming.map(item => [item.id, item]));
  for (const spec of grid) {
    const item = candidates.get(spec.id);
    if (!item) continue;
    const previous = items.get(spec.id);
    if (previous && !previous.excluded) continue;

    const phrases = wordShingles(item.text);
    let excluded = item.excluded;
    if (!excluded && isOutOfBucket(item.text, spec.words)) excluded = "length";
    if (!excluded && hasNearDuplicate(phrases, training)) excluded = "leak";
    if (!excluded && hasNearDuplicate(phrases, accepted)) excluded = "duplicate";

    if (!excluded) {
      items.set(item.id, item);
      accepted.push(phrases);
    } else if (!previous) {
      items.set(item.id, { ...item, excluded });
    }
  }
  return grid.flatMap(spec => items.get(spec.id) ?? []);
}

export function specsToRepair(grid: readonly GenerationSpec[], items: readonly SyntheticExample[]): GenerationSpec[] {
  const accepted = new Set(items.filter(item => !item.excluded).map(item => item.id));
  return grid.filter(spec => !accepted.has(spec.id));
}

export function summarizeSyntheticSplit(grid: readonly GenerationSpec[], items: readonly SyntheticExample[]) {
  const indexed = new Map(items.map(item => [item.id, item]));
  const validByCode = new Map(grid.map(spec => [spec.code, 0]));
  const excludedByReason: Record<SyntheticExclusion, number> = { length: 0, duplicate: 0, leak: 0, suspect_label: 0 };
  let valid = 0;
  let missing = 0;
  for (const spec of grid) {
    const item = indexed.get(spec.id);
    if (!item) missing++;
    else if (item.excluded) excludedByReason[item.excluded]++;
    else {
      valid++;
      validByCode.set(spec.code, (validByCode.get(spec.code) ?? 0) + 1);
    }
  }
  return {
    valid,
    total: grid.length,
    missing,
    usable: validByCode.size > 0 && [...validByCode.values()].every(count => count >= 3),
    excludedByReason,
  };
}

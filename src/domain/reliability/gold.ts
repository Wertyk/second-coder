import { CONFIDENCES, INVALID_CODE, isReviewedAiCoder, type Label } from "../codebook/types";
import { shuffle } from "../shared/rng";
import type { agreementMetrics } from "./kappa";

export const DEMO_GOLD_MINIMUM = 60;

export type ReferenceSource = "researcher" | "author" | "ai_reviewed";

export function isIndependentReference(label: Label) {
  return label.round === "independent" && (label.coder === "human" || isReviewedAiCoder(label.coder));
}

export function drawSample<T extends { ordinal: number }>(rows: readonly T[], minimum: number, seed: number): T[] {
  const ordered = [...rows].sort((a, b) => a.ordinal - b.ordinal);
  return shuffle(ordered, seed).slice(0, Math.max(minimum, Math.ceil(0.15 * ordered.length)));
}

export interface Disagreement {
  rowId: string;
  nano: Label;
  gold: Label;
  resolved?: Label;
}

export function disagreementQueue(
  nano: ReadonlyMap<string, Label>, gold: ReadonlyMap<string, Label>, resolved: ReadonlyMap<string, Label>,
): Disagreement[] {
  const byConfidence = (label: Label) => label.confidence ? CONFIDENCES.indexOf(label.confidence) : CONFIDENCES.length;
  return [...gold].flatMap(([rowId, human]) => {
    const suggestion = nano.get(rowId);
    return suggestion && suggestion.code !== human.code
      ? [{ rowId, nano: suggestion, gold: human, resolved: resolved.get(rowId) }] : [];
  }).sort((a, b) => byConfidence(a.nano) - byConfidence(b.nano));
}

export function adjudicationSummary(queue: readonly Disagreement[]) {
  let resolved = 0;
  let changedToModel = 0;
  for (const { nano, gold, resolved: adjudicated } of queue) {
    if (!adjudicated) continue;
    resolved++;
    if (adjudicated.code === nano.code && adjudicated.code !== gold.code) changedToModel++;
  }
  return { disagreements: queue.length, resolved, revisionRate: resolved ? changedToModel / resolved : null };
}

export function disagreementGroups(queue: readonly Disagreement[], perCode: ReturnType<typeof agreementMetrics>["perCode"]) {
  return Object.entries(perCode).map(([code, { kappa }]) => ({
    code, kappa, items: queue.filter(item => (item.gold.code === code) !== (item.nano.code === code)),
  })).filter(group => group.items.length)
    .sort((a, b) => (a.kappa ?? Infinity) - (b.kappa ?? Infinity) || a.code.localeCompare(b.code));
}

export function clarificationFlags(queue: readonly Disagreement[]) {
  const counts = new Map<string, { a: string; b: string; count: number }>();
  for (const { nano, gold, resolved } of queue) {
    if (resolved?.resolution !== "codebook_issue") continue;
    const [a, b] = [nano.code, gold.code].sort();
    const key = JSON.stringify([a, b]);
    const flag = counts.get(key) ?? { a, b, count: 0 };
    flag.count++;
    counts.set(key, flag);
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.a.localeCompare(b.a) || a.b.localeCompare(b.b));
}

export function adjudicatedCode(
  resolution: NonNullable<Label["resolution"]>, disagreement: Disagreement, codes: readonly string[], otherCode?: string,
) {
  switch (resolution) {
    case "kept":
    case "codebook_issue":
      return disagreement.gold.code;
    case "nano_right":
      return disagreement.nano.code === INVALID_CODE ? undefined : disagreement.nano.code;
    case "other_code":
      return otherCode && codes.includes(otherCode) ? otherCode : undefined;
  }
}

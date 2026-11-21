import { canonicalJson } from "../codebook/hash";
import { INVALID_CODE, type CompiledSpec, type SyntheticExample } from "../codebook/types";
import type { ConfusionPair } from "./metrics";
import type { ParsedAnswer } from "./prompting/output";
import { MAX_FEW_SHOTS_PER_CODE, MAX_REWRITE_FEW_SHOTS, MAX_REWRITE_RULES, mentionsCode } from "./prompting/rewrite";

interface TargetedConfusion extends ConfusionPair {
  examples: (Pick<SyntheticExample, "id" | "text" | "kind"> & { evidence?: string })[];
}

export function buildTargetedErrorSummary(
  train: readonly SyntheticExample[], predictions: readonly ParsedAnswer[], weak: readonly string[],
  previousAttemptRejected: boolean, fewShotIds: readonly string[] = [],
) {
  const trainId = (id: string) => /^[tx]/.test(id);
  if (train.some(row => row.split !== "train" || !trainId(row.id)) || predictions.some(row => !trainId(row.rowId))) {
    throw new Error("Targeted error summaries require training IDs only.");
  }
  const byId = new Map(predictions.map(answer => [answer.rowId, answer]));
  const groups = new Map<string, TargetedConfusion>();
  for (const { id, text, kind, code: gold, excluded } of train) {
    const prediction = byId.get(id);
    const pred = prediction?.code ?? INVALID_CODE;
    if (excluded || gold === pred || fewShotIds.includes(id) || (!weak.includes(gold) && !weak.includes(pred))) continue;
    const key = JSON.stringify([gold, pred]);
    const group = groups.get(key) ?? { gold, pred, count: 0, examples: [] };
    group.count++;
    if (group.examples.length < 3) {
      const evidence = prediction?.evidence?.trim();
      const isQuote = evidence && evidence.split(/\s+/).length <= 8 && text.replace(/\s+/g, " ").includes(evidence);
      group.examples.push({ id, text, kind, ...(isQuote && { evidence }) });
    }
    groups.set(key, group);
  }
  let remaining = 24;
  const confusions = [...groups.values()].sort((a, b) => b.count - a.count).flatMap(group => {
    if (!remaining) return [];
    const examples = group.examples.slice(0, remaining);
    remaining -= examples.length;
    return [{ ...group, examples }];
  });
  return { previousAttemptRejected, confusions };
}

export function mergeTargetedRewrite(
  base: CompiledSpec, candidate: CompiledSpec, weak: readonly string[], pool: ReadonlyMap<string, string>,
) {
  const ignoredChanges: string[] = [];
  const different = (a: unknown, b: unknown) => canonicalJson(a) !== canonicalJson(b);
  const codes = base.codes.map(code => {
    const proposed = candidate.codes.find(next => next.id === code.id) ?? code;
    if (weak.includes(code.id)) return proposed;
    if (different(code, proposed)) ignoredChanges.push(`${code.id} cues or definition`);
    return code;
  });

  function mergeList(
    before: string[], after: string[], editable: (value: string) => boolean, label: string,
    limit: number, proposalLabel: (value: string, i: number) => string, codeFor?: (value: string) => string | undefined,
  ) {
    const protectedValues = before.filter(value => !editable(value));
    if (different(protectedValues, after.filter(value => !editable(value)))) {
      ignoredChanges.push(label);
    }
    const perCode = new Map<string, number>();
    for (const value of protectedValues) {
      const code = codeFor?.(value);
      if (code) perCode.set(code, (perCode.get(code) ?? 0) + 1);
    }
    if (protectedValues.length > limit || [...perCode.values()].some(count => count > MAX_FEW_SHOTS_PER_CODE)) {
      throw new RangeError("The protected part of the base prompt exceeds the compiled-spec limits.");
    }

    const replacements: string[] = [];
    for (const [i, value] of after.entries()) {
      if (!editable(value)) continue;
      const code = codeFor?.(value);
      const count = code ? perCode.get(code) ?? 0 : 0;
      if (code && count >= MAX_FEW_SHOTS_PER_CODE) {
        ignoredChanges.push(`${proposalLabel(value, i)} dropped: limit of ${MAX_FEW_SHOTS_PER_CODE} for ${code}`);
      } else if (protectedValues.length + replacements.length >= limit) {
        ignoredChanges.push(`${proposalLabel(value, i)} dropped: limit of ${limit} total`);
      } else {
        replacements.push(value);
        if (code) perCode.set(code, count + 1);
      }
    }
    let index = 0;
    return [
      ...before.flatMap(value => editable(value) ? replacements.slice(index, ++index) : [value]),
      ...replacements.slice(index),
    ];
  }
  const rules = mergeList(base.rules, candidate.rules, rule => mentionsCode(rule, weak), "Rules without weak codes",
    MAX_REWRITE_RULES, (_, i) => `Rule proposal ${i + 1}`);
  const fewShotIds = mergeList(base.fewShotIds, candidate.fewShotIds, id => weak.includes(pool.get(id) ?? ""), "Few-shots for strong codes",
    MAX_REWRITE_FEW_SHOTS, id => `Few-shot proposal ${id}`, id => pool.get(id));
  return { spec: { codes, rules, fewShotIds, changeNotes: candidate.changeNotes }, ignoredChanges };
}

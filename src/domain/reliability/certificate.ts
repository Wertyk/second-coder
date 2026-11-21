import { canonicalJson } from "../codebook/hash";
import type { CompiledPrompt, Label } from "../codebook/types";
import { mentionsCode } from "../compile/prompting/rewrite";
import { renderedFewShots } from "../compile/prompting/system";
import type { CompileReport } from "../compile/report";
import { agreementMetrics } from "./kappa";

type CoderColumn = "nano" | "gold_independent" | "gold_adjudicated" | "auditor";

export function scorePair(
  a: CoderColumn, b: CoderColumn, left: ReadonlyMap<string, Label>, right: ReadonlyMap<string, Label>, codes: readonly string[],
) {
  const labelsA: string[] = [];
  const labelsB: string[] = [];
  for (const [id, label] of left) {
    const paired = right.get(id);
    if (!paired) continue;
    labelsA.push(label.code);
    labelsB.push(paired.code);
  }
  return { a, b, ...agreementMetrics(labelsA, labelsB, codes) };
}

function rewriteCodes(parent: CompiledPrompt, prompt: CompiledPrompt) {
  const beforeShots = renderedFewShots(parent);
  const afterShots = renderedFewShots(prompt);
  const codes = new Set([...parent.spec.codes, ...prompt.spec.codes].map(({ id }) => id));
  function parts(spec: CompiledPrompt["spec"], shots: typeof beforeShots, id: string) {
    return [
      spec.codes.find(code => code.id === id),
      spec.rules.filter(rule => mentionsCode(rule, [id])),
      shots.filter(shot => shot.code === id),
    ];
  }
  return [...codes].filter(id =>
    canonicalJson(parts(parent.spec, beforeShots, id)) !== canonicalJson(parts(prompt.spec, afterShots, id)));
}

export function preflightSummary(report: CompileReport, includeTeacherModels = true) {
  const baseline = report.iterations[0];
  const selected = report.iterations.find(item => item.prompt.version === report.selectedVersion);
  const byId = new Map(report.iterations.map(item => [item.prompt.id, item]));
  const chain: CompileReport["iterations"] = [];
  const kept = new Set<string>();
  for (let item = selected; item?.accepted && !kept.has(item.prompt.id); item = byId.get(item.prompt.parentId ?? "")) {
    chain.push(item);
    kept.add(item.prompt.id);
  }
  chain.reverse();
  const flaggedOnTrain = [...new Set(chain.flatMap(item => item.weak.map(code => code.code)))];
  const flaggedAtBaseline = [...new Set(baseline?.weak.map(item => item.code))];
  const flaggedInSelectedVersion = [...new Set(selected?.weak.map(item => item.code))];
  const selectedWeak = new Set(flaggedInSelectedVersion);
  const fixed = flaggedOnTrain.filter(code => !selectedWeak.has(code));
  const fixedFromBaseline = flaggedAtBaseline.filter(code => !selectedWeak.has(code));
  const attempts = report.iterations.slice(1).map(({ accepted, prompt }) => {
    const parent = byId.get(prompt.parentId ?? "") ?? baseline;
    return { version: prompt.version, accepted, codesRewritten: rewriteCodes(parent.prompt, prompt),
      model: includeTeacherModels ? prompt.teacherModel : undefined };
  });
  const acceptedVersions = new Set(chain.slice(1).map(item => item.prompt.version));
  const rewritten = [...new Set(attempts.filter(item => acceptedVersions.has(item.version)).flatMap(item => item.codesRewritten))];
  return {
    flaggedOnTrain, fixed, rewritten, attempts, fixedOnTrain: fixed,
    flaggedAtBaseline, fixedFromBaseline, flaggedInSelectedVersion,
    selectedVersion: report.selectedVersion, validationWatchlist: report.validationWatchlist,
    teacherModel: includeTeacherModels ? report.teacherModel : undefined,
  };
}

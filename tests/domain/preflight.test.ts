import { describe, expect, it } from "vitest";
import demo from "../../public/demo/remote-work-wellbeing/codebook.json";
import { book } from "../fakes/fixtures";
import { stressSpecGrid } from "../../src/domain/compile/specGrid";
import { parseFewShotId, parseSyntheticId } from "../../src/domain/compile/identifiers";
import { preflightMetrics, weakCodes, routingThreshold, validationWatchlist } from "../../src/domain/compile/metrics";
import { buildTargetedErrorSummary, mergeTargetedRewrite } from "../../src/domain/compile/targetedRewrite";
import { selectBest, shouldStop } from "../../src/domain/compile/selection";
import { baselineSpec } from "../../src/domain/compile/prompting/system";
import { fitPrompt } from "../../src/domain/compile/prompting/rewrite";
import { codebookForTeacher } from "../../src/domain/compile/teacherPrompts";
import { parseCodeId, type SyntheticExample } from "../../src/domain/codebook/types";

const row = (id: string, code = "AA"): SyntheticExample => ({
  id, code, text: "fictional answer", kind: "boundary", split: id.startsWith("v") ? "val" : "train",
  codebookHash: "fixture", origin: "gen", rationale: "",
});

describe("pre-flight domain", () => {
  it("validates schema identifiers and normalizes examples created before a draft code was renamed", () => {
    expect(() => parseCodeId("a survey answer")).toThrow(/identifier/);
    expect(() => parseSyntheticId("v001")).toThrow(/identifier/);
    expect(() => parseFewShotId("v001")).toThrow(/identifier/);
    const legacy = structuredClone(book);
    legacy.codes[0].examples = [
      { id: "cb-draft code-1", text: "Fictional answer." },
      { id: "cb-AA-1", text: "Another fictional answer." },
    ];
    expect(codebookForTeacher(legacy).codes[0].examples).toEqual([
      { id: parseFewShotId("cb-AA-2"), text: "Fictional answer." },
      legacy.codes[0].examples[1],
    ]);
  });

  it("builds both demo splits with 50 specs, cycling explicit confusables", () => {
    const grid = stressSpecGrid(demo, 6, 42);
    expect(grid).toEqual(stressSpecGrid(demo, 6, 42));
    for (const split of ["train", "val"]) {
      const specs = grid.filter(spec => spec.split === split);
      expect(specs).toHaveLength(50);
      for (const code of demo.codes) {
        expect(specs.filter(spec => spec.code === code.id && spec.kind === "boundary")).toHaveLength(4);
      }
      for (const kind of ["vague", "off_topic", "no_factor", "multi_factor"]) {
        expect(specs.filter(spec => spec.kind === kind)).toHaveLength(2);
      }
    }
    expect(stressSpecGrid(book, 2, 7).filter(spec => spec.code === "AA" && spec.kind === "boundary")
      .every(spec => spec.confusableWith === "BB")).toBe(true);
  });

  it("counts invalids as disagreements, retains absent classes and flags train confusion at high recall", () => {
    const rows = Array.from({ length: 12 }, (_, i) => row("t" + i));
    const predictions = rows.slice(0, 11).map(({ id }, i) => ({
      rowId: id, code: i < 9 ? "AA" : "BB", confidence: i < 9 ? "high" as const : "low" as const,
    }));
    const metrics = preflightMetrics(rows, predictions, ["AA", "BB", "OTHER"]);
    expect(metrics).toMatchObject({
      n: 12, correct: 9, invalid: 1, accuracy: .75,
      perCode: { AA: { p: 1, r: .75, f1: 6 / 7, kappa: 0, support: 12 }, BB: { kappa: 0 }, OTHER: { kappa: null } },
      byKind: { boundary: { n: 12, correct: 9, acc: .75 } },
      confusions: [{ gold: "AA", pred: "BB", count: 2 }, { gold: "AA", pred: "__INVALID__", count: 1 }],
    });
    expect(weakCodes(metrics, .7)).toEqual([{ code: "AA", reasons: ["2 confused with BB"] }]);
    expect(preflightMetrics([], [], ["AA"])).toMatchObject({ kappa: null, accuracy: null });
  });

  it("routes only high confidence for the real Nano calibration", () => {
    const calibration = {
      high: { n: 44, correct: 41, acc: 41 / 44 },
      medium: { n: 4, correct: 2, acc: .5 },
      low: { n: 2, correct: 2, acc: 1 },
    };
    expect(routingThreshold(calibration, 50, .9)).toEqual({ levels: ["high"], pooledAcc: 41 / 44, coverage: .88 });
  });

  it.each([
    ["below the accuracy target", { n: 9, correct: 8, acc: 8 / 9 }],
    ["without three examples", { n: 2, correct: 2, acc: 1 }],
  ])("routes everything to a human when high confidence is %s, even with qualifying medium", (_, high) => {
    const qualifying = { n: 3, correct: 3, acc: 1 };
    expect(routingThreshold({ high, medium: qualifying, low: qualifying }, high.n + 6, .9))
      .toEqual({ levels: [], pooledAcc: null, coverage: 0 });
  });

  it("stops at a failing medium level even when low qualifies", () => {
    const qualifying = { n: 3, correct: 3, acc: 1 };
    const medium = { n: 3, correct: 2, acc: 2 / 3 };
    expect(routingThreshold({ high: qualifying, medium, low: qualifying }, 9, .9))
      .toEqual({ levels: ["high"], pooledAcc: 1, coverage: 1 / 3 });
  });

  it("includes all individually qualifying levels and counts invalids in the coverage denominator", () => {
    const qualifying = { n: 3, correct: 3, acc: 1 };
    const high = { n: 10, correct: 9, acc: .9 };
    expect(routingThreshold({ high, medium: qualifying, low: qualifying }, 18, .9))
      .toEqual({ levels: ["high", "medium", "low"], pooledAcc: 15 / 16, coverage: 16 / 18 });
  });

  it("watchlists supported validation codes below recall target, including OTHER", () => {
    const rows = ["AA", "AA", "AA", "BB", "BB", "BB", "BB", "BB", "OTHER"].map((code, i) => row(`v${i}`, code));
    const metrics = preflightMetrics(rows, rows.map(({ id, code }, i) => ({
      rowId: id, code: [0, 3, 8].includes(i) ? "CC" : code,
    })), ["AA", "BB", "CC", "OTHER"]);
    expect(validationWatchlist(metrics, .8)).toEqual([{ code: "AA", support: 3 }, { code: "OTHER", support: 1 }]);
  });

  it("caps targeted errors and rejects validation IDs even outside the eligible pool", () => {
    const rows = Array.from({ length: 60 }, (_, i) => row("t" + i, "C" + (i % 10)));
    const predictions = rows.map(({ id }) => ({ rowId: id, code: "AA" }));
    const summary = buildTargetedErrorSummary(rows, predictions, ["AA"], true, ["t0"]);
    expect(summary.previousAttemptRejected).toBe(true);
    expect(summary.confusions.flatMap(pair => pair.examples)).toHaveLength(24);
    expect(summary.confusions.every(pair => pair.examples.length <= 3)).toBe(true);
    expect(summary.confusions.flatMap(pair => pair.examples.map(example => example.id))).not.toContain("t0");
    expect(() => buildTargetedErrorSummary(rows, [...predictions, { rowId: "v123", code: "AA" }], ["AA"], false)).toThrow(/training/i);
  });

  it("drops strong-code changes and protects them during prompt trimming", () => {
    const base = baselineSpec(book);
    base.rules = ["When unclear, use BB", "Consider AA early"];
    base.codes[1].includeCues = ["one", "two", "three"];
    const candidate = structuredClone(base);
    candidate.codes[0].definition = "Specific AA test";
    candidate.codes[0].excludeCues = ["x".repeat(1000), "y".repeat(1000), "z".repeat(1000)];
    candidate.codes[1].definition = "Ignored";
    candidate.rules = ["BB must go first", "AA applies to competing deadlines"];
    const { spec, ignoredChanges } = mergeTargetedRewrite(base, candidate, ["AA"], new Map());
    expect(spec.codes[1]).toEqual(base.codes[1]);
    expect(spec.rules).toEqual(["When unclear, use BB", "AA applies to competing deadlines"]);
    expect(ignoredChanges).toEqual(["BB cues or definition", "Rules without weak codes"]);
    const fitted = fitPrompt(book, spec, [], new Map(), 800, { mutableCodes: ["AA"] });
    expect(fitted.spec.codes[1]).toEqual(base.codes[1]);
    expect(fitted.systemTokensEst).toBeLessThanOrEqual(800);
  });

  it("requires three more correct for promotion and breaks eligible ties by token count", () => {
    const base = { correct: 30, tokens: 900 };
    expect(selectBest(base, { correct: 32, tokens: 500 }, 3)).toBe(base);
    const improved = { correct: 33, tokens: 1000 };
    expect(selectBest(base, improved, 3)).toBe(improved);
    expect(selectBest(improved, { correct: 33, tokens: 800 }, 0)).toEqual({ correct: 33, tokens: 800 });
    const status = { iterationCount: 1, weakCount: 1, bestAccuracy: .8, rejected: 0, cloudError: false };
    const config = { maxIterations: 3, patience: 2, targetAccuracy: .92 };
    expect(shouldStop(status, config)).toBeUndefined();
    expect(shouldStop({ ...status, weakCount: 0 }, config)).toBe("PASSED_PREFLIGHT");
    expect(shouldStop({ ...status, iterationCount: 2, bestAccuracy: .92 }, config)).toBe("TARGET");
    expect(shouldStop({ ...status, iterationCount: 2, weakCount: 0 }, config)).toBe("TARGET");
    expect(shouldStop({ ...status, iterationCount: 3, rejected: 2 }, config)).toBe("PLATEAU");
    expect(shouldStop({ ...status, iterationCount: 3 }, config)).toBe("MAX_ITERS");
    expect(shouldStop({ ...status, cloudError: true }, config)).toBe("CLOUD_ERROR");
  });
});

it("preserves strong rules and few-shots while capping eligible rewrite changes", () => {
  const base = baselineSpec(book);
  base.rules = Array.from({ length: 8 }, (_, i) => `AA rule ${i}`);
  const candidate = structuredClone(base);
  candidate.rules = Array.from({ length: 8 }, (_, i) => `BB rule ${i}`);
  // Six strong codes with two examples each leave two total slots.
  const protectedIds = Array.from({ length: 12 }, (_, i) => `t${i + 100}`);
  const pool = new Map(protectedIds.map((id, i) => [id, `KEEP_${Math.floor(i / 2)}`]));
  base.fewShotIds = protectedIds;
  candidate.fewShotIds = ["t001", "t002", "t003", "t004"];
  for (const id of candidate.fewShotIds) pool.set(id, id === "t004" ? "CC" : "BB");

  const merged = mergeTargetedRewrite(base, candidate, ["BB", "CC"], pool);
  expect(merged.spec.rules).toEqual(base.rules);
  expect(merged.spec.fewShotIds).toEqual([...protectedIds, "t001", "t002"]);
  expect(merged.ignoredChanges).toEqual(expect.arrayContaining([
    expect.stringMatching(/rule.*limit of 8/i),
    expect.stringMatching(/t003.*limit of 2.*BB/i),
    expect.stringMatching(/t004.*limit of 14/i),
  ]));
});

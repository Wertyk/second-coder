import { expect, it } from "vitest";
import { INVALID_CODE } from "../../src/domain/codebook/types";
import { codingCoverage, planCoding, plannedText, routeLabel, splitBatch } from "../../src/domain/coding/plan";

it("plans rows in ordinal order with rule batches, isolated long answers, and bounded truncation", () => {
  const long = "survey response ".repeat(300);
  const rows = [
    { id: "5", ordinal: 5, text: "Last answer", truncated: true },
    { id: "3", ordinal: 3, text: long },
    { id: "1", ordinal: 1, text: " n/a " },
    { id: "2", ordinal: 2, text: "…" },
    { id: "4", ordinal: 4, text: "Short answer" },
  ];
  const budget = { batchSize: 5, nanoTokenLimit: 1000, tokenSafety: 1, maxBatchInputTokens: 50, nanoEvidence: true };
  const plan = planCoding(rows, "System prompt", budget, () => 10);
  expect(plan.map(({ kind, rows }) => [kind, rows.map(row => row.id)])).toEqual([
    ["rule", ["1", "2"]], ["model", ["3"]], ["model", ["4", "5"]],
  ]);
  expect(plan[1].rows[0]).toMatchObject({ truncated: true });
  expect(plannedText(long, plan[1].rows[0])).toMatch(/^survey( (survey|response))*…$/);
  expect(plan[2].rows[1]).toEqual({ id: "5", truncated: true });
  expect(planCoding([rows[0], rows[4]], "System prompt", { ...budget, maxBatchInputTokens: 10 }, () => 10))
    .toHaveLength(2);
});

it("routes only calibrated confidence levels and excludes invalid or unscored labels from auto coverage", () => {
  const threshold = { levels: ["high" as const], pooledAcc: 0.932, coverage: 0.8 };
  expect([
    routeLabel("AA", "high", threshold),
    routeLabel("AA", "medium", threshold),
    routeLabel("OTHER", undefined, threshold),
    routeLabel(INVALID_CODE, "high", threshold),
  ]).toEqual(["auto", "review", "review", "review"]);
  expect(codingCoverage(1, 4)).toBe(0.25);
  expect(codingCoverage(0, 0)).toBe(0);
  expect(splitBatch([1, 2, 3])).toEqual([[1, 2], [3]]);
  expect(splitBatch([1])).toBeUndefined();
});

import { expect, it } from "vitest";
import type { Label } from "../../src/domain/codebook/types";
import { adjudicatedCode, adjudicationSummary, type Disagreement } from "../../src/domain/reliability/gold";

it("counts resolved disagreements that changed the reference to the model code", () => {
  const gold: Label = { id: "gold", rowId: "row", code: "AA", codebookHash: "book", coder: "human", round: "independent", createdAt: 0 };
  const disagreement: Disagreement = { rowId: gold.rowId, gold, nano: { ...gold, id: "nano", coder: "nano", code: "BB" } };
  const actions: [NonNullable<Label["resolution"]>, string?][] = [
    ["nano_right"], ["other_code", "BB"], ["other_code", "CC"], ["kept"], ["codebook_issue"],
  ];
  const resolved = actions.map(([resolution, otherCode]) => ({ ...disagreement, resolved: {
    ...gold, id: "adjudicated", round: "adjudicated" as const, resolution,
    code: adjudicatedCode(resolution, disagreement, ["AA", "BB", "CC"], otherCode)!,
  } }));
  expect(resolved.map(item => adjudicationSummary([item]).revisionRate)).toEqual([1, 1, 0, 0, 0]);
  expect(adjudicationSummary([disagreement, ...resolved])).toEqual({ disagreements: 6, resolved: 5, revisionRate: 0.4 });
  expect(adjudicationSummary([disagreement])).toEqual({ disagreements: 1, resolved: 0, revisionRate: null });
});

import { expect, it } from "vitest";
import { demoSpecGrid, demoTarget } from "../../src/domain/demo/specGrid";
import { reviewDemoResponses } from "../../src/domain/demo/quality";
import { buildDemoCsv } from "../../src/domain/demo/csv";
import { demoCodebook } from "../../src/dev/demo/codebook";

const grid = demoSpecGrid(demoCodebook);

it("produces the exact seeded quotas, with mixed examples and three OTHER scenarios", () => {
  expect(grid).toEqual(demoSpecGrid(demoCodebook));
  expect(grid).toHaveLength(240);
  expect(new Set(grid.map(spec => spec.specId)).size).toBe(240);
  for (const [code, target] of Object.entries(demoTarget)) {
    expect(grid.filter(spec => spec.primaryCode === code)).toHaveLength(target);
  }
  expect(grid.filter(spec => spec.secondaryCode)).toHaveLength(60);
  expect(grid.filter(spec => spec.secondaryCode).every(spec =>
    spec.secondaryCode !== spec.primaryCode && spec.primaryCode !== "OTHER",
  )).toBe(true);
  expect(grid.map(spec => spec.secondaryCode)).not.toContain("OTHER");
  for (const [bucket, count] of [["short", 72], ["medium", 120], ["long", 48]] as const) {
    expect(grid.filter(spec => spec.lengthBucket === bucket)).toHaveLength(count);
  }
  for (const kind of ["vague", "off_topic", "remote_work_no_factor"]) {
    expect(grid.filter(spec => spec.primaryCode === "OTHER" && spec.kind === kind)).toHaveLength(5);
  }
  expect(new Set(grid.map(spec => spec.persona.role)).size).toBeGreaterThan(5);
  expect(new Set(grid.map(spec => spec.style)).size).toBeGreaterThan(5);
});

it("drops unrequested IDs, checks length and deduplicates at the 0.5 Jaccard threshold across chunks", () => {
  const specs = grid.slice(0, 4).map(spec => ({ ...spec, lengthBucket: "short" as const }));
  const result = reviewDemoResponses(specs, { items: [
    { specId: specs[0].specId, text: "One two three four five" },
    { specId: specs[1].specId, text: "One two three four six" },
    { specId: specs[2].specId, text: "Tiny." },
    { specId: "unknown", text: "Nowhere close to that sentence" },
  ] }, [{ specId: "accepted", text: "One two three four seven" }]);
  expect(result.answers).toEqual([]);
  expect(result.exclusions).toEqual([
    { specId: specs[0].specId, reason: "duplicate" },
    { specId: specs[1].specId, reason: "duplicate" },
    { specId: specs[2].specId, reason: "length" },
    { specId: specs[3].specId, reason: "missing" },
  ]);
  expect(reviewDemoResponses(specs.slice(0, 1), { items: [{ specId: specs[0].specId, text: "Three words suffice" }] }).answers).toHaveLength(1);
});

it("shuffles responses, escapes RFC 4180 values, and preserves intended-code joins without padding", () => {
  const specs = grid.slice(0, 8);
  const answers = specs.map((spec, i) => ({ specId: spec.specId, text: `Example ${i}, with "quotes"\nand a newline` }));
  const result = buildDemoCsv(specs, answers);
  expect(result).toEqual(buildDemoCsv(specs, answers));
  expect(result.responsesCsv).toContain('"quotes""\nand a newline"');
  expect(result.intendedCsv.split("\r\n").filter(Boolean)).toHaveLength(9);
  expect(result.responsesCsv).toContain("r008,");
  expect(result.responsesCsv).not.toContain("r009,");
  expect(result.responsesCsv).not.toMatch(/^row_id,text\r\nr001,"Example 0,/);
});

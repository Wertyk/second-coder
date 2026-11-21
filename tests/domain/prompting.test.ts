import { describe, expect, it } from "vitest";
import { buildUserPrompt, parseBatchOutput, type OutputSpec } from "../../src/domain/compile/prompting/output";
import { estimateTokens, packBatches, rowBudget } from "../../src/domain/compile/prompting/batching";

const config = { nanoTokenLimit: 9_216, tokenSafety: 0.8, maxBatchInputTokens: 1_200, nanoEvidence: true };
const spec: OutputSpec = { mode: "batch", codes: ["WORKLOAD", "OTHER"], n: 2, evidence: true };
const rows = [{ id: "row-42", text: "Deadlines\n\r\nevery day." }, { id: "row-7", text: "Nothing in particular." }];

describe("token budgeting", () => {
  it.each([["", 0], ["abcd", 2], ["x".repeat(4000), 1150]])("estimates the specified inputs", (text, tokens) => {
    expect(estimateTokens(text)).toBe(tokens);
  });

  it("packs 12 short rows into batches of 5, 5, 2 deterministically", () => {
    const input = Array.from({ length: 12 }, (_, i) => ({ id: String(i), text: "Too many meetings." }));
    const packed = packBatches(input, 5, () => 1200);
    expect(packed.map(batch => batch.length)).toEqual([5, 5, 2]);
    expect(packed.flat()).toEqual(input);
    expect(packBatches(input, 5, () => 1200)).toEqual(packed);
  });

  it("isolates and truncates a huge middle row while preserving order", () => {
    const huge = { id: "long", text: "several words ".repeat(500) };
    const packed = packBatches([rows[0], huge, rows[1]], 5, () => 1200);
    expect(packed.map(batch => batch.map(row => row.id))).toEqual([["row-42"], ["long"], ["row-7"]]);
    expect(packed[1][0].text).toMatch(/ words…$| several…$/);
    expect(estimateTokens(packed[1][0].text)).toBeLessThanOrEqual(800);
    expect(huge.text).toHaveLength(7000);
  });

  it("accounts for the schema of each candidate batch and isolates rows over 150 tokens", () => {
    const input = [rows[0], { id: "over", text: "many words ".repeat(60) }, rows[1]];
    expect(packBatches(input, 5, () => 1200).map(batch => batch.length)).toEqual([1, 1, 1]);
    expect(packBatches(rows, 5, n => n === 1 ? 100 : 0)).toEqual([[rows[0]], [rows[1]]]);
  });

  it("clamps remaining budget to zero and rejects a system prompt above usable capacity", () => {
    expect(rowBudget(config, 2400, 100, 5)).toBe(1200);
    expect(rowBudget(config, 7200, 200, 5)).toBe(0);
    expect(() => rowBudget(config, 7373, 0, 1)).toThrow(RangeError);
  });
});

describe("fixed answer keys", () => {
  it("collapses line breaks and maps answers back to ids independent of property order", () => {
    expect(buildUserPrompt(rows)).toBe("Answers:\na1: Deadlines every day.\na2: Nothing in particular.");
    const result = parseBatchOutput(JSON.stringify({
      a2: { evidence: "Nothing", code: "OTHER", confidence: "high" },
      a1: { evidence: "Deadlines", code: "WORKLOAD", confidence: "medium" },
    }), rows, spec);
    expect(result).toMatchObject({
      validJson: true, retry: [],
      items: [{ rowId: "row-42", code: "WORKLOAD" }, { rowId: "row-7", code: "OTHER" }],
    });
  });

  it("marks unknown codes and missing keys invalid with retry ids", () => {
    expect(parseBatchOutput('{"a1":{"code":"UNKNOWN","confidence":"high","evidence":"Deadlines"}}', rows, spec))
      .toMatchObject({ validJson: true, retry: ["row-42", "row-7"], items: [
        { rowId: "row-42", code: "__INVALID__" }, { rowId: "row-7", code: "__INVALID__" },
      ] });
  });

  it("marks bad JSON invalid and schedules each row for retry", () => {
    expect(parseBatchOutput("not JSON", rows, spec)).toMatchObject({ validJson: false, retry: ["row-42", "row-7"] });
  });

  it("accepts bare and JSON-quoted enum output for a single row", () => {
    const single = { mode: "enum", codes: spec.codes, n: 1, evidence: false } as const;
    for (const text of ["WORKLOAD", '"WORKLOAD"']) {
      expect(parseBatchOutput(text, [rows[0]], single).items).toEqual([{ rowId: "row-42", code: "WORKLOAD" }]);
    }
  });
});

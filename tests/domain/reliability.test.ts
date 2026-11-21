import { describe, expect, it } from "vitest";
import { accuracy, cohenKappa, confusionMatrix } from "../../src/domain/reliability/kappa";

describe("single-label reliability", () => {
  it("computes κ for a 20/5/10/15 contingency table", () => {
    const a = [...Array<string>(25).fill("A"), ...Array<string>(25).fill("B")];
    const b = ["A", "B", "A", "B"].flatMap((label, i) => Array<string>([20, 5, 10, 15][i]).fill(label));
    expect(accuracy(a, b)).toBe(0.7);
    expect(cohenKappa(a, b)).toMatchObject({ po: 0.7, pe: 0.5 });
    expect(cohenKappa(a, b).kappa).toBeCloseTo(0.4);
  });

  it("computes κ for the specified eight multiclass judgments", () => {
    const result = cohenKappa(["A","B","C","A","B","C","A","A"], ["A","B","B","A","C","C","A","B"]);
    expect(result).toMatchObject({ po: 0.625, pe: 0.34375 });
    expect(result.kappa).toBeCloseTo(3 / 7);
  });

  it("returns −1 for systematic disagreement", () => {
    expect(cohenKappa([1, 1, 0, 0], [0, 0, 1, 1]).kappa).toBe(-1);
  });

  it("keeps observed agreement when variation is zero", () => {
    expect(cohenKappa(["X", "X"], ["X", "X"])).toEqual({ po: 1, pe: 1, kappa: null });
  });

  it("returns zero when only one coder varies", () => {
    expect(cohenKappa(["X","X","X","X"], ["X","Y","X","Y"]).kappa).toBe(0);
  });

  it("rejects length mismatch and handles empty vectors", () => {
    expect(() => cohenKappa(["X"], [])).toThrow(RangeError);
    expect(cohenKappa([], []).kappa).toBeNull();
    expect(accuracy([], [])).toBeNull();
  });

  it("counts invalid output as a disagreement in the matrix", () => {
    const gold = ["A", "B", "A"];
    const predictions = ["A", "__INVALID__", "B"];
    expect(confusionMatrix(gold, predictions)).toEqual({
      labels: ["A", "B", "__INVALID__"],
      matrix: [[1, 1, 0], [0, 0, 1], [0, 0, 0]],
    });
    expect(accuracy(gold, predictions)).toBe(1 / 3);
  });
});

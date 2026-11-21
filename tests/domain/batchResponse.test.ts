import { expect, it } from "vitest";
import { reviewBatchResponse } from "../../src/domain/compile/batchResponse";

const checkText = (item: unknown) => {
  if (typeof item !== "object" || item === null || !("text" in item)) {
    return { violation: "missing-required-field" as const };
  }
  return typeof item.text === "string" && item.text.trim()
    ? { value: item.text }
    : { violation: "invalid-field" as const };
};
const row = (specId: string, text = "usable") => ({ specId, text });

it("reports malformed shapes and missing required fields without leaking response data", () => {
  expect(reviewBatchResponse(["a"], { error: "private fixture" }, checkText)).toMatchObject({
    accepted: new Map(), unresolved: ["a"], structurallyValid: false, violations: expect.arrayContaining(["invalid-shape"]),
  });
  expect(reviewBatchResponse(["a", "b"], { items: [row("a"), { specId: "b" }] }, checkText)).toMatchObject({
    accepted: new Map([["a", "usable"]]), unresolved: ["b"], structurallyValid: false,
    violations: ["missing-required-field"],
  });
});

it("reports unknown IDs and excess items while keeping all requested answers", () => {
  const review = reviewBatchResponse(["a", "b"], { items: [row("b"), row("private fixture"), row("a")] }, checkText);
  expect(review).toMatchObject({
    accepted: new Map([["a", "usable"], ["b", "usable"]]), unresolved: [], structurallyValid: false,
    violations: expect.arrayContaining(["unknown-id", "too-many-items"]),
  });
  expect(review.violations.join(" ")).not.toContain("private fixture");
});

it("detects duplicated IDs even when their total does not exceed the request", () => {
  const review = reviewBatchResponse(["a", "b"], { items: [row("a", "first"), row("a", "second")] }, checkText);
  expect(review).toMatchObject({
    accepted: new Map([["a", "first"]]), unresolved: ["b"], structurallyValid: false,
    violations: expect.arrayContaining(["duplicate-id", "missing-id"]),
  });
});

it("detects an escaped duplicate JSON member and retains the first usable answer", () => {
  const text = '{"a2":{"text":"contains } and , and \\"quote\\""},"a1":{"text":"first"},"\\u00611":{}}';
  expect(reviewBatchResponse(["a1", "a2"], text, checkText, "keyed")).toMatchObject({
    accepted: new Map([["a1", "first"], ["a2", 'contains } and , and "quote"']]), unresolved: [],
    structurallyValid: false, violations: expect.arrayContaining(["duplicate-id", "too-many-items", "missing-required-field"]),
  });
});

it("marks a complete clean batch structurally valid in request order", () => {
  const review = reviewBatchResponse(["a", "b"], { items: [row("b", "B"), row("a", "A")] }, checkText);
  expect(review.structurallyValid).toBe(true);
  expect(review.unresolved).toEqual([]);
  expect(review.violations).toEqual([]);
  expect([...review.accepted]).toEqual([["a", "A"], ["b", "B"]]);
});

it("reports duplicate envelope and item fields in raw generator JSON before parsing can hide them", () => {
  const repeatedEnvelope = '{"items":[{"specId":"a","text":"usable"}],"items":[]}';
  expect(reviewBatchResponse(["a"], repeatedEnvelope, checkText)).toMatchObject({
    accepted: new Map([["a", "usable"]]), unresolved: [], structurallyValid: false, violations: ["duplicate-field"],
  });

  const repeatedField = '{"items":[{"specId":"foreign","specId":"a","text":"usable"}]}';
  expect(reviewBatchResponse(["a"], repeatedField, checkText)).toMatchObject({
    accepted: new Map([["a", "usable"]]), unresolved: [], structurallyValid: false, violations: ["duplicate-field"],
  });
});

import { expect, it } from "vitest";
import { diffWords } from "../../src/domain/reliability/wordDiff";

it("marks inserted words", () => {
  expect(diffWords("The model labeled responses.", "The model labeled survey responses.")).toEqual([
    { kind: "equal", text: "The model labeled" },
    { kind: "insert", text: " survey" },
    { kind: "equal", text: " responses." },
  ]);
});

it("marks deleted words", () => {
  expect(diffWords("The model labeled survey responses.", "The model labeled responses.")).toEqual([
    { kind: "equal", text: "The model labeled" },
    { kind: "delete", text: " survey" },
    { kind: "equal", text: " responses." },
  ]);
});

it("shows deletion and insertion for a replaced word", () => {
  expect(diffWords("Responses were routed.", "Responses were reviewed.")).toEqual([
    { kind: "equal", text: "Responses were" },
    { kind: "delete", text: " routed." },
    { kind: "insert", text: " reviewed." },
  ]);
});

it("emits one equal run for identical text", () => {
  const text = "The exact paragraph.\n";
  expect(diffWords(text, text)).toEqual([{ kind: "equal", text }]);
  expect(diffWords("", "")).toEqual([]);
});

it("uses word matches and preserves the whitespace of each version", () => {
  const original = "  Model labeled the sample.\n";
  const draft = "Model\tannotated the sample. ";
  const diff = diffWords(original, draft);
  expect(diff.filter(run => run.kind !== "insert").map(run => run.text).join("")).toBe(original);
  expect(diff.filter(run => run.kind !== "delete").map(run => run.text).join("")).toBe(draft);
  const matches = diff.filter(run => run.kind === "equal").map(run => run.text).join("");
  expect(matches).toBe("Model the sample.");
});

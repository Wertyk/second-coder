import { expect, it } from "vitest";
import { parseRewrite } from "../../src/domain/compile/prompting/rewrite";

const allowedCodes = ["WORKLOAD", "BOUNDARIES"];
const fewShotPool = new Map([["t001", "WORKLOAD"], ["example01", "BOUNDARIES"]]);
const trainIds = new Set(["t001"]);
const rewrite = {
  changeNotes: "Clarify definitions.",
  codes: allowedCodes.map(id => ({ id, definition: "A fictional definition.", includeCues: [], excludeCues: [] })),
  rules: [],
  fewShotIds: ["example01"],
  suspectLabels: [{ id: "t001", reason: "Review the label." }],
  targetedExamples: [{ text: "Fictional example.", code: "WORKLOAD", confusableWith: "BOUNDARIES" }],
};

it("accepts rewriting suggestions within the requested train and code pools", () => {
  expect(parseRewrite(JSON.stringify(rewrite), fewShotPool, allowedCodes, trainIds))
    .toMatchObject({ fewShotIds: ["example01"] });
});

it.each([
  ["a suspect id eligible only as a few-shot", { suspectLabels: [{ id: "example01", reason: "Review." }] }],
  ["a targeted example with an unrequested code", { targetedExamples: [{ ...rewrite.targetedExamples[0], code: "UNKNOWN" }] }],
  ["a targeted example with an unrequested confusable code", {
    targetedExamples: [{ ...rewrite.targetedExamples[0], confusableWith: "UNKNOWN" }],
  }],
  ["an unrequested few-shot", { fewShotIds: ["t999"] }],
] as const)("rejects %s", (_, patch) => {
  expect(() => parseRewrite(JSON.stringify({ ...rewrite, ...patch }), fewShotPool, allowedCodes, trainIds)).toThrow();
});

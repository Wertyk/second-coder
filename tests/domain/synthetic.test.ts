import { describe, expect, it } from "vitest";
import type { SyntheticExample, SyntheticSplit } from "../../src/domain/codebook/types";
import type { GenerationSpec } from "../../src/domain/compile/specGrid";
import {
  mergeSyntheticItems, parseGenerationItems, specsToRepair, summarizeSyntheticSplit,
} from "../../src/domain/compile/synthetic";

function grid(split: SyntheticSplit): GenerationSpec[] {
  return ["WORKLOAD", "OTHER"].flatMap((code, c) => Array.from({ length: 4 }, (_, i) => ({
    id: `${split[0]}${c * 4 + i + 1}`, code, split, kind: "typical", words: [8, 12],
    style: "terse", persona: { role: "analyst", household: "alone", country: "Canada", yearsRemote: 1 },
  })));
}

const train = grid("train");
const val = grid("val");
const answer = (spec: GenerationSpec, text = "My deadlines make it hard to take breaks."): SyntheticExample => ({
  id: spec.id, codebookHash: "fixture", text, code: spec.code, split: spec.split, kind: spec.kind,
  origin: "gen", rationale: "",
});

describe("synthetic post-processing", () => {
  it("keeps an out-of-bucket item with its length exclusion", () => {
    expect(mergeSyntheticItems(train, [], [answer(train[0], "Too short.")])).toEqual([
      { ...answer(train[0], "Too short."), excluded: "length" },
    ]);
  });

  it("marks a within-split overlap at exactly 0.5 Jaccard as duplicate", () => {
    const first = answer(train[0], "one two three four five");
    const second = answer(train[1], "one two three four six");
    expect(mergeSyntheticItems(train, [], [first, second])).toEqual([first, { ...second, excluded: "duplicate" }]);
  });

  it("marks a validation overlap with valid train text as a leak", () => {
    const first = answer(train[0]);
    const heldOut = answer(val[0]);
    expect(mergeSyntheticItems(val, [], [heldOut], [first])).toEqual([{ ...heldOut, excluded: "leak" }]);
    expect(mergeSyntheticItems(val, [], [heldOut], [{ ...first, excluded: "length" }])).toEqual([heldOut]);
    expect(mergeSyntheticItems(val, [heldOut], [], [first])).toEqual([{ ...heldOut, excluded: "leak" }]);
  });

  it("keeps accepted text when a repair collides and replaces an exclusion with a valid repair", () => {
    const accepted = answer(train[1]);
    const excluded = { ...answer(train[0], "Short."), excluded: "length" } as const;
    expect(mergeSyntheticItems(train, [excluded, accepted], [answer(train[0])])).toEqual([excluded, accepted]);
    const repaired = answer(train[0], "The new schedule lets me sleep much longer.");
    expect(mergeSyntheticItems(train, [excluded, accepted], [repaired])).toEqual([repaired, accepted]);
  });

  it("is usable with three valid per class and incomplete with two in a class", () => {
    const items = train.map(spec => answer(spec));
    items[0] = { ...items[0], excluded: "length" };
    items[4] = { ...items[4], excluded: "duplicate" };
    expect(summarizeSyntheticSplit(train, items)).toMatchObject({
      usable: true, valid: 6, total: 8, missing: 0, excludedByReason: { length: 1, duplicate: 1, leak: 0 },
    });
    items[1] = { ...items[1], excluded: "length" };
    expect(summarizeSyntheticSplit(train, items)).toMatchObject({ usable: false, valid: 5 });
  });

  it("repairs exactly the union of missing and excluded IDs in grid order", () => {
    const items = train.slice(1).map(spec => answer(spec));
    items[2] = { ...items[2], excluded: "duplicate" };
    expect(specsToRepair(train, items).map(spec => spec.id)).toEqual(["t1", "t4"]);
  });

  it("salvages a valid minority and rejects blank text or missing rationale", () => {
    const replies = [
      { specId: "t1", text: "This is a fictional answer.", rationale: "" },
      { specId: "t2", text: "  ", rationale: "Fictional" },
      { specId: "t3", text: "Missing the rationale." },
      { specId: "unknown", text: "Unknown answer.", rationale: "" },
    ];
    const review = parseGenerationItems({ items: replies }, train, "fixture");
    expect([...review.accepted.keys()]).toEqual(["t1"]);
    expect(review.violations).toEqual(expect.arrayContaining(["missing-required-field", "unknown-id", "invalid-field"]));
    expect(parseGenerationItems(undefined, train, "fixture").accepted.size).toBe(0);
  });
});

import { describe, expect, it } from "vitest";
import { codebookHash } from "../../src/domain/codebook/hash";
import { specGrid } from "../../src/domain/compile/specGrid";
import { buildSystemPrompt } from "../../src/domain/compile/prompting/system";
import { buildT1Prompt, buildT2Prompt } from "../../src/domain/compile/teacherPrompts";
import { shuffle } from "../../src/domain/shared/rng";
import type { SyntheticExample } from "../../src/domain/codebook/types";
import { demoCodebook } from "../../src/dev/demo/codebook";

describe("codebook preparation", () => {
  it("hashes equivalent object key orders equally and detects a definition change", async () => {
    const one = { name: "Test", codes: [{ id: "AA", definition: "a" }] };
    const two = { codes: [{ definition: "a", id: "AA" }], name: "Test" };
    const changed = { ...two, codes: [{ ...two.codes[0], definition: "b" }] };
    const digest = await codebookHash(one, crypto.subtle);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(await codebookHash(two, crypto.subtle)).toBe(digest);
    expect(await codebookHash(changed, crypto.subtle)).not.toBe(digest);
  });

  it.each([[4, 32, 1, 2], [6, 48, 2, 3]] as const)("creates a seeded and balanced %i-per-class grid for each split", (count, size, typical, boundary) => {
    const grid = specGrid(demoCodebook, count, 20261119);
    expect(specGrid(demoCodebook, count, 20261119)).toEqual(grid);
    expect(specGrid(demoCodebook, count, 20261120)).not.toEqual(grid);
    expect(new Set(grid.map(spec => spec.id)).size).toBe(size * 2);
    for (const split of ["train", "val"]) {
      const entries = grid.filter(spec => spec.split === split);
      expect(entries).toHaveLength(size);
      for (const code of demoCodebook.codes) {
        const specs = entries.filter(spec => spec.code === code.id);
        expect(specs.filter(spec => spec.kind === "typical")).toHaveLength(typical);
        expect(specs.filter(spec => spec.kind === "hard_positive")).toHaveLength(1);
        expect(specs.filter(spec => spec.kind === "boundary")).toHaveLength(boundary);
      }
      for (const [kind, expected] of [["vague", 2], ["off_topic", 1], ["boundary", count - 3]]) {
        expect(entries.filter(spec => spec.code === "OTHER" && spec.kind === kind)).toHaveLength(Number(expected));
      }
      expect(entries.find(spec => spec.code === "WORKLOAD" && spec.kind === "boundary")?.confusableWith).toBe("BOUNDARIES");
    }
  });

  it("renders each definition exactly once and reserves the output instructions for the builder", () => {
    const prompt = buildSystemPrompt(demoCodebook);
    for (const code of [...demoCodebook.codes.map(code => code.id), "OTHER"]) {
      expect(prompt.match(new RegExp(`^${code}:`, "gm"))).toHaveLength(1);
    }
    expect(prompt).toContain(demoCodebook.primaryRule);
    expect(prompt).toContain("up to 8 words copied exactly");
    expect(buildSystemPrompt(demoCodebook, undefined, [], "enum")).toContain("Return only the code");
  });

  it("rejects a few-shot reference to held-out validation", () => {
    expect(() => buildSystemPrompt(demoCodebook, {
      codes: [], rules: [], changeNotes: "", fewShotIds: ["v001"],
    })).toThrow(/few-shot/i);
  });

  it("shuffles to a repeatable order without changing the input", () => {
    const input = [1, 2, 3, 4, 5];
    expect(shuffle(input, 42)).toEqual([1, 5, 3, 2, 4]);
    expect(input).toEqual([1, 2, 3, 4, 5]);
  });

  it("keeps the T1 validation specs and T2 training payloads separate", () => {
    const grid = specGrid(demoCodebook, 4, 42);
    const t1 = buildT1Prompt(demoCodebook, grid.filter(spec => spec.split === "val"));
    expect(t1.userPrompt).toContain('"id":"v001"');
    expect(t1.userPrompt).not.toContain('"id":"t001"');
    expect(t1.systemInstruction).toContain("fictional");
    const train: SyntheticExample = {
      id: "t001", split: "train", text: "Training-only fictional answer.",
      codebookHash: "fixture", code: "WORKLOAD", kind: "boundary", origin: "gen", rationale: "",
    };
    const t2 = buildT2Prompt(demoCodebook, "Baseline", [train], [{ rowId: "t001", code: "OTHER" }], 2400);
    expect(t2.userPrompt).toContain(train.text);
    expect(t2.userPrompt).toContain('"gold":"WORKLOAD","pred":"OTHER","count":1');
    expect(() => buildT2Prompt(demoCodebook, "Baseline", [{ ...train, id: "v001", split: "val" }], [], 2400))
      .toThrow("T2 requires training data only.");
  });
});

it("excludes researcher examples from both teacher prompts, including the rendered T2 baseline", () => {
  const restricted = { ...demoCodebook, settings: { excludeExamplesFromTeacher: true } };
  const example = restricted.codes[0].examples[0];
  const t1 = buildT1Prompt(restricted, []);
  const t2 = buildT2Prompt(restricted, buildSystemPrompt(restricted), [], [], 2400);
  for (const prompt of [t1, t2]) {
    expect(prompt.userPrompt).not.toContain(example.text);
    expect(prompt.userPrompt).not.toContain(example.id);
  }
  expect(buildSystemPrompt(restricted)).toContain(example.text);
});

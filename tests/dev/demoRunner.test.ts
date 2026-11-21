import { expect, it, vi } from "vitest";
import { reviewDemoResponses, type DemoAnswer } from "../../src/domain/demo/quality";
import { demoSpecGrid } from "../../src/domain/demo/specGrid";
import { demoCodebook } from "../../src/dev/demo/codebook";
import { createDemoRunner } from "../../src/dev/generateDemo/runner";

const specs = demoSpecGrid(demoCodebook);
const response = (requested: readonly (typeof specs)[number][], chunk = requested, previous?: readonly DemoAnswer[]) => ({
  reviewed: reviewDemoResponses(requested, { items: chunk.map(spec => ({
    specId: spec.specId,
    text: Array.from({ length: spec.lengthBucket === "long" ? 60 : spec.lengthBucket === "medium" ? 20 : 8 },
      (_, i) => `${spec.specId}word${i}`).join(" "),
  })) }, previous),
  metrics: { model: "fixture", models: ["fixture"], attempts: 1, latencyMs: 10 },
});

it("requests 12 sequential chunks with one repair, caches completed work, and resumes only the missing chunks", async () => {
  let cache = "";
  const storage = { read: () => cache || null, write: (value: string) => { cache = value; }, clear: () => { cache = ""; } };
  let inFlight = 0;
  const request = vi.fn(async (chunk: readonly (typeof specs)[number][], phase: "initial" | "repair", previous?: readonly DemoAnswer[]) => {
    expect(++inFlight).toBe(1);
    await Promise.resolve();
    inFlight--;
    if (request.mock.calls.length === 3) throw new Error("Fixture interruption");
    if (request.mock.calls.length === 1) return response(chunk, chunk.slice(0, -1), previous);
    if (phase === "repair") return response(chunk, [], previous); // Leave one row excluded after the only repair.
    return response(chunk, chunk, previous);
  });
  const runner = createDemoRunner({ specs, fingerprint: "fixture", request, storage });
  await expect(runner.run()).rejects.toThrow("Fixture interruption");
  expect(runner.read()).toHaveLength(1);
  const resumed = createDemoRunner({ specs, fingerprint: "fixture", request, storage });
  const result = await resumed.run();
  expect(result).toHaveLength(12);
  expect(result.flatMap(chunk => chunk.answers)).toHaveLength(239);
  expect(result.flatMap(chunk => chunk.exclusions)).toEqual([{ specId: specs[19].specId, reason: "missing" }]);
  expect(request.mock.calls.map(([chunk]) => chunk.length)).toEqual([20, 1, ...Array<number>(12).fill(20)]);
  expect(request.mock.calls.filter(([, phase]) => phase === "repair")).toHaveLength(1);
  await resumed.run();
  expect(request).toHaveBeenCalledTimes(14);
  resumed.reset();
  expect(resumed.read()).toEqual([]);
});

it("records model provenance, hashes and missing rows without adding artificial responses", async () => {
  const { demoArtifacts, generatorHashes } = await import("../../src/dev/generateDemo/artifacts");
  const selected = specs.slice(0, 2);
  const hash = await generatorHashes(crypto.subtle);
  const date = "2026-11-20T00:00:00.000Z";
  const initial = { model: "fixture-fallback", models: ["fixture-primary", "fixture-fallback"], attempts: 2, latencyMs: 100 };
  const files = demoArtifacts(selected, [{
    initial, repair: { ...initial, attempts: 1 }, answers: [{ specId: selected[0].specId, text: "Fictional response." }],
    exclusions: [{ specId: selected[1].specId, reason: "missing" }], initialExclusions: [{ specId: selected[1].specId, reason: "length" }],
  }], hash, date);

  expect(JSON.parse(files["generation.json"])).toMatchObject({
    appVersion: "0.1.0", date, targetRows: 2, validRows: 1, missingRows: 1, repairCalls: 1,
    hashes: { systemPrompt: expect.stringMatching(/^[a-f0-9]{64}$/), promptTemplate: expect.stringMatching(/^[a-f0-9]{64}$/) },
    models: ["fixture-primary", "fixture-fallback"],
    chunks: [{ initial, valid: 1, exclusions: [{ specId: selected[1].specId, reason: "missing" }] }],
  });
  expect(files["responses.csv"]).toBe("row_id,text\r\nr001,Fictional response.\r\n");
  expect(files["DATA_CARD.md"]).toMatch(/fully synthetic and fictional/);
  expect(files["DATA_CARD.md"]).toContain("Apache-2.0");
});

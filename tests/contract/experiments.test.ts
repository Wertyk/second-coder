// @vitest-environment happy-dom
import { deleteApp, getApp } from "firebase/app";
import { InferenceSource, ThinkingLevel } from "firebase/ai";
import { afterAll, expect, it, vi } from "vitest";
import { codeIds, type SyntheticExample } from "../../src/domain/codebook/types";
import { specGrid } from "../../src/domain/compile/specGrid";
import { summarizeSyntheticSplit } from "../../src/domain/compile/synthetic";
import { demoCodebook } from "../../src/dev/demo/codebook";

vi.mock("../../src/dev/spike/audit", async importOriginal => {
  const original = await importOriginal<typeof import("../../src/dev/spike/audit")>();
  const { fakeAudit } = await import("../fakes/ai");
  return { ...original, spikeAudit: fakeAudit() };
});
import type { SyntheticSet } from "../../src/dev/spike/synthetic";

afterAll(async () => {
  await deleteApp(getApp());
  delete self.FIREBASE_APPCHECK_DEBUG_TOKEN;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("executes S1–S8 through the SDK with paired prompts, isolated concurrency, and a train-only teacher request", async () => {
  for (const key of ["API_KEY", "AUTH_DOMAIN", "PROJECT_ID", "MESSAGING_SENDER_ID", "APP_ID"]) {
    vi.stubEnv(`VITE_FIREBASE_${key}`, "fixture");
  }
  vi.stubEnv("VITE_RECAPTCHA_ENTERPRISE_SITE_KEY", "fixture");
  vi.stubEnv("VITE_APPCHECK_DEBUG_TOKEN", "fixture");
  vi.stubGlobal("grecaptcha", { enterprise: { ready: (callback: () => void) => callback(), render: vi.fn() } });
  vi.spyOn(console, "log").mockImplementation(() => {});
  const teacherRequests: { model: string; prompt: string; fewShotIds: string[]; thinking: string }[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith(":exchangeDebugToken")) {
      return Response.json({ token: "fixture", ttl: "3600s" });
    }
    const model = url.pathname.match(/\/models\/(gemini-3\.8-flash|gemini-4-hydrogen|gemini-3\.5-flash-lite):generateContent$/)?.[1];
    if (url.hostname !== "firebasevertexai.googleapis.com" || !model) {
      throw new Error("Unexpected endpoint during the experiments.");
    }
    const request = JSON.parse(String(init?.body));
    teacherRequests.push({
      model,
      prompt: request.contents[0].parts[0].text,
      fewShotIds: request.generationConfig.responseSchema.properties.fewShotIds.items.enum,
      thinking: request.generationConfig.thinkingConfig?.thinkingLevel,
    });
    if (model !== "gemini-3.5-flash-lite" || teacherRequests.length === 5) {
      return Response.json({ error: { message: "Fixture capacity error" } }, { status: 503 });
    }
    const text = JSON.stringify({
      codes: codeIds(demoCodebook).map(id => ({ id, definition: `Apply ${id} when it fits.`, includeCues: [], excludeCues: [] })),
      fewShotIds: ["t001"],
      rules: ["If there is no factor, use OTHER."],
      changeNotes: "Test rewrite",
    });
    return Response.json({ candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP" }] });
  });
  vi.stubGlobal("fetch", fetch);

  let simultaneous = 0;
  let measureConcurrency = false;
  let signalBothStarted: () => void;
  const bothStarted = new Promise<void>(resolve => { signalBothStarted = resolve; });
  const create = vi.fn().mockImplementation(async () => ({
    destroy: vi.fn(),
    prompt: async (_prompt: unknown, { responseConstraint }: { responseConstraint: { properties?: object } }) => {
      if (!responseConstraint.properties) return '"OTHER"';
      const keys = Object.keys(responseConstraint.properties);
      if (measureConcurrency && keys.length === 5) {
        if (++simultaneous === 2) signalBothStarted();
        await bothStarted;
      }
      return JSON.stringify(Object.fromEntries(keys.map(key => [key, {
        evidence: "Fixture", code: "OTHER", confidence: "high",
      }])));
    },
  }));
  vi.stubGlobal("LanguageModel", { availability: async () => "available", create });
  const { runExperiment } = await import("../../src/dev/spike/experiments");
  const { syntheticSchemaVersion, syntheticSeed } = await import("../../src/dev/spike/synthetic");
  const grid = specGrid(demoCodebook, 4, syntheticSeed);
  const items = grid.map((spec): SyntheticExample => ({
    ...spec, codebookHash: "fixture", text: `Fixture synthetic response ${spec.id}.`, origin: "gen", rationale: "",
  }));
  const trainGrid = grid.filter(spec => spec.split === "train");
  const valGrid = grid.filter(spec => spec.split === "val");
  const data: SyntheticSet = {
    schema: syntheticSchemaVersion,
    seed: syntheticSeed,
    codebookHash: "fixture",
    items,
    teacherCalls: {},
    splitStatus: {
      train: { ...summarizeSyntheticSplit(trainGrid, items), repairAttempted: false },
      val: { ...summarizeSyntheticSplit(valGrid, items), repairAttempted: false },
    },
  };

  type Run = Awaited<ReturnType<typeof runExperiment>>;
  const history: Run[] = [];
  async function run(id: Run["id"]) {
    const result = await runExperiment(id, data, history, vi.fn(), vi.fn(), "gemini-4-hydrogen");
    history.push(result);
    return result;
  }

  const s1 = await run("S1");
  expect(s1.evaluations.latency.calls).toHaveLength(10);
  expect(s1.details).toMatchObject({ coldMs: expect.any(Number), warmMedianMs: expect.any(Number), warmP90Ms: expect.any(Number) });
  const s2 = await run("S2");
  expect(s2.evaluations.train.calls).toHaveLength(32);
  expect(s2.evaluations.val.calls).toHaveLength(32);
  expect(s2.evaluations.val.mode).toBe("enum");
  expect((await run("S3")).evaluations.val.calls).toHaveLength(32);
  const s4 = (await run("S4")).evaluations.val;
  expect(s4.calls.map(call => call.answers.length)).toEqual([5, 5, 5, 5, 5, 5, 2]);
  expect(s4.position.map(item => item.n)).toEqual([7, 7, 6, 6, 6]);

  const s5 = await run("S5");
  const short = s5.evaluations["600 tokens"];
  const long = s5.evaluations["2,400 tokens"];
  expect([short.systemTokens, long.systemTokens]).toEqual([600, 2400]);
  expect(short.calls).toHaveLength(10);
  expect(long.calls).toHaveLength(10);
  expect(short.predictions.map(row => row.rowId)).toEqual(long.predictions.map(row => row.rowId));

  expect((await run("S6")).details).toMatchObject({ flips: 0, agreement: 1, compileMinDeltaItems: 0 });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  const rewrite = run("S7");
  await vi.advanceTimersByTimeAsync(8_000);
  const s7 = await rewrite;
  vi.useRealTimers();
  expect(s7.rewrite?.changeNotes).toBe("Test rewrite");
  expect(s7.evaluations.val.predictions).toHaveLength(32);
  expect(s7.teacherCall).toMatchObject({ inferenceSource: InferenceSource.IN_CLOUD, model: "gemini-3.5-flash-lite", attempts: 6 });
  expect(teacherRequests.map(request => request.model)).toEqual([
    ...Array<string>(4).fill("gemini-4-hydrogen"), "gemini-3.5-flash-lite", "gemini-3.5-flash-lite",
  ]);
  expect(teacherRequests.every(request => request.thinking === ThinkingLevel.MEDIUM)).toBe(true);
  expect(teacherRequests[0].prompt).toContain("Fixture synthetic response t001.");
  expect(teacherRequests[0].prompt).not.toContain("Fixture synthetic response v");
  expect(teacherRequests[0].fewShotIds).toContain("t001");
  expect(teacherRequests[0].fewShotIds.every(id => !id.startsWith("v"))).toBe(true);

  measureConcurrency = true;
  const s8 = (await run("S8")).evaluations.val;
  expect(simultaneous).toBe(2);
  expect(s8.calls.map(call => call.answers.length)).toEqual([5, 5]);
  expect(s8.calls.every(call => call.inferenceSource === InferenceSource.ON_DEVICE)).toBe(true);
  expect(s8.validJsonRate).toBe(1);
  expect(fetch.mock.calls.filter(([url]) => !String(url).includes(":exchangeDebugToken"))).toHaveLength(6);

  const filtered = items.map((item): SyntheticExample => item.id === "t001" || item.id === "v001"
    ? { ...item, excluded: "length" } : item);
  const reduced = await runExperiment("S2", {
    ...data, items: filtered,
    splitStatus: {
      train: { ...summarizeSyntheticSplit(trainGrid, filtered), repairAttempted: true },
      val: { ...summarizeSyntheticSplit(valGrid, filtered), repairAttempted: true },
    },
  }, [], vi.fn(), vi.fn());
  expect(reduced.evaluations.train.predictions).toHaveLength(31);
  expect(reduced.evaluations.val.predictions).toHaveLength(31);
  expect(reduced.evaluations.train.predictions.some(item => item.rowId === "t001")).toBe(false);
  expect(reduced.evaluations.val.predictions.some(item => item.rowId === "v001")).toBe(false);
});

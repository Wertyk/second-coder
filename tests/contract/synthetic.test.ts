// @vitest-environment happy-dom
import { deleteApp, getApps } from "firebase/app";
import { ThinkingLevel } from "firebase/ai";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { defaults } from "../../src/application/config/defaults";
import { specGrid } from "../../src/domain/compile/specGrid";
import { fakeAudit } from "../fakes/ai";
import { demoCodebook } from "../../src/dev/demo/codebook";

const fixtures = vi.hoisted(() => ({ audit: undefined as unknown as ReturnType<typeof fakeAudit> }));
vi.mock("../../src/dev/spike/audit", async importOriginal => {
  const original = await importOriginal<typeof import("../../src/dev/spike/audit")>();
  return { ...original, get spikeAudit() { return fixtures.audit; } };
});

beforeAll(() => {
  for (const key of ["API_KEY", "AUTH_DOMAIN", "PROJECT_ID", "MESSAGING_SENDER_ID", "APP_ID"]) {
    vi.stubEnv(`VITE_FIREBASE_${key}`, "fixture");
  }
  vi.stubEnv("VITE_RECAPTCHA_ENTERPRISE_SITE_KEY", "fixture");
  vi.stubEnv("VITE_APPCHECK_DEBUG_TOKEN", "fixture");
  vi.stubGlobal("grecaptcha", { enterprise: { ready: (callback: () => void) => callback(), render: vi.fn() } });
  vi.spyOn(console, "log").mockImplementation(() => {});
});

beforeEach(() => { fixtures.audit = fakeAudit(); });

afterEach(() => {
  localStorage.clear();
  vi.useRealTimers();
});

afterAll(async () => {
  await Promise.all(getApps().map(app => deleteApp(app)));
  delete self.FIREBASE_APPCHECK_DEBUG_TOKEN;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("saves train before validation, resumes only val with fallback, and reuses the combined JSON", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.spyOn(Math, "random").mockReturnValue(0.5);

  const { cachedSynthetic, cacheSynthetic, clearSyntheticCache, generateSynthetic, parseSyntheticSet, syntheticSeed } =
    await import("../../src/dev/spike/synthetic");
  const grid = specGrid(demoCodebook, 4, syntheticSeed);
  const requests: { split: string; model: string; thinking: string }[] = [];
  const primaryModel = defaults.teacher_model;
  const fallbackModel = defaults.teacher_fallback_model;
  const resumeModel = "gemini-3.8-flash";
  let phase: "unavailable" | "denied" | "resumed" = "unavailable";

  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith(":exchangeDebugToken")) {
      return Response.json({ token: "fixture", ttl: "3600s" });
    }
    const model = url.pathname.match(/\/models\/([^/]+):generateContent$/)?.[1];
    if (url.hostname !== "firebasevertexai.googleapis.com" || !model) throw new Error("Unexpected SDK request.");
    const request = JSON.parse(String(init?.body));
    const ids: string[] = request.generationConfig.responseSchema.properties.items.items.properties.specId.enum;
    const split = ids[0].startsWith("t") ? "train" : "val";
    requests.push({ split, model, thinking: request.generationConfig.thinkingConfig?.thinkingLevel });
    if (split === "val" && phase === "denied") {
      return Response.json({ error: { message: "Fixture rejection" } }, { status: 403 });
    }
    if (split === "val" && (phase === "unavailable" || model !== fallbackModel)) {
      return Response.json({ error: { message: "Fixture error" } }, { status: 500 });
    }
    const items = grid.filter(spec => spec.split === split).map(spec => ({
      specId: spec.id,
      text: Array.from({ length: spec.words[0] }, (_, i) => `${spec.id}word${i}`).join(" "),
      rationale: "Fictional fixture",
    }));
    return Response.json({ candidates: [{
      content: { role: "model", parts: [{ text: JSON.stringify({ items }) }] }, finishReason: "STOP",
    }] });
  }));

  const onUpdate = vi.fn();
  const first = expect(generateSynthetic(onUpdate)).rejects.toMatchObject({ code: "cloud-chain-exhausted", allQuota: false });
  await vi.waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(2));
  await vi.advanceTimersByTimeAsync(12_000);
  await first;
  expect(onUpdate.mock.lastCall?.[0].items).toHaveLength(32);
  const partial = await cachedSynthetic();
  expect(partial?.items).toHaveLength(32);
  expect(partial?.items.every(item => item.split === "train")).toBe(true);
  expect(partial?.teacherCalls?.train).toMatchObject({ model: primaryModel, attempts: 1 });
  expect(requests.map(request => [request.split, request.model])).toEqual([
    ["train", primaryModel],
    ...Array.from({ length: 4 }, () => ["val", primaryModel]),
    ...Array.from({ length: 4 }, () => ["val", fallbackModel]),
    ...Array.from({ length: 4 }, () => ["val", defaults.cloud_last_resort_model]),
  ]);

  phase = "denied";
  await expect(generateSynthetic(onUpdate)).rejects.toMatchObject({ customErrorData: { status: 403 } });
  expect(requests.slice(13).map(request => [request.split, request.model])).toEqual([["val", primaryModel]]);
  expect(await cachedSynthetic()).toEqual(partial);

  phase = "resumed";
  const resumed = generateSynthetic(onUpdate, resumeModel);
  await vi.waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(15));
  await vi.advanceTimersByTimeAsync(12_000);
  const data = await resumed;
  expect(data.items).toHaveLength(64);
  expect(data.items.slice(0, 32)).toEqual(partial?.items);
  expect(data.teacherCalls?.val).toMatchObject({
    model: fallbackModel, attempts: 5, latencyMs: expect.any(Number), totalLatencyMs: expect.any(Number),
  });
  expect(requests.slice(14).map(request => [request.split, request.model])).toEqual([
    ...Array.from({ length: 4 }, () => ["val", resumeModel]), ["val", fallbackModel],
  ]);
  expect(requests.every(request => request.thinking === ThinkingLevel.LOW)).toBe(true);
  await generateSynthetic(onUpdate);
  expect(requests).toHaveLength(19);

  const combinedJson = JSON.stringify(data);
  clearSyntheticCache();
  expect(await cachedSynthetic()).toBeUndefined();
  cacheSynthetic(await parseSyntheticSet(combinedJson));
  expect(await cachedSynthetic()).toEqual(data);
  const legacyJson = JSON.stringify({ ...data, schema: "second-coder.synthetic/v1", teacherCalls: undefined });
  clearSyntheticCache();
  localStorage.setItem("second-coder.synthetic/v1", legacyJson);
  expect(await cachedSynthetic()).toBeUndefined();
  const legacy = await parseSyntheticSet(legacyJson);
  expect(legacy.schema).toBe("second-coder.synthetic/v2");
  expect(legacy.items).toEqual(data.items);
});

function stubQualityResponses(
  grid: ReturnType<typeof specGrid>,
  chooseBadIds: (ids: string[]) => Promise<readonly string[]> | readonly string[],
  modify?: (items: { specId: string; text: string; rationale?: string }[], ids: string[]) => void,
) {
  const requested: string[][] = [];
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith(":exchangeDebugToken")) {
      return Response.json({ token: "fixture", ttl: "3600s" });
    }
    if (url.hostname !== "firebasevertexai.googleapis.com" || !url.pathname.endsWith(":generateContent")) {
      throw new Error("Unexpected SDK request.");
    }
    const body = JSON.parse(String(init?.body));
    const ids: string[] = body.generationConfig.responseSchema.properties.items.items.properties.specId.enum;
    requested.push(ids);
    const badIds = await chooseBadIds(ids);
    const items = grid.filter(spec => ids.includes(spec.id)).map(spec => ({
      specId: spec.id,
      text: badIds.includes(spec.id) ? "Short." :
        Array.from({ length: spec.words[0] }, (_, i) => `${spec.id}word${i}`).join(" "),
      rationale: "Fictional fixture",
    }));
    modify?.(items, ids);
    return Response.json({ candidates: [{
      content: { role: "model", parts: [{ text: JSON.stringify({ items }) }] }, finishReason: "STOP",
    }] });
  }));
  return requested;
}

it.each([true, false])("repairs exactly one out-of-bucket spec, valid repair = %s", async repairSucceeds => {
  const { cachedSynthetic, clearSyntheticCache, generateSynthetic, parseSyntheticSet, cacheSynthetic, syntheticSeed } =
    await import("../../src/dev/spike/synthetic");
  const grid = specGrid(demoCodebook, 4, syntheticSeed);
  const badId = "t024";
  let acceptedBeforeRepair: NonNullable<Awaited<ReturnType<typeof cachedSynthetic>>>["items"] | undefined;
  const requested = stubQualityResponses(grid, async ids => {
    if (!ids.includes(badId)) return [];
    if (ids.length > 1) return [badId];
    const saved = await cachedSynthetic();
    expect(saved?.items.find(item => item.id === badId)?.excluded).toBe("length");
    acceptedBeforeRepair = saved!.items.filter(item => !item.excluded);
    expect(acceptedBeforeRepair).toHaveLength(31);
    return repairSucceeds ? [] : [badId];
  });
  const result = await generateSynthetic(vi.fn());
  expect(requested).toEqual([grid.slice(0, 32).map(spec => spec.id), [badId], grid.slice(32).map(spec => spec.id)]);
  expect(await fixtures.audit.ledger.list()).toMatchObject([
    { feature: "spike/generation", status: "invalid", errorCode: "invalid-output", items: 32 },
    repairSucceeds
      ? { feature: "spike/generation/retry", status: "ok", items: 1 }
      : { feature: "spike/generation/retry", status: "invalid", errorCode: "invalid-output", items: 1 },
    { feature: "spike/generation", status: "ok", items: 32 },
  ]);
  expect(result.items.filter(item => item.split === "train" && item.id !== badId)).toEqual(acceptedBeforeRepair);
  const length = repairSucceeds ? 0 : 1;
  expect(result.splitStatus.train).toMatchObject({
    usable: true, repairAttempted: true, valid: 32 - length, total: 32, excludedByReason: { length },
  });
  expect(result.items.find(item => item.id === badId)?.excluded).toBe(repairSucceeds ? undefined : "length");
  expect(await cachedSynthetic()).toEqual(result);
  await generateSynthetic(vi.fn());
  expect(requested).toHaveLength(3);
  const json = JSON.stringify(result);
  clearSyntheticCache();
  cacheSynthetic(await parseSyntheticSet(json));
  expect(await cachedSynthetic()).toEqual(result);
});

it("resumes an incomplete split with only unresolved specs and retains its accepted rows", async () => {
  const { cachedSynthetic, generateSynthetic, syntheticSeed } = await import("../../src/dev/spike/synthetic");
  const grid = specGrid(demoCodebook, 4, syntheticSeed);
  const badIds = ["t001", "t002"];
  let isResume = false;
  const requested = stubQualityResponses(grid, ids => isResume ? [] : badIds.filter(id => ids.includes(id)));
  const first = await generateSynthetic(vi.fn());
  expect(first.splitStatus.train).toMatchObject({ usable: false, valid: 30, repairAttempted: true });
  expect(first.splitStatus.val.usable).toBe(true);
  expect(requested.map(ids => ids.length)).toEqual([32, 2, 32]);
  expect(await cachedSynthetic()).toEqual(first);

  isResume = true;
  const resumed = await generateSynthetic(vi.fn());
  expect(requested.slice(3)).toEqual([badIds]);
  expect(resumed.splitStatus.train).toMatchObject({ usable: true, valid: 32, excludedByReason: { length: 0 } });
  expect(resumed.items.filter(item => !badIds.includes(item.id))).toEqual(first.items.filter(item => !item.excluded));
});

it("keeps the recorded M0 dataset readable after the canonical hash excludes version", async () => {
  const { readFile } = await import("node:fs/promises");
  const { parseSyntheticSet } = await import("../../src/dev/spike/synthetic");
  const archived = await readFile("docs/spike/synthetic-2026-11-19.json", "utf8");
  const restored = await parseSyntheticSet(archived);
  expect(restored.items).toHaveLength(64);
  expect(restored.items.every(item => item.codebookHash === restored.codebookHash)).toBe(true);
});

it("re-asks for blank or incomplete items, duplicates, and held-out leaks using the audited decision", async () => {
  const { generateSynthetic, syntheticSeed } = await import("../../src/dev/spike/synthetic");
  const grid = specGrid(demoCodebook, 4, syntheticSeed);
  const anchor = grid[0];
  const duplicate = grid.find(spec => spec.split === "train" && spec.id !== anchor.id && spec.words[0] === anchor.words[0])!;
  const leak = grid.find(spec => spec.split === "val" && spec.words[0] === anchor.words[0])!;
  const [blank, incomplete] = grid.filter(spec => spec.split === "train" && ![anchor.id, duplicate.id].includes(spec.id));
  const acceptedText = Array.from({ length: anchor.words[0] }, (_, i) => `${anchor.id}word${i}`).join(" ");
  const requested = stubQualityResponses(grid, () => [], (items, ids) => {
    if (ids.length !== 32) return;
    for (const item of items) {
      if (item.specId === blank.id) item.text = "   ";
      if (item.specId === incomplete.id) delete item.rationale;
      if (item.specId === duplicate.id || item.specId === leak.id) item.text = acceptedText;
    }
  });
  const result = await generateSynthetic(vi.fn());
  expect(requested[1]).toEqual([blank.id, incomplete.id, duplicate.id].sort());
  expect(requested[3]).toEqual([leak.id]);
  expect(result.items.find(item => item.id === anchor.id)?.text).toBe(acceptedText);
  expect(result.items.filter(item => !item.excluded)).toHaveLength(64);
  expect(await fixtures.audit.ledger.list()).toMatchObject([
    { feature: "spike/generation", status: "invalid", errorCode: "invalid-output", items: 32 },
    { feature: "spike/generation/retry", status: "ok", items: 3 },
    { feature: "spike/generation", status: "invalid", errorCode: "invalid-output", items: 32 },
    { feature: "spike/generation/retry", status: "ok", items: 1 },
  ]);
});

it.each(["auditor replay", "duplicate id", "too many items", "missing id", "clean"] as const)(
  "audits %s in the spike generator and re-asks only for unresolved ids", async scenario => {
    const { generateSynthetic, syntheticSeed } = await import("../../src/dev/spike/synthetic");
    const grid = specGrid(demoCodebook, 4, syntheticSeed);
    const trainingIds = grid.slice(0, 32).map(spec => spec.id);
    const missing = scenario === "missing id";
    const requested = stubQualityResponses(grid, () => [], (items, ids) => {
      if (ids.length !== 32 || ids[0] !== trainingIds[0]) return;
      if (scenario === "auditor replay") {
        for (let i = 0; i < 17; i++) items.push({ ...items[0], specId: `unrequested-${i}` });
      }
      if (scenario === "duplicate id") items.push({ ...items[0], text: "A second answer for the same spec." });
      if (scenario === "too many items") items.push({ specId: "", text: "" });
      if (missing) items.pop();
    });

    const result = await generateSynthetic(vi.fn());
    expect(requested).toEqual([trainingIds, ...(missing ? [[trainingIds.at(-1)!]] : []), grid.slice(32).map(spec => spec.id)]);
    expect(result.items.filter(item => item.split === "train" && !item.excluded).map(item => item.id)).toEqual(trainingIds);
    for (const spec of grid.slice(0, 32)) {
      const expected = Array.from({ length: spec.words[0] }, (_, i) => `${spec.id}word${i}`).join(" ");
      expect(result.items.find(item => item.id === spec.id)?.text).toBe(expected);
    }
    expect(await fixtures.audit.ledger.list()).toMatchObject([
      { feature: "spike/generation", status: scenario === "clean" ? "ok" : "invalid", items: 32,
        ...(scenario !== "clean" && { errorCode: "invalid-output" }) },
      ...(missing ? [{ feature: "spike/generation/retry", status: "ok", items: 1 }] : []),
      { feature: "spike/generation", status: "ok", items: 32 },
    ]);
  },
);

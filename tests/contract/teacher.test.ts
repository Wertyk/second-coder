// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { cloudTestCall, fakeAudit } from "../fakes/ai";
import { deleteApp, getApps } from "firebase/app";
import { Schema } from "firebase/ai";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { defaults } from "../../src/application/config/defaults";
import { codeIds, type SyntheticExample } from "../../src/domain/codebook/types";
import { demoCodebook } from "../../src/dev/demo/codebook";
import { demoResponsesSchema, rewriteSchema, syntheticSchema } from "../../src/infrastructure/ai/teacherSchemas";

const fixtures = vi.hoisted(() => ({ audit: undefined as unknown as ReturnType<typeof fakeAudit> }));
vi.mock("../../src/dev/spike/audit", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/dev/spike/audit")>(),
  get spikeAudit() { return fixtures.audit; },
}));

beforeEach(() => { fixtures.audit = fakeAudit(); });

beforeAll(() => {
  for (const key of ["API_KEY", "AUTH_DOMAIN", "PROJECT_ID", "MESSAGING_SENDER_ID", "APP_ID"]) {
    vi.stubEnv(`VITE_FIREBASE_${key}`, "fixture");
  }
  vi.stubEnv("VITE_RECAPTCHA_ENTERPRISE_SITE_KEY", "fixture");
  vi.stubEnv("VITE_APPCHECK_DEBUG_TOKEN", "fixture");
  vi.stubGlobal("grecaptcha", { enterprise: { ready: (callback: () => void) => callback(), render: vi.fn() } });
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

afterAll(async () => {
  await Promise.all(getApps().map(app => deleteApp(app)));
  delete self.FIREBASE_APPCHECK_DEBUG_TOKEN;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function mockCloud(reply: (model: string, init?: RequestInit) => Promise<Response> | Response) {
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith(":exchangeDebugToken")) return Response.json({ token: "fixture", ttl: "3600s" });
    const model = url.pathname.match(/\/models\/([^/]+):generateContent$/)?.[1];
    if (url.hostname !== "firebasevertexai.googleapis.com" || !model) throw new Error("Unexpected SDK request.");
    return reply(model, init);
  }));
}

function content(text: string) {
  return Response.json({ candidates: [{ content: { parts: [{ text }], role: "model" }, finishReason: "STOP" }] });
}

const generationItem = { specId: "t001", text: "Fictional response.", rationale: "Test fixture." };
const demoItem = { specId: generationItem.specId, text: generationItem.text };
const rewrite = {
  changeNotes: "Clarify definitions.",
  codes: codeIds(demoCodebook).map(id => ({ id, definition: "A fictional definition.", includeCues: [], excludeCues: [] })),
  rules: [],
  fewShotIds: ["t001"],
  suspectLabels: [{ id: "t001", reason: "Review the label." }],
  targetedExamples: [{ text: "Fictional example.", code: "WORKLOAD", confusableWith: "BOUNDARIES" }],
};

describe.each([
  {
    name: "syntheticSchema",
    schema: syntheticSchema(["t001"]),
    cases: [
      ["wrong type", { items: [{ ...generationItem, rationale: 12 }] }],
      ["over maxItems", { items: [generationItem, generationItem] }],
      ["missing required field", { items: [demoItem] }],
      ["enum violation", { items: [{ ...generationItem, specId: "unrequested" }] }],
      ["unknown property", { items: [{ ...generationItem, extra: true }] }],
      ["valid control", { items: [generationItem] }],
    ] as const,
  },
  {
    name: "demoResponsesSchema",
    schema: demoResponsesSchema(["t001"]),
    cases: [
      ["wrong type", { items: [{ ...demoItem, text: 12 }] }],
      ["over maxItems", { items: [demoItem, demoItem] }],
      ["missing required field", { items: [{ specId: "t001" }] }],
      ["enum violation", { items: [{ ...demoItem, specId: "unrequested" }] }],
      ["unknown property", { items: [{ ...demoItem, extra: true }] }],
      ["valid control", { items: [demoItem] }],
    ] as const,
  },
  {
    name: "rewriteSchema",
    schema: rewriteSchema(codeIds(demoCodebook), ["t001"], ["t001"]),
    cases: [
      ["wrong type", { ...rewrite, targetedExamples: "I work later at home." }],
      ["over maxItems", { ...rewrite, suspectLabels: Array(6).fill(rewrite.suspectLabels[0]) }],
      ["missing required field", { ...rewrite, changeNotes: undefined }],
      ["enum violation", { ...rewrite, fewShotIds: ["unrequested"] }],
      ["unknown property", { ...rewrite, extra: true }],
      ["valid control", rewrite],
    ] as const,
  },
])("$name through Firebase AI Logic", ({ schema, cases }) => {
  for (const [name, payload] of cases) {
    it(`checks ${name} before semantic validation`, async () => {
      const { runTeacher } = await import("../../src/infrastructure/ai/teacher");
      const audit = fakeAudit();
      const validate = vi.fn(() => "ok" as const);
      mockCloud((_, request) => {
        expect(JSON.parse(String(request?.body)).generationConfig.responseSchema).toEqual(JSON.parse(JSON.stringify(schema)));
        return content(JSON.stringify(payload));
      });
      await runTeacher({
        systemInstruction: "Return JSON.", userPrompt: "Write a fictional answer.", response: { kind: "structured", schema },
        temperature: 1, thinkingLevel: "low", validate,
      }, defaults, cloudTestCall, audit);
      const valid = name === "valid control";
      expect(await audit.ledger.list()).toMatchObject([
        { status: valid ? "ok" : "invalid", attempts: 1, ...(valid ? {} : { errorCode: "invalid-output" }) },
      ]);
      expect(validate).toHaveBeenCalledTimes(valid ? 1 : 0);
    });
  }
});

it.each([
  ["targetedExamples as a string", { targetedExamples: "I work later at home." }],
  ["six suspectLabels", { suspectLabels: Array(6).fill(rewrite.suspectLabels[0]) }],
] as const)("audits rewritePrompt with %s as invalid", async (_, patch) => {
  const { rewritePrompt } = await import("../../src/dev/spike/rewrite");
  const train: SyntheticExample[] = [
    { id: "t001", code: "WORKLOAD", text: "The queue grew.", kind: "typical",
      split: "train", origin: "gen", rationale: "", codebookHash: "fixture" },
  ];
  mockCloud(() => content(JSON.stringify({ ...rewrite, ...patch })));
  await expect(rewritePrompt(train, [], () => {}, defaults.teacher_model)).rejects.toThrow(/invalid rewrite/);
  expect(await fixtures.audit.ledger.list()).toMatchObject([
    { feature: "spike/rewrite", status: "invalid", errorCode: "invalid-output", attempts: 1 },
  ]);
});

it.each([
  ["rewrite suspectLabels", rewriteSchema(codeIds(demoCodebook), ["t001"], ["t001"]), "suspectLabels", 5,
    { ...rewrite, suspectLabels: Array(6).fill(rewrite.suspectLabels[0]) }],
  ["demo items", demoResponsesSchema(["t001"]), "items", 1, { items: [demoItem, demoItem] }],
] as const)("keeps the dispatched %s limit for retries, fallback, and validation", async (_, schema, key, limit, payload) => {
  const { runTeacher } = await import("../../src/infrastructure/ai/teacher");
  const audit = fakeAudit();
  const validate = vi.fn(() => "ok" as const);
  const requests: { model: string; limit: number }[] = [];
  mockCloud((model, request) => {
    const sent = JSON.parse(String(request?.body)).generationConfig.responseSchema;
    requests.push({ model, limit: sent.properties[key].maxItems });
    // Change the original after the SDK has serialized and sent the first request.
    schema.properties[key].maxItems = limit + 1;
    if (model !== defaults.teacher_fallback_model) {
      return Response.json({ error: { message: "Fixture capacity error" } }, { status: 503 });
    }
    return content(JSON.stringify(payload));
  });

  await expect(runTeacher({
    systemInstruction: "Return JSON.", userPrompt: "Write a fictional answer.", response: { kind: "structured", schema },
    temperature: 1, thinkingLevel: "low", validate,
  }, { ...defaults, retry_max_attempts: 2, retry_base_delay_ms: 0 }, cloudTestCall, audit))
    .resolves.toMatchObject({ validOutput: false, attempts: 3 });
  expect(requests).toEqual([
    { model: defaults.teacher_model, limit },
    { model: defaults.teacher_model, limit },
    { model: defaults.teacher_fallback_model, limit },
  ]);
  expect(validate).not.toHaveBeenCalled();
  expect(await audit.ledger.list()).toMatchObject([{ status: "invalid", errorCode: "invalid-output", attempts: 3 }]);
});

it.each([undefined, null, "not a schema"])("rejects a teacher request with schema %s before dispatch", async schema => {
  const { runTeacher } = await import("../../src/infrastructure/ai/teacher");
  const audit = fakeAudit();
  const send = vi.fn(() => content("Hello."));
  const onAttempt = vi.fn();
  mockCloud(send);
  const request = { systemInstruction: "Return JSON.", userPrompt: "Fictional question.", temperature: 1, thinkingLevel: "low" };
  const response = { kind: "structured", ...(schema === undefined ? {} : { schema }) };
  await expect(runTeacher({ ...request, response } as unknown as Parameters<typeof runTeacher>[0],
    defaults, cloudTestCall, audit, onAttempt)).rejects.toThrow(/schema/);
  expect(send).not.toHaveBeenCalled();
  expect(onAttempt).not.toHaveBeenCalled();
  expect(await audit.ledger.list()).toMatchObject([{ status: "error", attempts: 0, inferenceSource: null }]);
});

it("aborts each pending teacher request at the deadline, then reaches the fallback", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const { runTeacher } = await import("../../src/infrastructure/ai/teacher");
  const models: string[] = [];
  const startedAt: number[] = [];
  const durations: number[] = [];
  mockCloud((model, request) => {
    models.push(model);
    if (model === defaults.teacher_fallback_model) return content('"Fallback response."');
    const started = startedAt[models.length - 1];
    return new Promise<Response>(() => {
      // Some pending work may ignore cancellation. The teacher deadline must still settle.
      request?.signal?.addEventListener("abort", () => { durations.push(Date.now() - started); }, { once: true });
    });
  });

  const audit = fakeAudit();
  const outcome = runTeacher({
    systemInstruction: "Be concise.", userPrompt: "Hello.", response: { kind: "structured", schema: Schema.string() },
    temperature: 1, thinkingLevel: "low",
  }, defaults, cloudTestCall, audit, () => { startedAt.push(Date.now()); }).catch(error => error);
  await vi.waitFor(() => expect(models).toHaveLength(1));
  await vi.advanceTimersByTimeAsync(startedAt[0] + 120_000 - Date.now() - 1);
  expect(durations).toEqual([]);
  expect(models).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(await outcome).toMatchObject({ model: defaults.teacher_fallback_model, attempts: 2, text: '"Fallback response."' });
  expect(await audit.ledger.list()).toMatchObject([{ status: "ok", attempts: 2, model: defaults.teacher_fallback_model }]);
  expect(models).toEqual([defaults.teacher_model, defaults.teacher_fallback_model]);
  expect(durations).toEqual([120_000]);
});

it("probes the same two specs sequentially without attributing fallback results to a model", async () => {
  const { probeTeachers } = await import("../../src/dev/spike/teacherProbe");
  const models: string[] = [];
  const bodies: string[] = [];
  let done = 0;
  mockCloud(async (model, request) => {
    expect(done).toBe(models.length);
    models.push(model);
    bodies.push(String(request?.body));
    const ids = JSON.parse(bodies.at(-1)!).generationConfig.responseSchema.properties.items.items.properties.specId.enum as string[];
    expect(ids).toHaveLength(2);
    await Promise.resolve();
    if (model === "gemini-4-hydrogen") {
      return Response.json({ error: { message: "Fixture unavailable" } }, { status: 503 });
    }
    return content(JSON.stringify({ items: ids.map((specId, index) => ({
      specId, text: index === 0 ? "The office chair made my back sore." : "My inbox keeps buzzing well past dinner.",
      rationale: "Fictional response.",
    })) }));
  });

  const results: unknown[] = [];
  await probeTeachers(result => { results.push(result); done++; });
  expect(models).toEqual(["gemini-3.8-flash", "gemini-4-hydrogen", "gemini-3.5-flash-lite"]);
  expect(new Set(bodies).size).toBe(1);
  expect(results).toMatchObject([
    { model: models[0], status: "ok", latencyMs: expect.any(Number), attempts: 1 },
    { model: models[1], status: "error", latencyMs: expect.any(Number), attempts: 1, error: { status: 503 } },
    { model: models[2], status: "ok", latencyMs: expect.any(Number), attempts: 1 },
  ]);
});

it("restores the selected teacher and defaults when no choice is stored", async () => {
  const { readTeacherModel, saveTeacherModel } = await import("../../src/dev/spike/teacherModels");
  expect(readTeacherModel()).toBe(defaults.teacher_model);
  expect(saveTeacherModel("gemini-4-hydrogen")).toBe("gemini-4-hydrogen");
  expect(readTeacherModel()).toBe("gemini-4-hydrogen");
});

it("uses the current demo-generator config and audits the cloud call including its fallback attempts", async () => {
  const { demoSpecGrid, lengthWords } = await import("../../src/domain/demo/specGrid");
  const { demoCodebook } = await import("../../src/dev/demo/codebook");
  const { createDemoRequest } = await import("../../src/dev/generateDemo/request");
  const specs = demoSpecGrid(demoCodebook).slice(0, 1);
  const audit = fakeAudit();
  let settings = { ...defaults, demo_generator_model: "fixture-before-fetch", demo_generator_fallback_model: "fixture-fallback", retry_max_attempts: 1 };
  const request = createDemoRequest({ get: () => settings, init: async () => ({ source: "remote", warnings: [] }) }, audit);
  settings = { ...settings, demo_generator_model: "fixture-after-fetch" };
  const models: string[] = [];
  mockCloud((model, request) => {
    models.push(model);
    const body = JSON.parse(String(request?.body));
    const properties = body.generationConfig.responseSchema.properties.items.items.properties;
    expect(Object.keys(properties).sort()).toEqual(["specId", "text"]);
    expect(properties.specId.enum).toEqual([specs[0].specId]);
    if (model === "fixture-after-fetch") return Response.json({ error: { message: "Fixture capacity error" } }, { status: 503 });
    const text = Array.from({ length: lengthWords[specs[0].lengthBucket][0] }, (_, index) => `word${index}`).join(" ");
    return content(JSON.stringify({ items: [{ specId: specs[0].specId, text }] }));
  });
  expect(await request(specs, "initial")).toMatchObject({
    metrics: { model: "fixture-fallback", models: ["fixture-after-fetch", "fixture-fallback"], attempts: 2 },
  });
  expect(models).toEqual(["fixture-after-fetch", "fixture-fallback"]);
  expect(await audit.ledger.list()).toMatchObject([
    { feature: "demo-generator/initial", mode: "only_in_cloud", inferenceSource: "in_cloud",
      dataClass: "SYNTHETIC", attempts: 2, items: 1, model: "fixture-fallback" },
  ]);
});

it("counts a transport failure followed by success as two attempts on one entry", async () => {
  const { runTeacher } = await import("../../src/infrastructure/ai/teacher");
  const audit = fakeAudit();
  let calls = 0;
  mockCloud(() => ++calls === 1
    ? Response.json({ error: { message: "Transient fixture error." } }, { status: 503 })
    : content('"Fictional answer."'));
  await expect(runTeacher({
    systemInstruction: "Answer briefly.", userPrompt: "Write a fictional answer.",
    response: { kind: "structured", schema: Schema.string() }, temperature: 1, thinkingLevel: "low",
  }, { ...defaults, retry_max_attempts: 2, retry_base_delay_ms: 0 }, cloudTestCall, audit)).resolves.toMatchObject({ attempts: 2 });
  expect(await audit.ledger.list()).toMatchObject([{ id: 1, status: "ok", attempts: 2 }]);
});

it.each([
  ["primary config", "", { demo_generator_model: defaults.teacher_model }],
  ["fallback config", "", { demo_generator_fallback_model: defaults.teacher_model }],
  ["primary URL override", `?model=${defaults.teacher_model}`, {}],
  ["fallback URL override", `?fallback=${defaults.teacher_model}`, {}],
] as const)("rejects a teacher collision in the effective %s before inference", async (_, search, overrides) => {
  const { demoSpecGrid } = await import("../../src/domain/demo/specGrid");
  const { demoCodebook } = await import("../../src/dev/demo/codebook");
  const { createDemoRequest } = await import("../../src/dev/generateDemo/request");
  const audit = fakeAudit();
  vi.stubGlobal("location", { search });
  mockCloud(() => content('{"items":[]}'));
  try {
    const request = createDemoRequest({
      get: () => ({ ...defaults, ...overrides }),
      init: async () => ({ source: "remote", warnings: [] }),
    }, audit);
    await expect(request(demoSpecGrid(demoCodebook).slice(0, 1), "initial")).rejects.toThrow(/differ from the teacher model/);
    expect(await audit.ledger.list()).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
    vi.stubGlobal("grecaptcha", { enterprise: { ready: (callback: () => void) => callback(), render: vi.fn() } });
  }
});

it.each([true, false])("audits a partial demo batch and its repair, valid repair = %s", async repairSucceeds => {
  const { demoSpecGrid } = await import("../../src/domain/demo/specGrid");
  const { demoCodebook } = await import("../../src/dev/demo/codebook");
  const { createDemoRequest } = await import("../../src/dev/generateDemo/request");
  const { createDemoRunner } = await import("../../src/dev/generateDemo/runner");
  const specs = demoSpecGrid(demoCodebook).slice(0, 2).map(spec => ({ ...spec, lengthBucket: "short" as const }));
  const audit = fakeAudit();
  const requests: string[] = [];
  const first = { specId: specs[0].specId, text: "I can finally work around my appointments." };
  const fixed = "The daily queue fills faster than we can clear it.";
  mockCloud((_, request) => {
    const body = JSON.parse(String(request?.body));
    requests.push(body.contents[0].parts[0].text);
    const retry = requests.length > 1;
    expect(body.generationConfig.responseSchema.properties.items.items.properties.specId.enum)
      .toEqual(retry ? [specs[1].specId] : specs.map(spec => spec.specId));
    const second = { specId: specs[1].specId, text: retry ? repairSucceeds ? fixed : first.text : "Short." };
    return content(JSON.stringify({ items: retry ? [second] : [first, second] }));
  });
  const request = createDemoRequest({ get: () => defaults, init: async () => ({ source: "default", warnings: [] }) }, audit);
  const runner = createDemoRunner({ specs, request, fingerprint: "fixture", storage: {
    read: () => null, write: () => {}, clear: () => {},
  } });
  const [chunk] = await runner.run();
  expect(chunk.initialExclusions).toEqual([{ specId: specs[1].specId, reason: "length" }]);
  expect(chunk.answers).toEqual(repairSucceeds ? [first, { specId: specs[1].specId, text: fixed }] : [first]);
  expect(chunk.exclusions).toEqual(repairSucceeds ? [] : [{ specId: specs[1].specId, reason: "duplicate" }]);
  expect(requests[0]).not.toBe(requests[1]);
  expect(await audit.ledger.list()).toMatchObject([
    { id: 1, feature: "demo-generator/initial", status: "invalid", errorCode: "invalid-output", attempts: 1 },
    repairSucceeds
      ? { id: 2, feature: "demo-generator/initial/retry", status: "ok", attempts: 1 }
      : { id: 2, feature: "demo-generator/initial/retry", status: "invalid", errorCode: "invalid-output", attempts: 1 },
  ]);
});

it.each(["unknown id", "duplicate id", "too many items", "missing id", "clean"] as const)(
  "audits %s in the demo generator and re-asks only for unresolved ids", async scenario => {
    const { demoSpecGrid } = await import("../../src/domain/demo/specGrid");
    const { demoCodebook } = await import("../../src/dev/demo/codebook");
    const { createDemoRequest } = await import("../../src/dev/generateDemo/request");
    const { createDemoRunner } = await import("../../src/dev/generateDemo/runner");
    const specs = demoSpecGrid(demoCodebook).slice(0, 2).map(spec => ({ ...spec, lengthBucket: "short" as const }));
    const audit = fakeAudit();
    const answers = [
      { specId: specs[0].specId, text: "I can finally work around my appointments." },
      { specId: specs[1].specId, text: "The daily queue fills faster than we can clear it." },
    ];
    const requested: string[][] = [];
    const missing = scenario === "missing id";
    mockCloud((_, request) => {
      const body = JSON.parse(String(request?.body));
      const ids: string[] = body.generationConfig.responseSchema.properties.items.items.properties.specId.enum;
      requested.push(ids);
      const items = answers.filter(answer => ids.includes(answer.specId));
      if (ids.length === 2) {
        if (scenario === "unknown id") items.push({ ...answers[0], specId: "outside-enum" });
        if (scenario === "duplicate id") items.push({ ...answers[0], text: "A second answer for the same spec." });
        if (scenario === "too many items") items.push({ specId: "", text: "" });
        if (missing) items.pop();
      }
      return content(JSON.stringify({ items }));
    });

    const request = createDemoRequest({ get: () => defaults, init: async () => ({ source: "default", warnings: [] }) }, audit);
    const runner = createDemoRunner({ specs, request, fingerprint: "fixture", storage: {
      read: () => null, write: () => {}, clear: () => {},
    } });
    const [chunk] = await runner.run();
    expect(requested).toEqual([specs.map(spec => spec.specId), ...(missing ? [[specs[1].specId]] : [])]);
    expect(chunk.answers).toEqual(answers);
    expect(chunk.exclusions).toEqual([]);
    expect(await audit.ledger.list()).toMatchObject([
      { feature: "demo-generator/initial", status: scenario === "clean" ? "ok" : "invalid", items: 2,
        ...(scenario !== "clean" && { errorCode: "invalid-output" }) },
      ...(missing ? [{ feature: "demo-generator/initial/retry", status: "ok", items: 1 }] : []),
    ]);
  },
);

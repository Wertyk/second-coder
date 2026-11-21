// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { ObjectSchema, StringSchema, type SchemaRequest } from "firebase/ai";
import { deleteApp, getApps } from "firebase/app";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { defaults } from "../../src/application/config/defaults";
import { deleteProject } from "../../src/application/usecases/deleteProject";
import { evaluatePreflight } from "../../src/application/usecases/evaluatePreflight";
import { generateMethods } from "../../src/application/usecases/generateMethods";
import { parseCodeId, type CompiledSpec, type SyntheticExample } from "../../src/domain/codebook/types";
import { parseFewShotId, parseSyntheticId } from "../../src/domain/compile/identifiers";
import { markCodebook, markDemo, markSynthetic } from "../../src/domain/privacy/brands";
import { allowCloud, fakeAudit } from "../fakes/ai";
import { realProject } from "../fakes/coding";
import { fakeData } from "../fakes/local";
import { preflightFixture } from "../fakes/preflight";
import { cloudTripwire } from "../../src/infrastructure/ai/guards/cloudTripwire";
import { inProcessLocks } from "../../src/infrastructure/browser/webLocks";
import { cloudRateLimiter } from "../../src/infrastructure/ai/rateLimiter";
import { LocalDatabase } from "../../src/infrastructure/persistence/dexie/db";
import { dexieLedger } from "../../src/infrastructure/persistence/dexie/ledgerRepository";
import { dexiePreflight } from "../../src/infrastructure/persistence/dexie/preflight";
import { dexieProjectDeletion } from "../../src/infrastructure/persistence/dexie/projectDeletion";
import { dexieRepositories } from "../../src/infrastructure/persistence/dexie/repositories";

const config = { get: () => ({ ...defaults, retry_max_attempts: 1, retry_base_delay_ms: 0 }), init: async () => ({ source: "default" as const, warnings: [] }) };
const prompt = { id: "test-v0", systemPrompt: markCodebook("Code the answers."), codes: ["AA", "OTHER"].map(parseCodeId) };
const rows = [0, 1].map(idx => ({ idx, rowId: "t" + idx, text: markSynthetic("A short fictional answer.") }));
const answer = { evidence: "fictional", code: "AA", confidence: "high" };

beforeAll(() => {
  for (const key of ["API_KEY", "AUTH_DOMAIN", "PROJECT_ID", "MESSAGING_SENDER_ID", "APP_ID"]) {
    vi.stubEnv(`VITE_FIREBASE_${key}`, "fixture");
  }
  vi.stubEnv("VITE_RECAPTCHA_ENTERPRISE_SITE_KEY", "fixture");
  vi.stubEnv("VITE_APPCHECK_DEBUG_TOKEN", "fixture");
});

afterEach(() => { localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
afterAll(async () => {
  await Promise.all(getApps().map(app => deleteApp(app)));
  delete self.FIREBASE_APPCHECK_DEBUG_TOKEN;
  vi.unstubAllEnvs();
});

function mockCloud(reply: (model: string, request: RequestInit | undefined) => Response | Promise<Response>) {
  vi.stubGlobal("grecaptcha", { enterprise: { ready: (callback: () => void) => callback(), render: vi.fn() } });
  vi.spyOn(console, "log").mockImplementation(() => {});
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, request) => {
    const pathname = new URL(String(input)).pathname;
    if (pathname.endsWith(":exchangeDebugToken")) return Response.json({ token: "fixture", ttl: "3600s" });
    const model = pathname.match(/\/models\/([^/]+):generateContent$/)?.[1];
    if (!model) throw new Error("Unexpected SDK request.");
    return reply(model, request);
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

function content(value: unknown) {
  return textContent(JSON.stringify(value));
}

function textContent(text: string) {
  return Response.json({ candidates: [{ content: { parts: [{ text }], role: "model" }, finishReason: "STOP" }] });
}

function methodsForPreflight(data: ReturnType<typeof fakeData>, fixture: Awaited<ReturnType<typeof preflightFixture>>, audit: ReturnType<typeof fakeAudit>) {
  return generateMethods({ cloudAccess: allowCloud,
    ledger: audit.ledger, config, appVersion: "test",
    writer: { async polish() { throw new Error("Unexpected writer call"); } },
    store: {
      async readResults(projectId) {
        return {
          project: await data.projects.get(projectId), book: (await data.codebooks.head(projectId))!,
          rows: [{ id: "row", ordinal: 1, projectId, text: markDemo("A fictional answer."), synthetic: true }],
          latestReport: (await fixture.stores.reports.latest(projectId))!,
          coding: [], labels: [], reviews: [], consentedIds: [],
        };
      },
    },
  });
}

const configured = [defaults.teacher_model, defaults.teacher_fallback_model, defaults.cloud_last_resort_model];
const primaryOnly = { models: [configured[0]], usedFallback: false };
const allModels = { models: configured, usedFallback: true };
const switchModel = "gemini-new-teacher";
it.each([
  { scenario: "success", observed: [primaryOnly, primaryOnly], changes: [] },
  { scenario: "success after fallback", observed: [allModels, primaryOnly], changes: [] },
  { scenario: "generation exhausted and resumed", observed: [allModels, primaryOnly, primaryOnly], changes: [] },
  { scenario: "rewrite exhausted and resumed", observed: [primaryOnly, primaryOnly, allModels, primaryOnly], changes: [] },
  { scenario: "mid-run primary switch", observed: [primaryOnly, { models: [switchModel], usedFallback: false }],
    changes: [[switchModel, ...configured.slice(1)]] },
])("uses only configuration in exact Copy Methods after $scenario", async ({ observed, changes }) => {
  const data = fakeData();
  const fixture = await preflightFixture(["perfect"], { data });
  const report = {
    ...await fixture.run(), teacherConfiguration: { initial: configured, changes }, teacherRequests: observed,
    teacherModels: [...new Set(observed.flatMap(request => request.models))],
    teacherFallbackUsed: observed.some(request => request.usedFallback),
  };
  vi.spyOn(fixture.stores.reports, "latest").mockResolvedValue(new Proxy(report, {
    get(target, field, receiver) {
      if (field === "teacherRequests" || field === "teacherModels" || field === "teacherFallbackUsed" || field === "teacherModel") {
        throw new Error("Copy Methods accessed dispatch evidence.");
      }
      return Reflect.get(target, field, receiver);
    },
  }));
  const { text, lockedDisclosures } = (await methodsForPreflight(data, fixture, fakeAudit()).read("project"))!;
  expect(lockedDisclosures).toContain(`Cloud teacher models were configured as ${configured.join(", then ")}.`);
  expect(text).not.toMatch(/fallback|primary model only|answered/i);
  if (changes.length) expect(text).toContain(`Cloud teacher models configured during the run were ${configured.join(", ")}, and ${switchModel}.`);
});

it("validates T1 and T2 through the teacher adapter, with fallback attempts on one entry", async () => {
  const { preflightTeacher } = await import("../../src/infrastructure/ai/adapters/teacher");
  const audit = fakeAudit();
  const models: string[] = [];
  mockCloud((model, request) => {
    models.push(model);
    const body = JSON.parse(String(request?.body));
    const properties = body.generationConfig.responseSchema.properties;
    if (properties.codes) return content({
      codes: prompt.codes.map(id => ({ id, definition: "Example", includeCues: [], excludeCues: [] })),
      changeNotes: "Tightened rules", rules: [], fewShotIds: [],
    });
    expect(Object.keys(properties.items.items.properties)).toEqual(["specId", "text"]);
    if (model === defaults.teacher_model) return Response.json({ error: { message: "Fixture capacity issue." } }, { status: 503 });
    return content({ items: [{ specId: "s001", text: "A fictional response." }] });
  });
  const teacher = preflightTeacher(config, audit);
  const instruction = markCodebook("Generate from the fictional codebook.");
  const permit = vi.fn(async () => {});
  const rateLimitedTeacher = preflightTeacher(config, { ...audit, acquireCloudPermit: permit });
  expect(await rateLimitedTeacher.generate({ systemInstruction: instruction, userPrompt: instruction, specIds: [parseSyntheticId("s001")], repair: false }))
    .toMatchObject({ model: defaults.teacher_fallback_model, items: [{ specId: "s001", text: "A fictional response." }] });
  expect(await teacher.rewrite({ systemInstruction: instruction, userPrompt: markSynthetic("Train errors"), codes: prompt.codes, fewShots: [], trainingItems: 0 }))
    .toMatchObject({ spec: { changeNotes: "Tightened rules" } });
  expect(models).toEqual([defaults.teacher_model, defaults.teacher_fallback_model, defaults.teacher_model]);
  expect(permit).toHaveBeenCalledTimes(2);
  expect(await audit.ledger.list()).toMatchObject([
    { instance: "teacher", dataClass: "CODEBOOK", attempts: 2, status: "ok", inferenceSource: "in_cloud", items: 1 },
    { instance: "teacher", dataClass: "SYNTHETIC", attempts: 1, status: "ok", inferenceSource: "in_cloud" },
  ]);
});

it.each(["invalid response", "HTTP failure"] as const)("attributes a rewrite with a fallback %s in the saved report and exact Methods", async failure => {
  const { preflightTeacher } = await import("../../src/infrastructure/ai/adapters/teacher");
  const audit = fakeAudit();
  const data = fakeData();
  const fixture = await preflightFixture(["baseline"], { data });
  const primary = defaults.teacher_model;
  const fallback = defaults.teacher_fallback_model;
  const dispatched: string[] = [];
  mockCloud(model => {
    dispatched.push(model);
    if (model === primary) return Response.json({ error: {
      message: "Fixture quota limit.",
      details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "120s" }],
    } }, { status: 429 });
    if (failure === "HTTP failure") return Response.json({ error: { message: "Fixture bad request." } }, { status: 400 });
    return content({ codes: "invalid" });
  });
  const generate = fixture.teacher.generate;
  fixture.teacher.generate = async (...args) => ({
    ...await generate(...args), provenance: { models: [primary], usedFallback: false },
  });
  fixture.teacher.rewrite = preflightTeacher(config, audit).rewrite;

  const report = await fixture.run();
  expect(dispatched).toEqual([primary, fallback]);
  expect(await audit.ledger.list()).toMatchObject([{
    feature: "preflight/rewrite", model: fallback, attempts: 2, status: failure === "invalid response" ? "invalid" : "error",
  }]);
  expect(await fixture.stores.reports.latest("project")).toEqual(report);
  expect(report).toMatchObject({ stopReason: "CLOUD_ERROR", selectedVersion: 0,
    teacherModels: [primary, fallback], teacherFallbackUsed: true, teacherRequests: [
      { models: [primary], usedFallback: false }, { models: [primary], usedFallback: false },
      { models: [primary, fallback], usedFallback: true },
    ],
  });
  const methods = methodsForPreflight(data, fixture, audit);
  const text = (await methods.read("project"))!.text;
  expect(text).toContain(`Cloud teacher models were configured as ${primary}, then ${fallback}, then ${defaults.cloud_last_resort_model}.`);
  expect(text).not.toMatch(/fallback|primary model only|answered/i);
});

it.each(["generate", "rewrite"] as const)("uses configuration after repeated resumes of an exhausted %s", async stage => {
  const { preflightTeacher } = await import("../../src/infrastructure/ai/adapters/teacher");
  const db = new LocalDatabase(crypto.randomUUID());
  try {
    const stores = dexiePreflight(db);
    const data = { ...fakeData(), ...dexieRepositories(db) };
    const fixture = await preflightFixture(stage === "generate" ? ["perfect"] : ["baseline", "perfect"], { data, stores });
    const primary = defaults.teacher_model;
    const chain = [primary, defaults.teacher_fallback_model, defaults.cloud_last_resort_model];
    const dispatched: string[] = [];
    let now = 1_000;
    let reply: CompiledSpec | { items: unknown[] } | undefined;
    mockCloud(model => {
      dispatched.push(model);
      if (reply) return content(reply);
      return Response.json({ error: {
        message: "Fixture quota limit.",
        details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "120s" }],
      } }, { status: 429 });
    });
    const audit = { ...fakeAudit(), clock: { now: () => now } };
    const adapter = preflightTeacher(config, audit);
    const generate = fixture.teacher.generate;
    fixture.teacher.generate = async (...args) => {
      if (stage === "generate") {
        if (now > 1_000) reply = { items: (await generate(...args)).items };
        return adapter.generate(...args);
      }
      return { ...await generate(...args), provenance: { models: [primary], usedFallback: false } };
    };
    const rewrite = fixture.teacher.rewrite;
    fixture.teacher.rewrite = async (...args) => {
      if (now > 1_000) reply = (await rewrite(...args)).spec;
      return adapter.rewrite(...args);
    };

    await expect(fixture.run()).rejects.toMatchObject({ code: "cloud-chain-exhausted" });
    const waiting = await stores.checkpoints!.load("project");
    expect(waiting?.waiting?.stage).toBe(stage);
    if (stage === "rewrite") expect(waiting?.failedTeacherRequests).toEqual([{ models: chain, usedFallback: true }]);
    await expect(fixture.compile.resumeSaved("project").result).rejects.toMatchObject({ code: "cloud-chain-exhausted" });
    expect(dispatched).toEqual(chain);
    expect(await stores.checkpoints!.load("project")).toEqual(waiting);

    now += Math.max(defaults.teacher_circuit_open_ms, 120_000) + 1;
    const resumed = fixture.compile.resumeSaved("project", {
      onProgress(progress) { if (progress.stage === "threshold") resumed.suspend(); },
    });
    await expect(resumed.result).rejects.toMatchObject({ name: "AbortError" });
    const report = await fixture.compile.resumeSaved("project").result;
    const recoveredCalls = stage === "generate" ? [primary, primary] : [primary];
    expect(dispatched).toEqual([...chain, ...recoveredCalls]);
    expect((await audit.ledger.list()).filter(entry => entry.attempts > 0)).toMatchObject([
      { feature: `preflight/${stage}`, attempts: 3, model: chain[2] },
      ...recoveredCalls.map(model => ({ feature: `preflight/${stage}`, attempts: 1, model })),
    ]);
    expect(await stores.reports.latest("project")).toEqual(report);
    if (stage === "rewrite") {
      expect(report).toMatchObject({ teacherModels: chain, teacherFallbackUsed: true, teacherRequests: [
        { models: [primary], usedFallback: false },
        { models: [primary], usedFallback: false },
        { models: chain, usedFallback: true },
        { models: [primary], usedFallback: false },
      ] });
    }
    expect(report.teacherConfiguration).toEqual({ initial: chain, changes: [] });
    const exact = (await methodsForPreflight(data, fixture, audit).read("project"))!.text;
    expect(exact).toContain(`Cloud teacher models were configured as ${chain.join(", then ")}.`);
    expect(exact).not.toMatch(/fallback|primary model only|answered/i);
  } finally {
    await db.delete();
  }
});

it("codes B=5 JSON with evidence on guarded Nano; retries only invalid rows and serializes concurrent callers", async () => {
  const fetch = mockCloud(() => { throw new Error("Expected on-device only."); });
  let running = 0;
  let peak = 0;
  let requests = 0;
  const devicePrompt = vi.fn(async () => {
    peak = Math.max(peak, ++running);
    const call = ++requests;
    await new Promise(resolve => setTimeout(resolve, 3));
    running--;
    if (call === 1) return JSON.stringify({ a1: answer, a2: answer, a3: answer, a4: answer });
    return JSON.stringify({ a1: answer });
  });
  vi.stubGlobal("LanguageModel", {
    availability: async () => "available",
    create: async () => ({ prompt: devicePrompt, destroy() {} }),
  });
  const audit = fakeAudit();
  const { preflightCoders } = await import("../../src/infrastructure/ai/adapters/coders");
  const { localCoder } = preflightCoders(config, audit);
  const batch = Array.from({ length: 5 }, (_, idx) => ({ ...rows[0], idx, rowId: "b" + idx }));
  const [first, second] = await Promise.all([localCoder.code(prompt, batch), localCoder.code(prompt, rows.slice(0, 1))]);
  expect(first).toHaveLength(5);
  expect([...first, ...second].every(row => row.source === "on_device" && row.evidence === "fictional")).toBe(true);
  expect(peak).toBe(1);
  expect(fetch.mock.calls.some(([url]) => String(url).endsWith(":generateContent"))).toBe(false);
  expect(await audit.ledger.list()).toEqual(expect.arrayContaining([
    expect.objectContaining({ feature: "preflight/code", items: 5, dataClass: "SYNTHETIC", status: "invalid", mode: "only_on_device" }),
    expect.objectContaining({ feature: "preflight/code/retry", items: 1, status: "ok", inferenceSource: "on_device" }),
  ]));
  expect(await audit.ledger.list()).toHaveLength(3);
});

it("uses the same instruction and schema in the cloud stand-in and runs the cloud tripwire", async () => {
  const fetch = mockCloud((_, request) => {
    expect(JSON.parse(String(request?.body))).toMatchObject({
      systemInstruction: { parts: [{ text: prompt.systemPrompt }] },
      generationConfig: { responseSchema: { required: ["a1", "a2"] } },
    });
    return content({ a1: answer, a2: answer });
  });
  vi.stubGlobal("LanguageModel", { availability: async () => "unavailable" });
  const audit = fakeAudit();
  const safe = vi.fn(audit.assertCloudSafe);
  const { preflightCoders } = await import("../../src/infrastructure/ai/adapters/coders");
  const { demoCoder } = preflightCoders(config, { ...audit, assertCloudSafe: safe });
  expect(await demoCoder.code(prompt, rows)).toMatchObject(rows.map(({ rowId }) => ({ rowId, source: "in_cloud" })));
  expect(safe).toHaveBeenCalledExactlyOnceWith(expect.arrayContaining([
    prompt.systemPrompt, expect.stringContaining(rows[0].text), "object",
  ]));
  expect(await audit.ledger.list()).toMatchObject([{ instance: "demoCoder", dataClass: "SYNTHETIC", items: 2, status: "ok", mode: "prefer_on_device" }]);
  expect(fetch.mock.calls.some(([url]) => String(url).endsWith(":generateContent"))).toBe(true);
});

it("refills the cloud token bucket and aborts a queued permit", async () => {
  vi.useFakeTimers();
  try {
    const limit = cloudRateLimiter(() => 1, { now: Date.now });
    await limit();
    const aborted = new AbortController();
    const queued = expect(limit(aborted.signal)).rejects.toMatchObject({ name: "AbortError" });
    aborted.abort();
    await queued;
    const next = vi.fn();
    const permit = limit().then(next);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(next).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await permit;
    expect(next).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("splits a Nano context overflow into new guarded retry prompts", async () => {
  mockCloud(() => { throw new Error("Expected on-device only."); });
  let attempts = 0;
  vi.stubGlobal("LanguageModel", {
    availability: async () => "available",
    create: async () => ({
      async prompt() {
        if (++attempts === 1) throw new DOMException("Context too large.", "QuotaExceededError");
        return JSON.stringify({ a1: answer });
      },
      destroy() {},
    }),
  });
  const { preflightCoders } = await import("../../src/infrastructure/ai/adapters/coders");
  const audit = fakeAudit();
  const { localCoder } = preflightCoders(config, audit);
  const result = await localCoder.code(prompt, rows);
  expect(result.map(row => row.code)).toEqual(["AA", "AA"]);
  expect(await audit.ledger.list()).toMatchObject([
    { feature: "preflight/code", items: 2, status: "error" },
    { feature: "preflight/code/retry", items: 1, status: "ok" },
    { feature: "preflight/code/retry", items: 1, status: "ok" },
  ]);
});

it("cancels the caller without overlapping a Chrome SDK call that ignores cancellation", async () => {
  mockCloud(() => { throw new Error("Expected on-device only."); });
  let release!: (response: string) => void;
  const devicePrompt = vi.fn()
    .mockImplementationOnce(() => new Promise<string>(resolve => { release = resolve; }))
    .mockResolvedValue(JSON.stringify({ a1: answer }));
  vi.stubGlobal("LanguageModel", {
    availability: async () => "available",
    create: async () => ({ prompt: devicePrompt, destroy() {} }),
  });
  const { preflightCoders } = await import("../../src/infrastructure/ai/adapters/coders");
  const audit = fakeAudit();
  const { localCoder } = preflightCoders(config, audit);
  const controller = new AbortController();
  const first = expect(localCoder.code(prompt, rows.slice(0, 1), { signal: controller.signal }))
    .rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => expect(devicePrompt).toHaveBeenCalledOnce());
  controller.abort();
  await first;
  const second = localCoder.code(prompt, rows.slice(1));
  try {
    await vi.waitFor(async () => expect(await audit.ledger.list()).toHaveLength(2));
    expect(devicePrompt).toHaveBeenCalledOnce();
  } finally {
    release(JSON.stringify({ a1: answer }));
  }
  await expect(second).resolves.toMatchObject([{ source: "on_device" }]);
  expect(devicePrompt).toHaveBeenCalledTimes(2);
});

it.each([false, true])("marks T1 schema violations invalid and keeps usable items (repair=%s)", async repair => {
  const { preflightTeacher } = await import("../../src/infrastructure/ai/adapters/teacher");
  const audit = fakeAudit();
  const teacher = preflightTeacher(config, audit);
  const specIds = ["s001", "s002"].map(parseSyntheticId);
  const instruction = markCodebook("Generate fictional stress answers.");
  const first = { specId: "s001", text: "A fictional answer." };
  const second = { specId: "s002", text: "Another fictional answer." };
  const replies = [
    [first, { ...second, specId: "s999" }],
    [first, second, { ...first, text: "An extra answer." }],
    [first, { ...second, text: 42 }],
    [first],
    [first, second],
  ];
  mockCloud((_, request) => {
    const { items } = JSON.parse(String(request?.body)).generationConfig.responseSchema.properties;
    expect(items).toMatchObject({ maxItems: 2, items: { properties: { specId: { enum: specIds }, text: { type: "string" } } } });
    return content({ items: replies.shift() });
  });

  const generate = () => teacher.generate({ systemInstruction: instruction, userPrompt: instruction, specIds, repair });
  expect((await generate()).items).toEqual([first]);
  expect((await generate()).items).toEqual([first, second]);
  expect((await generate()).items).toEqual([first]);
  expect((await generate()).items).toEqual([first]);
  expect((await generate()).items).toEqual([first, second]);

  const entries = await audit.ledger.list();
  expect(entries).toHaveLength(5);
  expect(entries.map(({ status, errorCode, feature }) => ({ status, errorCode, feature }))).toEqual([
    ...Array.from({ length: 4 }, () => ({ status: "invalid", errorCode: "invalid-output",
      feature: repair ? "preflight/generate/retry" : "preflight/generate" })),
    { status: "ok", errorCode: undefined, feature: repair ? "preflight/generate/retry" : "preflight/generate" },
  ]);
});

it("rejects schema and semantic violations in targeted T2 rewrites", async () => {
  const { preflightTeacher } = await import("../../src/infrastructure/ai/adapters/teacher");
  const audit = fakeAudit();
  const teacher = preflightTeacher(config, audit);
  const codes = prompt.codes.map(id => ({ id, definition: "An example definition.", includeCues: [], excludeCues: [] }));
  const valid = { codes, changeNotes: "Clarified the rules.", rules: [], fewShotIds: ["t001"] };
  const replies = [
    { ...valid, fewShotIds: ["v001"] },
    { ...valid, rules: Array<string>(9).fill("Use AA.") },
    { ...valid, changeNotes: false },
    { ...valid, codes: [codes[0], codes[0]] },
    valid,
  ];
  mockCloud((_, request) => {
    const properties = JSON.parse(String(request?.body)).generationConfig.responseSchema.properties;
    expect(properties.rules.maxItems).toBe(8);
    expect(properties.fewShotIds.items.enum).toEqual(["t001"]);
    return content(replies.shift());
  });
  const rewrite = () => teacher.rewrite({
    systemInstruction: markCodebook("Tighten the weak codes."), userPrompt: markSynthetic("Training errors."),
    codes: prompt.codes, fewShots: [{ id: parseFewShotId("t001"), code: parseCodeId("AA") }], trainingItems: 1,
  });
  for (let i = 0; i < 4; i++) await expect(rewrite()).rejects.toThrow(/invalid rewrite/);
  await expect(rewrite()).resolves.toMatchObject({ spec: valid });
  expect(await audit.ledger.list()).toMatchObject([
    ...Array.from({ length: 4 }, () => ({ feature: "preflight/rewrite", status: "invalid", errorCode: "invalid-output" })),
    { feature: "preflight/rewrite", status: "ok" },
  ]);
});

it.each(["localCoder", "demoCoder"] as const)("%s records schema violations and retries only unresolved answers", async instance => {
  const { preflightCoders } = await import("../../src/infrastructure/ai/adapters/coders");
  const audit = fakeAudit();
  const coder = preflightCoders(config, audit)[instance];
  const inputs = [rows[0], { ...rows[1], text: markSynthetic("A distinct second answer.") }];
  const valid = JSON.stringify({ a1: answer, a2: answer });
  const other = JSON.stringify({ ...answer, code: "OTHER" });
  const replies = [
    JSON.stringify({ a1: answer, a2: answer, a3: answer }),
    `${valid.slice(0, -1)},"a1":${other}}`,
    JSON.stringify({ a1: answer, a2: { ...answer, evidence: 42 } }),
    `{"a1":${other}}`,
    valid,
  ];
  const wireRequests: string[] = [];
  const requiredKeys: string[][] = [];
  const capture = (request: unknown, schema: { required: string[] }) => {
    wireRequests.push(JSON.stringify(request));
    requiredKeys.push(schema.required);
    const reply = replies.shift();
    if (reply === undefined) throw new Error("Unexpected coding retry.");
    return reply;
  };
  const onDevice = instance === "localCoder";
  mockCloud((_, request) => {
    expect(onDevice).toBe(false);
    const { contents, generationConfig } = JSON.parse(String(request?.body));
    return textContent(capture(contents, generationConfig.responseSchema));
  });
  vi.stubGlobal("LanguageModel", {
    availability: async () => onDevice ? "available" : "unavailable",
    create: async () => ({
      async prompt(input: unknown, { responseConstraint }: { responseConstraint: object }) {
        return capture(input, JSON.parse(JSON.stringify(responseConstraint)));
      },
      destroy() {},
    }),
  });
  const code = () => coder.code(prompt, inputs);
  expect((await code()).map(row => row.code)).toEqual(["AA", "AA"]);
  expect((await code()).map(row => row.code)).toEqual(["AA", "AA"]);
  expect((await code()).map(({ rowId, code }) => [rowId, code])).toEqual([["t0", "AA"], ["t1", "OTHER"]]);
  expect((await code()).map(row => row.code)).toEqual(["AA", "AA"]);
  expect(requiredKeys).toEqual([["a1", "a2"], ["a1", "a2"], ["a1", "a2"], ["a1"], ["a1", "a2"]]);
  expect(wireRequests[3]).toContain(inputs[1].text);
  expect(wireRequests[3]).not.toContain(inputs[0].text);
  expect(await audit.ledger.list()).toMatchObject([
    { instance, feature: "preflight/code", items: 2, status: "invalid", errorCode: "invalid-output" },
    { instance, feature: "preflight/code", items: 2, status: "invalid", errorCode: "invalid-output" },
    { instance, feature: "preflight/code", items: 2, status: "invalid", errorCode: "invalid-output" },
    { instance, feature: "preflight/code/retry", items: 1, status: "ok" },
    { instance, feature: "preflight/code", items: 2, status: "ok" },
  ]);
});

it.each([false, true])("keeps the T1 schema snapshot after the SDK dispatches (repair=%s)", async repair => {
  const schemas = await import("../../src/infrastructure/ai/teacherSchemas");
  const build = schemas.demoResponsesSchema;
  let callerSchema: ReturnType<typeof build> | undefined;
  vi.spyOn(schemas, "demoResponsesSchema").mockImplementation(ids => {
    callerSchema = build(ids);
    callerSchema.properties.items.maxItems = 1;
    return callerSchema;
  });

  const { preflightTeacher } = await import("../../src/infrastructure/ai/adapters/teacher");
  const audit = fakeAudit();
  const teacher = preflightTeacher(config, audit);
  const specIds = ["s001", "s002"].map(parseSyntheticId);
  const items = specIds.map(specId => ({ specId, text: "A fictional stress answer." }));
  const sent: { model: string; limit: number }[] = [];
  mockCloud((model, request) => {
    const { properties } = JSON.parse(String(request?.body)).generationConfig.responseSchema;
    sent.push({ model, limit: properties.items.maxItems });
    callerSchema!.properties.items.maxItems = 2;
    return model === defaults.teacher_model
      ? Response.json({ error: { message: "Fixture capacity error." } }, { status: 503 })
      : content({ items });
  });

  const instruction = markCodebook("Generate fictional stress answers.");
  await expect(teacher.generate({ systemInstruction: instruction, userPrompt: instruction, specIds, repair }))
    .resolves.toMatchObject({ model: defaults.teacher_fallback_model, items });
  expect(sent).toEqual([
    { model: defaults.teacher_model, limit: 1 },
    { model: defaults.teacher_fallback_model, limit: 1 },
  ]);
  expect(await audit.ledger.list()).toMatchObject([{
    feature: repair ? "preflight/generate/retry" : "preflight/generate",
    status: "invalid", errorCode: "invalid-output", attempts: 2,
  }]);
});

it("rejects a targeted rewrite that only fits a post-dispatch schema mutation", async () => {
  const schemas = await import("../../src/infrastructure/ai/teacherSchemas");
  const build = schemas.rewriteSchema;
  let callerSchema: ReturnType<typeof build> | undefined;
  vi.spyOn(schemas, "rewriteSchema").mockImplementation((...args) => {
    callerSchema = build(...args);
    callerSchema.properties.rules.maxItems = 1;
    return callerSchema;
  });

  const { preflightTeacher } = await import("../../src/infrastructure/ai/adapters/teacher");
  const audit = fakeAudit();
  const teacher = preflightTeacher(config, audit);
  mockCloud((_, request) => {
    const { properties } = JSON.parse(String(request?.body)).generationConfig.responseSchema;
    expect(properties.rules.maxItems).toBe(1);
    callerSchema!.properties.rules.maxItems = 2;
    return content({
      changeNotes: "Clarified the rules.",
      codes: prompt.codes.map(id => ({ id, definition: "An example definition.", includeCues: [], excludeCues: [] })),
      rules: ["Use AA for a named factor.", "Use OTHER for no factor."],
      fewShotIds: [],
    });
  });

  await expect(teacher.rewrite({
    systemInstruction: markCodebook("Tighten the weak codes."), userPrompt: markSynthetic("Training errors."),
    codes: prompt.codes, fewShots: [], trainingItems: 1,
  })).rejects.toThrow(/invalid rewrite/);
  expect(await audit.ledger.list()).toMatchObject([
    { feature: "preflight/rewrite", status: "invalid", errorCode: "invalid-output", attempts: 1 },
  ]);
});

it.each(["localCoder", "demoCoder"] as const)("%s keeps its dispatched code enum after the caller mutates it", async instance => {
  const mapper = await import("../../src/infrastructure/ai/schemaMapper");
  const build = mapper.mapOutputSchema;
  const callerCodes = ["AA"];
  vi.spyOn(mapper, "mapOutputSchema").mockImplementation(spec => {
    const schema = build(spec);
    const row = schema instanceof ObjectSchema && schema.properties.a1;
    const code = row instanceof ObjectSchema && row.properties.code;
    if (!(code instanceof StringSchema)) throw new Error("Expected a batch code enum.");
    code.enum = callerCodes;
    return schema;
  });

  const { preflightCoders } = await import("../../src/infrastructure/ai/adapters/coders");
  const audit = fakeAudit();
  const coder = preflightCoders(config, audit)[instance];
  const onDevice = instance === "localCoder";
  const reply = (sent: SchemaRequest) => {
    const sentCodes = sent.properties?.a1.properties?.code.enum;
    expect(sentCodes).toEqual(["AA"]);
    if (onDevice) expect(Object.isFrozen(sentCodes)).toBe(true);
    callerCodes.push("OTHER");
    return { a1: { ...answer, code: "OTHER" } };
  };
  mockCloud((_, request) => {
    expect(onDevice).toBe(false);
    return content(reply(JSON.parse(String(request?.body)).generationConfig.responseSchema));
  });
  vi.stubGlobal("LanguageModel", {
    availability: async () => onDevice ? "available" : "unavailable",
    create: async () => ({
      async prompt(_input: unknown, { responseConstraint }: { responseConstraint: SchemaRequest }) {
        return JSON.stringify(reply(responseConstraint));
      },
      destroy() {},
    }),
  });

  await expect(coder.code(prompt, rows.slice(0, 1))).resolves.toMatchObject([{ rowId: "t0", code: "OTHER" }]);
  expect(await audit.ledger.list()).toMatchObject([
    { instance, feature: "preflight/code", status: "invalid", errorCode: "invalid-output", attempts: 1 },
  ]);
});

it.each(["unavailable", "timeout"] as const)("blocks a queued Nano request on %s without counting a dispatch", async condition => {
  mockCloud(() => { throw new Error("Expected on-device only."); });
  const { serializeDeviceInference } = await import("../../src/infrastructure/ai/device/serialInference");
  const { preflightCoders } = await import("../../src/infrastructure/ai/adapters/coders");
  let available = true;
  const availability = vi.fn(async () => available ? "available" : "unavailable");
  const devicePrompt = vi.fn(async () => JSON.stringify({ a1: answer }));
  const create = vi.fn(async () => ({ prompt: devicePrompt, destroy() {} }));
  vi.stubGlobal("LanguageModel", { availability, create });
  let release!: () => void;
  let start!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { start = resolve; });
  const lock = serializeDeviceInference(async () => { start(); await held; });
  await started;
  const audit = fakeAudit();
  const timeout = condition === "timeout" ? 25 : 2_000;
  const local = preflightCoders({ ...config, get: () => ({ ...config.get(), teacher_timeout_ms: timeout, retry_max_attempts: 3 }) }, audit).localCoder;
  const onAttempt = vi.fn();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const call = local.code(prompt, rows.slice(0, 1), { onAttempt }).catch(error => error);
  try {
    await vi.waitFor(async () => expect(await audit.ledger.list()).toMatchObject([{ status: "pending" }]), { interval: 1 });
    await vi.advanceTimersByTimeAsync(0);
    if (condition === "unavailable") available = false;
    if (condition === "timeout") {
      await vi.advanceTimersByTimeAsync(timeout);
      await call;
    }
  } finally {
    release();
    await lock;
    vi.useRealTimers();
  }
  await call;
  expect(create).not.toHaveBeenCalled();
  expect(devicePrompt).not.toHaveBeenCalled();
  expect(onAttempt).not.toHaveBeenCalled();
  expect(await audit.ledger.list()).toMatchObject([{
    status: condition === "timeout" ? "error" : "blocked",
    errorCode: condition === "timeout" ? "timeout" : "device-not-ready",
    attempts: 0,
  }]);
});

it("retries timed-out Nano transport under the lock and on one ledger entry", async () => {
  mockCloud(() => { throw new Error("Expected on-device only."); });
  const { preflightCoders } = await import("../../src/infrastructure/ai/adapters/coders");
  const reply = JSON.stringify({ a1: answer });
  let active = 0;
  let peak = 0;
  const release: (() => void)[] = [];
  const devicePrompt = vi.fn(async () => {
    peak = Math.max(peak, ++active);
    if (devicePrompt.mock.calls.length < 3) await new Promise<void>(resolve => { release.push(resolve); });
    active--;
    return reply;
  });
  const availability = vi.fn(async () => "available");
  vi.stubGlobal("LanguageModel", { availability, create: async () => ({ prompt: devicePrompt, destroy() {} }) });
  const audit = fakeAudit();
  const local = preflightCoders({
    ...config, get: () => ({ ...config.get(), teacher_timeout_ms: 40, retry_max_attempts: 3 }),
  }, audit).localCoder;
  const onAttempt = vi.fn();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const call = local.code(prompt, rows.slice(0, 1), { onAttempt });
    const result = expect(call).resolves.toMatchObject([{ code: "AA" }]);
    for (const i of [0, 1]) {
      await vi.waitFor(() => expect(devicePrompt).toHaveBeenCalledTimes(i + 1), { interval: 1 });
      await vi.advanceTimersByTimeAsync(41);
      expect(devicePrompt).toHaveBeenCalledTimes(i + 1);
      release[i]();
    }
    await result;
  } finally {
    for (const unblock of release) unblock();
    vi.useRealTimers();
  }
  expect(devicePrompt).toHaveBeenCalledTimes(3);
  expect(availability.mock.calls.length).toBeGreaterThanOrEqual(3);
  expect(peak).toBe(1);
  expect(onAttempt).toHaveBeenCalledTimes(3);
  expect(await audit.ledger.list()).toMatchObject([{ status: "ok", attempts: 3, feature: "preflight/code" }]);
});

it("records a budget repair as a new rewrite prompt with its own retry entry", async () => {
  const { preflightTeacher } = await import("../../src/infrastructure/ai/adapters/teacher");
  const audit = fakeAudit();
  const teacher = preflightTeacher(config, audit);
  const sent: string[] = [];
  mockCloud((_, request) => {
    const { contents } = JSON.parse(String(request?.body));
    sent.push(contents[0].parts[0].text);
    return content({
      changeNotes: "Shortened the definitions.",
      codes: prompt.codes.map(id => ({ id, definition: "An example definition.", includeCues: [], excludeCues: [] })),
      rules: [], fewShotIds: [],
    });
  });
  const initial = {
    systemInstruction: markCodebook("Tighten the weak codes."), userPrompt: markSynthetic("Training errors."),
    codes: prompt.codes, fewShots: [], trainingItems: 1,
  };
  await teacher.rewrite(initial);
  await teacher.rewrite({ ...initial, budgetOverage: 25, userPrompt: markSynthetic("Training errors. Over by 25 estimated tokens.") });
  expect(sent).toEqual(["Training errors.", "Training errors. Over by 25 estimated tokens."]);
  expect(await audit.ledger.list()).toMatchObject([
    { feature: "preflight/rewrite", status: "ok", attempts: 1 },
    { feature: "preflight/rewrite/retry", status: "ok", attempts: 1 },
  ]);
});

it("gives a Nano retry its own recovery window when a 10 ms attempt settles at 30 ms", async () => {
  mockCloud(() => { throw new Error("Expected on-device only."); });
  const { preflightCoders } = await import("../../src/infrastructure/ai/adapters/coders");
  const reply = JSON.stringify({ a1: answer });
  const devicePrompt = vi.fn()
    .mockImplementationOnce(() => new Promise<string>(resolve => setTimeout(() => resolve(reply), 30)))
    .mockResolvedValue(reply);
  vi.stubGlobal("LanguageModel", {
    availability: async () => "available",
    create: async () => ({ prompt: devicePrompt, destroy() {} }),
  });
  const audit = fakeAudit();
  const local = preflightCoders({
    ...config, get: () => ({ ...config.get(), teacher_timeout_ms: 10, retry_max_attempts: 3 }),
  }, audit).localCoder;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const call = local.code(prompt, rows.slice(0, 1));
    const result = expect(call).resolves.toMatchObject([{ code: "AA" }]);
    await vi.waitFor(() => expect(devicePrompt).toHaveBeenCalledOnce(), { interval: 1 });
    await vi.advanceTimersByTimeAsync(28);
    expect(devicePrompt).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(2);
    await result;
    expect(devicePrompt).toHaveBeenCalledTimes(2);
    expect(await audit.ledger.list()).toMatchObject([{ status: "ok", attempts: 2, lateSource: "on_device" }]);
  } finally {
    await vi.advanceTimersByTimeAsync(30);
    vi.useRealTimers();
  }
});

it("audits a late malformed Nano batch after the caller received its final timeout", async () => {
  mockCloud(() => { throw new Error("Expected on-device only."); });
  const { preflightCoders } = await import("../../src/infrastructure/ai/adapters/coders");
  let respond!: (text: string) => void;
  const devicePrompt = vi.fn(() => new Promise<string>(resolve => { respond = resolve; }));
  vi.stubGlobal("LanguageModel", {
    availability: async () => "available",
    create: async () => ({ prompt: devicePrompt, destroy() {} }),
  });
  const db = new LocalDatabase(crypto.randomUUID());
  await db.open();
  const ledger = dexieLedger(db);
  const audit = { ...fakeAudit(), ledger };
  const local = preflightCoders({ ...config, get: () => ({ ...config.get(), teacher_timeout_ms: 10 }) }, audit).localCoder;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const result = local.code(prompt, rows.slice(0, 1)).catch(error => error);
    await vi.waitFor(() => expect(devicePrompt).toHaveBeenCalledOnce(), { interval: 1 });
    await vi.advanceTimersByTimeAsync(10);
    expect(await result).toMatchObject({ name: "TimeoutError" });
    const [entry] = await ledger.list();
    expect(entry).toMatchObject({ status: "error", errorCode: "timeout", attempts: 1, awaitingSource: true });

    respond(JSON.stringify({ a1: { ...answer, confidence: 42 } }));
    await vi.waitFor(async () => expect(await ledger.list()).toMatchObject([{
      id: entry.id, status: "invalid", errorCode: "invalid-output", invalidResponses: 1,
      lateSource: "on_device", awaitingSource: false, attempts: 1,
    }]), { interval: 1 });
    expect(devicePrompt).toHaveBeenCalledOnce();
  } finally {
    respond?.("");
    vi.useRealTimers();
    await db.delete();
  }
});

it.each(["schema", "semantic", "blocked response"] as const)("audits a late %s failure after a valid teacher retry has already returned", async invalid => {
  const { preflightTeacher } = await import("../../src/infrastructure/ai/adapters/teacher");
  const specIds = ["s001", "s002"].map(parseSyntheticId);
  const valid = { items: specIds.map(specId => ({ specId, text: `Valid retry answer ${specId}.` })) };
  const lateResponse = {
    schema: () => content({ items: [{ specId: "s001", text: 42 }] }),
    semantic: () => content({ items: [
      { specId: "s001", text: "Late answer." }, { specId: "s001", text: "Duplicate answer." },
    ] }),
    "blocked response": () => Response.json({ promptFeedback: { blockReason: "SAFETY" } }),
  }[invalid];
  let respond!: (response: Response) => void;
  const requests = vi.fn()
    .mockImplementationOnce(() => new Promise<Response>(resolve => { respond = resolve; }))
    .mockImplementation(() => content(valid));
  mockCloud(requests);

  const db = new LocalDatabase(crypto.randomUUID());
  await db.open();
  const ledger = dexieLedger(db);
  const audit = { ...fakeAudit(), ledger };
  const teacher = preflightTeacher({
    ...config, get: () => ({ ...config.get(), teacher_timeout_ms: 10, retry_max_attempts: 2 }),
  }, audit);
  const instruction = markCodebook("Generate fictional stress answers.");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const call = teacher.generate({ systemInstruction: instruction, userPrompt: instruction, specIds, repair: false });
    await vi.waitFor(() => expect(requests).toHaveBeenCalledOnce(), { interval: 1 });
    await vi.advanceTimersByTimeAsync(12);
    expect(await call).toMatchObject(valid);
    const [entry] = await ledger.list();
    expect(entry).toMatchObject({ status: "ok", attempts: 2, awaitingSource: true });
    respond(lateResponse());
    await vi.waitFor(async () => expect(await ledger.list()).toMatchObject([{
      id: entry.id, status: "invalid", errorCode: "invalid-output", invalidResponses: 1,
      awaitingSource: false, lateSource: "in_cloud", attempts: 2,
    }]), { interval: 1 });
    expect(await call).toMatchObject(valid);
  } finally {
    respond?.(lateResponse());
    vi.useRealTimers();
    await db.delete();
  }
});

it("aborts a demo adapter dispatch when its attempt observer throws", async () => {
  const generateContent = vi.fn(() => content({ a1: answer }));
  mockCloud(generateContent);
  const availability = vi.fn(async () => "available");
  const devicePrompt = vi.fn(async () => JSON.stringify({ a1: answer }));
  vi.stubGlobal("LanguageModel", { availability, create: async () => ({ prompt: devicePrompt, destroy() {} }) });
  const { preflightCoders } = await import("../../src/infrastructure/ai/adapters/coders");
  const db = new LocalDatabase(crypto.randomUUID());
  const ledger = dexieLedger(db);
  try {
    const { demoCoder } = preflightCoders(config, { ...fakeAudit(), ledger });
    const onAttempt = vi.fn(() => { throw new Error("Observer failed."); });
    await expect(demoCoder.code(prompt, rows.slice(0, 1), { onAttempt })).rejects.toThrow(/observer failed/i);
    expect(onAttempt).toHaveBeenCalledOnce();
    expect(availability).not.toHaveBeenCalled();
    expect(devicePrompt).not.toHaveBeenCalled();
    expect(generateContent).not.toHaveBeenCalled();
    const entries = await ledger.list();
    expect(entries).toMatchObject([{ status: "error", errorCode: "observer-failed", attempts: 0 }]);
    expect(entries[0]).not.toHaveProperty("awaitingSource");
  } finally {
    await db.delete();
  }
});

it("falls back at the first primary timeout, skips an open circuit, and recovers through one half-open probe", async () => {
  const { preflightTeacher } = await import("../../src/infrastructure/ai/adapters/teacher");
  const settings = { ...config.get(), teacher_timeout_ms: 100, teacher_circuit_open_ms: 60_000, retry_max_attempts: 4 };
  const audit = { ...fakeAudit(), clock: { now: () => Date.now() } };
  const teacher = preflightTeacher({ ...config, get: () => settings }, audit);
  const specId = parseSyntheticId("s001");
  const valid = { items: [{ specId, text: "A fictional stress answer." }] };
  let release!: (response: Response) => void;
  let primaryCalls = 0;
  const calls: string[] = [];
  mockCloud(model => {
    calls.push(model);
    if (model === settings.teacher_model && ++primaryCalls === 1) {
      return new Promise<Response>(resolve => { release = resolve; });
    }
    return content(valid);
  });
  vi.useFakeTimers();
  try {
    const instruction = markCodebook("Generate fictional answers.");
    const generate = () => teacher.generate({ systemInstruction: instruction, userPrompt: instruction, specIds: [specId], repair: false });
    const first = generate();
    await vi.advanceTimersByTimeAsync(99);
    expect(calls).toEqual([settings.teacher_model]);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toEqual([settings.teacher_model, settings.teacher_fallback_model]);
    await expect(first).resolves.toMatchObject({ model: settings.teacher_fallback_model });
    expect(teacher.circuit?.openUntil()).toBe(Date.now() + 60_000);
    expect(await generate()).toMatchObject({ model: settings.teacher_fallback_model });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await generate()).toMatchObject({ model: settings.teacher_model });
    expect(teacher.circuit?.openUntil()).toBe(0);
    expect(await generate()).toMatchObject({ model: settings.teacher_model });
    expect(await audit.ledger.list()).toMatchObject([
      { model: settings.teacher_fallback_model, attempts: 2 },
      { model: settings.teacher_fallback_model, attempts: 1 },
      { model: settings.teacher_model, attempts: 1 },
      { model: settings.teacher_model, attempts: 1 },
    ]);
  } finally {
    release?.(content(valid));
    vi.useRealTimers();
  }
});

it.each([429, 502])("backs off after HTTP %i and opens the circuit only after primary retries are exhausted", async status => {
  const { preflightTeacher } = await import("../../src/infrastructure/ai/adapters/teacher");
  const settings = { ...config.get(), teacher_circuit_open_ms: 60_000, retry_max_attempts: 3, retry_base_delay_ms: 20 };
  const teacher = preflightTeacher({ ...config, get: () => settings }, { ...fakeAudit(), clock: { now: () => Date.now() } });
  const specId = parseSyntheticId("s001");
  const calls: string[] = [];
  mockCloud(model => {
    calls.push(model);
    return model === settings.teacher_model ? Response.json({ error: { message: "Fixture server issue." } }, { status })
      : content({ items: [{ specId, text: "A fictional response." }] });
  });
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  vi.useFakeTimers();
  try {
    const instruction = markCodebook("Generate fictional answers.");
    const generate = () => teacher.generate({ systemInstruction: instruction, userPrompt: instruction, specIds: [specId], repair: false });
    const call = generate().catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(9);
    expect(calls).toEqual([settings.teacher_model]);
    expect(teacher.circuit?.openUntil()).toBe(0);
    await vi.advanceTimersByTimeAsync(20);
    expect(calls).toEqual([settings.teacher_model, settings.teacher_model]);
    expect(teacher.circuit?.openUntil()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(await call).toMatchObject({ model: settings.teacher_fallback_model });
    expect(calls).toEqual([settings.teacher_model, settings.teacher_model, settings.teacher_model, settings.teacher_fallback_model]);
    expect(teacher.circuit?.openUntil()).toBe(Date.now() + 60_000);
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(generate()).resolves.toMatchObject({ model: settings.teacher_fallback_model });
    expect(calls.slice(-2)).toEqual([settings.teacher_model, settings.teacher_fallback_model]);
  } finally {
    vi.useRealTimers();
  }
});

it.each([true, false])("erases pre-flight train, validation and retry ledger entries for the project (on device=%s)", async onDevice => {
  const db = new LocalDatabase(crypto.randomUUID());
  const ledger = dexieLedger(db);
  let calls = 0;
  const reply = () => ++calls % 2 ? {} : { a1: answer };
  mockCloud(() => content(reply()));
  vi.stubGlobal("LanguageModel", {
    availability: async () => onDevice ? "available" : "unavailable",
    create: async () => ({ prompt: async () => JSON.stringify(reply()), destroy() {} }),
  });
  try {
    const settings = await realProject(db, ["A private survey answer."], "ledger-project");
    const { preflightCoders } = await import("../../src/infrastructure/ai/adapters/coders");
    const clock = { now: Date.now };
    const { localCoder, demoCoder } = preflightCoders(config, { ...fakeAudit(), clock, ledger });
    const example = {
      codebookHash: settings.codebookHash, text: "A fictional stress answer.", code: "AA",
      kind: "typical", origin: "gen", rationale: "",
    } as const;
    const train: SyntheticExample = { ...example, id: "t001", split: "train" };
    const val: SyntheticExample = { ...example, id: "v001", split: "val" };
    await evaluatePreflight(settings, [], { train: [train], val: [val] }, onDevice ? localCoder : demoCoder, {
      codeIds: settings.spec.codes.map(({ id }) => parseCodeId(id)), onDevice, config: config.get(), clock, seed: 42,
      control: { projectId: settings.projectId }, update() {},
    });
    const recorded = await ledger.list();
    const erase = deleteProject({ store: dexieProjectDeletion(db), lock: inProcessLocks(), clock,
      auth: { currentUid: () => null }, kick() {} });
    await erase(settings.projectId, { clearLedger: true, deleteCloudCopies: false });
    expect(await ledger.list()).toEqual([]);
    expect(recorded.map(({ feature, projectId }) => ({ feature, projectId }))).toEqual(
      ["preflight/code/retry", "preflight/code", "preflight/code/retry", "preflight/code"]
        .map(feature => ({ feature, projectId: settings.projectId })),
    );
  } finally {
    await db.delete();
  }
});

it("blocks REAL text in the teacher's response-schema description before dispatch", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const secret = "A private respondent explained their entire situation after the unplanned call from their supervisor.";
  const generate = vi.fn(() => content({ items: [{ specId: "s001", text: "Generated fiction." }] }));
  mockCloud(generate);
  try {
    await realProject(db, [secret]);
    const { projects, rows } = dexieRepositories(db);
    const schemas = await import("../../src/infrastructure/ai/teacherSchemas");
    const build = schemas.demoResponsesSchema;
    vi.spyOn(schemas, "demoResponsesSchema").mockImplementation(ids => {
      const schema = build(ids);
      schema.properties.items.description = secret;
      return schema;
    });
    const { preflightTeacher } = await import("../../src/infrastructure/ai/adapters/teacher");
    const audit = { ...fakeAudit(), assertCloudSafe: cloudTripwire(projects, rows) };
    const instruction = markCodebook("Generate fictional examples.");
    await expect(preflightTeacher(config, audit).generate({
      systemInstruction: instruction, userPrompt: instruction, specIds: [parseSyntheticId("s001")], repair: false,
    })).rejects.toMatchObject({ code: "real-text-in-cloud-prompt" });
    expect(generate).not.toHaveBeenCalled();
    expect(await audit.ledger.list()).toMatchObject([{ status: "blocked", attempts: 0, errorCode: "real-text-in-cloud-prompt" }]);
  } finally {
    await db.delete();
  }
});

it("blocks a REAL word in an unexpected code enum value on the hybrid coder", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const generate = vi.fn(() => content({ a1: answer }));
  mockCloud(generate);
  vi.stubGlobal("LanguageModel", { availability: async () => "unavailable" });
  try {
    await realProject(db, ["Unrequested"]);
    const { projects, rows: repository } = dexieRepositories(db);
    const mapper = await import("../../src/infrastructure/ai/schemaMapper");
    const build = mapper.mapOutputSchema;
    vi.spyOn(mapper, "mapOutputSchema").mockImplementation(spec => {
      const schema = build(spec);
      const item = schema instanceof ObjectSchema && schema.properties.a1;
      const code = item instanceof ObjectSchema && item.properties.code;
      if (!(code instanceof StringSchema) || !code.enum) throw new Error("Expected a batch code enum.");
      code.enum.push("UNREQUESTED");
      return schema;
    });
    const { preflightCoders } = await import("../../src/infrastructure/ai/adapters/coders");
    const audit = { ...fakeAudit(), assertCloudSafe: cloudTripwire(projects, repository) };
    await expect(preflightCoders(config, audit).demoCoder.code(prompt, rows.slice(0, 1)))
      .rejects.toMatchObject({ code: "real-text-in-cloud-prompt" });
    expect(generate).not.toHaveBeenCalled();
    expect(await audit.ledger.list()).toMatchObject([{ status: "blocked", attempts: 0, errorCode: "real-text-in-cloud-prompt" }]);
  } finally {
    await db.delete();
  }
});

it("allows only the request's registered code, example and confidence identifiers where the schema uses them as enums", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  vi.stubGlobal("LanguageModel", { availability: async () => "unavailable" });
  try {
    await realProject(db, ["Workload", "Other", "High", "s001", "cb-WORKLOAD-1"]);
    const { projects, rows: repository } = dexieRepositories(db);
    const audit = { ...fakeAudit(), assertCloudSafe: cloudTripwire(projects, repository) };
    const { preflightTeacher } = await import("../../src/infrastructure/ai/adapters/teacher");
    const { preflightCoders } = await import("../../src/infrastructure/ai/adapters/coders");
    const codes = ["WORKLOAD", "OTHER"].map(parseCodeId);
    const fewShotId = parseFewShotId("cb-WORKLOAD-1");
    const send = vi.fn((_: string, wire?: RequestInit) => {
      const properties = JSON.parse(String(wire?.body)).generationConfig.responseSchema.properties;
      if (properties.items) return content({ items: [{ specId: "s001", text: "Generated fiction." }] });
      if (properties.codes) return content({
        codes: codes.map(id => ({ id, definition: "Fictional definition", includeCues: [], excludeCues: [] })),
        changeNotes: "Refined instructions", rules: [], fewShotIds: [fewShotId],
      });
      expect(properties.a1.properties.confidence.enum).toContain("high");
      return content({ a1: { ...answer, code: "WORKLOAD" } });
    });
    mockCloud(send);
    const instruction = markCodebook("Use the fictional codebook.");
    const teacher = preflightTeacher(config, audit);
    await teacher.generate({ systemInstruction: instruction, userPrompt: instruction, specIds: [parseSyntheticId("s001")], repair: false });
    await teacher.rewrite({
      systemInstruction: instruction, userPrompt: markSynthetic("Use fictional training examples."),
      codes, fewShots: [{ id: fewShotId, code: codes[0] }], trainingItems: 1,
    });
    await preflightCoders(config, audit).demoCoder.code({ ...prompt, codes }, rows.slice(0, 1));
    expect(send).toHaveBeenCalledTimes(3);
    expect((await audit.ledger.list()).map(({ status }) => status)).toEqual(["ok", "ok", "ok"]);
  } finally {
    await db.delete();
  }
});

it("checks the hybrid payload after waiting for the device queue", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const { serializeDeviceInference } = await import("../../src/infrastructure/ai/device/serialInference");
  let enter!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const locked = serializeDeviceInference(async () => { enter(); await held; });
  const generate = vi.fn(() => content({ a1: answer }));
  mockCloud(generate);
  vi.stubGlobal("LanguageModel", { availability: async () => "unavailable" });
  let pending: Promise<unknown> | undefined;
  try {
    await entered;
    const { projects, rows: repository } = dexieRepositories(db);
    const audit = { ...fakeAudit(), assertCloudSafe: cloudTripwire(projects, repository) };
    const { preflightCoders } = await import("../../src/infrastructure/ai/adapters/coders");
    const beforeAttempt = vi.fn(async () => {});
    const text = "A fictional dataset includes a response that will later become a real imported survey row.";
    pending = preflightCoders(config, audit).demoCoder.code(prompt, [{ ...rows[0], text: markSynthetic(text) }], { beforeAttempt });
    void pending.catch(() => {});
    await vi.waitFor(() => expect(beforeAttempt).toHaveBeenCalledTimes(2));
    await realProject(db, [text], "new-real-project");
    release();
    await expect(pending).rejects.toMatchObject({ code: "real-text-in-cloud-prompt" });
    expect(generate).not.toHaveBeenCalled();
    expect(await audit.ledger.list()).toMatchObject([{ status: "blocked", attempts: 0, errorCode: "real-text-in-cloud-prompt" }]);
  } finally {
    release();
    await locked;
    await pending?.catch(() => {});
    await db.delete();
  }
});

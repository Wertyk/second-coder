// @vitest-environment happy-dom
import { allowCloud } from "../fakes/ai";
import "fake-indexeddb/auto";
import { deleteApp, getApps } from "firebase/app";
import { Schema } from "firebase/ai";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { defaults } from "../../src/application/config/defaults";
import { requestAudit } from "../../src/application/usecases/requestAudit";
import { buildSystemPrompt } from "../../src/domain/compile/prompting/system";
import { auditPrompt, type AuditRelease } from "../../src/domain/privacy/auditRelease";
import type { ConsentedText } from "../../src/domain/privacy/brands";
import { cloudTripwire } from "../../src/infrastructure/ai/guards/cloudTripwire";
import { inProcessLocks, webLocks } from "../../src/infrastructure/browser/webLocks";
import { LocalDatabase } from "../../src/infrastructure/persistence/dexie/db";
import { dexieLedger } from "../../src/infrastructure/persistence/dexie/ledgerRepository";
import { dexieRepositories } from "../../src/infrastructure/persistence/dexie/repositories";
import { getLedgerSummary } from "../../src/application/usecases/getLedgerSummary";
import { connection, demoProject, realProject } from "../fakes/coding";
import { prediction, reliabilityFixture, setCodebook } from "../fakes/reliability";

let sdk: typeof import("../../src/infrastructure/ai/adapters/auditor");
let dispatch: typeof import("../../src/infrastructure/ai/invoke");
let instances: typeof import("../../src/infrastructure/ai/instances");

beforeAll(async () => {
  for (const key of ["API_KEY", "AUTH_DOMAIN", "PROJECT_ID", "MESSAGING_SENDER_ID", "APP_ID"]) {
    vi.stubEnv(`VITE_FIREBASE_${key}`, "fixture");
  }
  vi.stubEnv("VITE_RECAPTCHA_ENTERPRISE_SITE_KEY", "fixture");
  vi.stubEnv("VITE_APPCHECK_DEBUG_TOKEN", "fixture");
  sdk = await import("../../src/infrastructure/ai/adapters/auditor");
  dispatch = await import("../../src/infrastructure/ai/invoke");
  instances = await import("../../src/infrastructure/ai/instances");
});

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
afterAll(async () => {
  await Promise.all(getApps().map(app => deleteApp(app)));
  delete self.FIREBASE_APPCHECK_DEBUG_TOKEN;
  vi.unstubAllEnvs();
});

const approvedText = 'My quiet home office was useful.\nI said "yes" twice.';
const privateText = 'Private details: "repeated cancellations" led to distress\nand secret notes.';
const hiddenShortText = "alarmed";

async function setup({ size = 2, timeout, kind = "REAL" }: { size?: number; timeout?: number; kind?: "REAL" | "DEMO" } = {}) {
  const db = new LocalDatabase(crypto.randomUUID());
  const texts = kind === "DEMO" ? ["A fictional response.", "A second fictional response."]
    : [approvedText, privateText, ...Array.from({ length: size - 2 }, (_, i) => `Survey response ${i + 3}.`)];
  const prompt = await (kind === "DEMO" ? demoProject(db, texts) : realProject(db, texts));
  const { projectId } = prompt;
  await setCodebook(db, prompt);
  await realProject(db, [hiddenShortText], "another-project");
  const { service, store, config: baseConfig, clock: fixtureClock } = reliabilityFixture(db);
  const config = timeout === undefined ? baseConfig : {
    ...baseConfig, get: () => ({ ...baseConfig.get(), teacher_timeout_ms: timeout, teacher_circuit_open_ms: 500 }),
  };
  const clock = timeout === undefined ? fixtureClock : { now: Date.now };
  const { rows, projects } = dexieRepositories(db);
  const answers = await rows.list(projectId);
  const [approved, withheld] = answers;
  await db.labels.bulkAdd(answers.map((row, i) => prediction(prompt, row.id, { code: i ? "BB" : "AA" })));
  await service.drawGoldSample(projectId);
  for (const [i, row] of answers.entries()) await service.recordGoldLabel(projectId, row.id, i ? "BB" : "AA");
  await service.completeIndependentRound(projectId);
  const ledger = dexieLedger(db);
  const audit = { ledger, clock, cloudAccessAllowed: allowCloud.hasCloudAccess, lock: webLocks, assertCloudSafe: cloudTripwire(projects, rows) };
  let next = 0;
  const dependencies = { store, config, cloudAccess: allowCloud, clock, ids: { next: () => `consent-${++next}` }, lock: inProcessLocks(), connectivity: connection() };
  const run = requestAudit({ ...dependencies, auditor: sdk.cloudAuditor(audit) });
  return { db, service, ledger, audit, run, dependencies, preview: [{ id: approved.id, text: approved.text }], withheld, answers };
}

function stubGemini(generate: (url: string, request?: RequestInit) => string | Promise<string>) {
  const transport = vi.fn(async (url: string, request?: RequestInit) => Response.json({
    candidates: [{ finishReason: "STOP", content: { role: "model", parts: [{ text: await generate(url, request) }] } }],
  }));
  vi.stubGlobal("grecaptcha", { enterprise: { ready: (callback: () => void) => callback(), render: vi.fn() } });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.stubGlobal("fetch", (url: string, request?: RequestInit) => new URL(String(url)).pathname.endsWith(":exchangeDebugToken")
    ? Promise.resolve(Response.json({ token: "fixture", ttl: "3600s" })) : transport(url, request));
  return transport;
}

it("rejects missing consent, stale preview, oversize samples and a disabled audit before any dispatch", async () => {
  const f = await setup();
  const transport = stubGemini(() => "");
  try {
    await expect(f.run("survey", { consent: false, preview: f.preview })).rejects.toThrow(/Confirm consent/);
    await expect(f.run("survey", { consent: true, preview: [{ ...f.preview[0], text: "Changed from the preview." }] }))
      .rejects.toThrow(/selected responses changed/);
    const options = f.dependencies.config.get();
    const disabled = requestAudit({
      ...f.dependencies, config: { ...f.dependencies.config, get: () => ({ ...options, feature_auditor_enabled: false }) },
      auditor: sdk.cloudAuditor(f.audit),
    });
    await expect(disabled("survey", { consent: true, preview: f.preview })).rejects.toThrow(/disabled/);
    const limited = requestAudit({
      ...f.dependencies, config: { ...f.dependencies.config, get: () => ({ ...options, audit_max_sample: 1 }) },
      auditor: sdk.cloudAuditor(f.audit),
    });
    await expect(limited("survey", { consent: true, preview: [...f.preview, f.withheld] })).rejects.toThrow(/valid audit sample/);
    expect(await f.db.consents.count()).toBe(0);
    expect(await f.ledger.list()).toEqual([]);
    expect(transport).not.toHaveBeenCalled();
  } finally {
    await f.db.delete();
  }
});

it("sends only the confirmed exact rows through one cloud SDK request and records both audit comparisons", async () => {
  const f = await setup();
  await realProject(f.db, ["Other", "High"], "similar-to-schema-vocabulary");
  const { book } = await f.dependencies.store.read("survey");
  const transport = stubGemini(async (url, request) => {
    const consent = await f.db.consents.get("consent-1");
    expect(consent).toMatchObject({ projectId: "survey", rowIds: ["survey:1"], grantedAt: expect.any(Number) });
    expect(Object.keys(consent!).sort()).toEqual(["grantedAt", "id", "projectId", "rowIds"]);
    expect(await f.ledger.list()).toMatchObject([{ status: "pending", dataClass: "REAL_CONSENTED" }]);
    expect(decodeURIComponent(url)).toContain(f.dependencies.config.get().auditor_model);
    const body = JSON.parse(String(request?.body));
    expect(JSON.parse(body.contents[0].parts[0].text)).toEqual(f.preview);
    expect(body.systemInstruction.parts[0].text).toBe(buildSystemPrompt(book!.json, undefined, [], "audit"));
    const itemSchema = body.generationConfig.responseSchema.properties.items;
    expect(itemSchema).toMatchObject({
      minItems: 1, maxItems: 1, items: { properties: {
        id: { enum: ["survey:1"] }, code: { enum: ["AA", "BB", "CC", "DD", "OTHER"] },
        confidence: { enum: ["high", "medium", "low"] },
      } },
    });
    expect(JSON.stringify(body)).not.toContain("repeated cancellations");
    return JSON.stringify({ items: [{ id: "survey:1", code: "AA", confidence: "high" }] });
  });
  try {
    await f.run("survey", { consent: true, preview: f.preview });
    expect(transport).toHaveBeenCalledOnce();
    expect(await f.ledger.list()).toMatchObject([{
      feature: "reliability/audit", instance: "auditor", mode: "only_in_cloud", items: 1, status: "ok", inferenceSource: "in_cloud",
    }]);
    const ledger = await getLedgerSummary(f.ledger).list();
    expect(ledger.summary).toMatchObject({ realRowsLeftDevice: 0, consentedRowsSent: 1, demoCodingRowsSent: 0,
      byDataClass: { REAL_CONSENTED: 1, DEMO: 0 }, rowsSentByDataClass: { REAL_CONSENTED: 1, DEMO: 0 } });
    expect(JSON.stringify(ledger)).not.toMatch(/quiet home office|repeated cancellations/);
    const certificate = (await f.service.read("survey")).certificate!;
    expect(certificate.pairs["nano~auditor"]).toMatchObject({ a: "nano", b: "auditor", n: 1, overall: { po: 1 } });
    expect(certificate.pairs["auditor~gold_independent"]).toMatchObject({ a: "auditor", b: "gold_independent", n: 1, overall: { po: 1 } });
    expect(certificate.models.auditor).toEqual([f.dependencies.config.get().auditor_model]);
  } finally {
    await f.db.delete();
  }
});

it("exports approved demo rows as DEMO and counts them only as consented audit rows in the header totals", async () => {
  const f = await setup({ kind: "DEMO" });
  const transport = stubGemini(() => JSON.stringify({ items: [{ id: f.preview[0].id, code: "AA", confidence: "high" }] }));
  try {
    await f.run("demo", { consent: true, preview: f.preview });
    expect(transport).toHaveBeenCalledOnce();
    const ledger = getLedgerSummary(f.ledger);
    expect(JSON.parse(await ledger.exportJson())).toMatchObject([
      { instance: "auditor", projectId: "demo", dataClass: "DEMO", items: 1, status: "ok" },
    ]);
    expect((await ledger.list()).summary).toMatchObject({ realRowsLeftDevice: 0, consentedRowsSent: 1, demoCodingRowsSent: 0,
      byDataClass: { REAL_CONSENTED: 0, DEMO: 1 }, rowsSentByDataClass: { REAL_CONSENTED: 0, DEMO: 1 } });
  } finally {
    await f.db.delete();
  }
});

it("blocks an extra unconsented response in the audit and blocks consented text in every ordinary cloud call", async () => {
  const f = await setup();
  const transport = stubGemini(() => "");
  try {
    const release: AuditRelease = { projectId: "survey", dataClass: "REAL_CONSENTED",
      rows: f.preview.map(row => ({ ...row, text: row.text as string as ConsentedText })) };
    const target = instances.createCloudModel("fixture", "Pick a code.", { kind: "structured", schema: Schema.string() });
    const extraRow = JSON.stringify([...JSON.parse(auditPrompt(release)), { id: f.withheld.id, text: f.withheld.text }]);
    await expect(dispatch.runConsentedAudit(target, extraRow, release, [], f.audit, {})).rejects.toMatchObject({ code: "real-text-in-cloud-prompt" });
    await expect(f.audit.assertCloudSafe([], { release, fields: [f.withheld.text] })).rejects.toMatchObject({ code: "real-text-in-cloud-prompt" });
    await expect(f.audit.assertCloudSafe([], { release, fields: [hiddenShortText] })).rejects.toMatchObject({ code: "real-text-in-cloud-prompt" });
    await expect(dispatch.runInference(target, f.preview[0].text, {
      feature: "fixture", instance: "teacher", dataClass: "CODEBOOK", items: 0,
    }, f.audit)).rejects.toMatchObject({ code: "real-text-in-cloud-prompt" });
    expect(transport).not.toHaveBeenCalled();
    expect(await f.ledger.list()).toMatchObject([{ status: "blocked", attempts: 0 }, { status: "blocked", attempts: 0 }]);
    expect((await getLedgerSummary(f.ledger).list()).summary.consentedRowsSent).toBe(0);
  } finally {
    await f.db.delete();
  }
});

it("logs a schema-invalid audit once and stores no auditor labels", async () => {
  const f = await setup();
  const transport = stubGemini(() => JSON.stringify({ items: [{ id: "survey:2", code: "AA", confidence: "high" }] }));
  try {
    await expect(f.run("survey", { consent: true, preview: f.preview })).rejects.toThrow(/invalid response/);
    expect(transport).toHaveBeenCalledOnce();
    expect(await f.ledger.list()).toMatchObject([{ status: "invalid", attempts: 1, errorCode: "invalid-output" }]);
    expect((await f.service.read("survey")).certificate!.pairs["nano~auditor"].n).toBe(0);
  } finally {
    await f.db.delete();
  }
});

it("falls back immediately on an audit timeout, bypasses the open primary, then probes it after cooldown", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const f = await setup({ timeout: 100 });
  const primary = defaults.auditor_model;
  const fallback = defaults.auditor_fallback_model;
  const modelNames: string[] = [];
  let hang = true;
  stubGemini(url => {
    const model = new URL(url).pathname.match(/models\/([^:]+)/)?.[1] ?? "";
    modelNames.push(model);
    if (hang && model === primary) {
      return new Promise<string>(() => {});
    }
    return JSON.stringify({ items: [{ id: f.preview[0].id, code: "AA", confidence: "high" }] });
  });
  const confirm = { consent: true, preview: f.preview };
  try {
    expect(f.dependencies.config.get()).toMatchObject({ auditor_model: primary, auditor_fallback_model: fallback });
    const first = f.run("survey", confirm);
    void first.catch(() => {});
    await vi.waitFor(() => expect(modelNames).toEqual([primary]), { interval: 1, timeout: 50 });
    await vi.advanceTimersByTimeAsync(100);
    await first;
    expect(modelNames).toEqual([primary, fallback]);
    expect(await f.ledger.list()).toMatchObject([{ projectId: "survey", status: "ok", attempts: 2, model: fallback }]);

    await f.run("survey", confirm);
    expect(modelNames).toEqual([primary, fallback, fallback]);
    hang = false;
    await vi.advanceTimersByTimeAsync(501);
    await f.run("survey", confirm);
    await f.run("survey", confirm);
    expect(modelNames).toEqual([primary, fallback, fallback, primary, primary]);
  } finally {
    await f.db.delete();
  }
});

it("counts 30 consented rows at dispatch and after all three model deadlines without a response", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const f = await setup({ size: 30, timeout: 100 });
  const transport = stubGemini(() => new Promise<string>(() => {}));
  try {
    const request = f.run("survey", { consent: true, preview: f.answers.map(({ id, text }) => ({ id, text })) });
    const failure = expect(request).rejects.toMatchObject({ code: "cloud-chain-exhausted", allQuota: false });
    await vi.waitFor(async () => {
      expect(transport).toHaveBeenCalledOnce();
      expect((await getLedgerSummary(f.ledger).list()).summary.consentedRowsSent).toBe(30);
    }, { interval: 1, timeout: 50 });
    await vi.advanceTimersByTimeAsync(100);
    await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(2), { interval: 1, timeout: 50 });
    await vi.advanceTimersByTimeAsync(100);
    await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(3), { interval: 1, timeout: 50 });
    await vi.advanceTimersByTimeAsync(100);
    await failure;
    expect(await f.ledger.list()).toMatchObject([{ status: "error", errorCode: "timeout", inferenceSource: null, attempts: 3 }]);
    expect((await getLedgerSummary(f.ledger).list()).summary).toMatchObject({ consentedRowsSent: 30, realRowsLeftDevice: 0 });
  } finally {
    await f.db.delete();
  }
});

it("does not release consented row text when it appears in the auditor's response schema", async () => {
  const f = await setup();
  const transport = stubGemini(() => JSON.stringify({ items: [{ id: f.preview[0].id, code: "AA", confidence: "high" }] }));
  const enumString = Schema.enumString;
  vi.spyOn(Schema, "enumString").mockImplementationOnce(options => enumString({ ...options, description: f.preview[0].text }));
  try {
    await expect(f.run("survey", { consent: true, preview: f.preview })).rejects.toMatchObject({ code: "real-text-in-cloud-prompt" });
    expect(transport).not.toHaveBeenCalled();
    expect(await f.ledger.list()).toMatchObject([{ status: "blocked", attempts: 0, errorCode: "real-text-in-cloud-prompt" }]);
  } finally {
    await f.db.delete();
  }
});

it("blocks an audit after a matching REAL project is imported while it waits for a cloud permit", async () => {
  const f = await setup();
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const acquireCloudPermit = vi.fn(() => held);
  const run = requestAudit({ ...f.dependencies, auditor: sdk.cloudAuditor({ ...f.audit, acquireCloudPermit }) });
  const transport = stubGemini(() => JSON.stringify({ items: [{ id: f.preview[0].id, code: "AA", confidence: "high" }] }));
  try {
    const result = run("survey", { consent: true, preview: f.preview });
    void result.catch(() => {});
    await vi.waitFor(() => expect(acquireCloudPermit).toHaveBeenCalledOnce());
    await realProject(f.db, [f.preview[0].text], "new-real-project");
    release();
    await expect(result).rejects.toMatchObject({ code: "real-text-in-cloud-prompt" });
    expect(transport).not.toHaveBeenCalled();
    expect(await f.ledger.list()).toMatchObject([{ status: "blocked", attempts: 0, errorCode: "real-text-in-cloud-prompt" }]);
  } finally {
    release();
    await f.db.delete();
  }
});

it("attributes a blocked audit fallback to the primary model that actually dispatched", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const f = await setup({ timeout: 100 });
  const transport = stubGemini(() => new Promise<string>(() => {}));
  try {
    const pending = f.run("survey", { consent: true, preview: f.preview });
    void pending.catch(() => {});
    await vi.waitFor(() => expect(transport).toHaveBeenCalledOnce(), { interval: 1, timeout: 50 });
    await realProject(f.db, [f.preview[0].text], "blocks-fallback");
    await vi.advanceTimersByTimeAsync(100);
    await expect(pending).rejects.toMatchObject({ code: "real-text-in-cloud-prompt" });
    expect(transport).toHaveBeenCalledOnce();
    expect(await f.ledger.list()).toMatchObject([{
      status: "error", attempts: 1, errorCode: "timeout", model: f.dependencies.config.get().auditor_model,
    }]);
  } finally {
    await f.db.delete();
  }
});

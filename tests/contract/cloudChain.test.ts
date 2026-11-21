import { AIError, AIErrorCode, InferenceSource, type GenerativeModel } from "firebase/ai";
import { afterEach, expect, it, vi } from "vitest";
import { defaults } from "../../src/application/config/defaults";
import { parseCodeId } from "../../src/domain/codebook/types";
import { parseSyntheticId } from "../../src/domain/compile/identifiers";
import { markCodebook, markSynthetic, type AggregateText, type ConsentedText } from "../../src/domain/privacy/brands";
import { cloudAuditor } from "../../src/infrastructure/ai/adapters/auditor";
import { preflightCoders } from "../../src/infrastructure/ai/adapters/coders";
import { preflightTeacher } from "../../src/infrastructure/ai/adapters/teacher";
import { methodsWriter } from "../../src/infrastructure/ai/adapters/writer";
import { createCloudCircuit } from "../../src/infrastructure/ai/cloudCircuit";
import * as localModel from "../../src/infrastructure/ai/localModel";
import * as instances from "../../src/infrastructure/ai/instances";
import { inferenceError } from "../../src/presentation/viewmodels/inferenceError";
import { fakeAudit } from "../fakes/ai";

const primary = "gemini-fixture-primary";
const fallback = "gemini-fixture-fallback";
const lastResort = "gemini-fixture-last";
const settings = {
  ...defaults, teacher_model: primary, teacher_fallback_model: fallback, teacher_circuit_open_ms: 60_000,
  auditor_model: primary, auditor_fallback_model: fallback, demo_cloud_model: primary, writer_cloud_model: primary,
  cloud_last_resort_model: lastResort,
};
const codes = ["AA", "OTHER"].map(parseCodeId);
const instruction = markCodebook("Classify fictional answers.");
const specId = parseSyntheticId("s001");
const quota = (retryDelay: string) => new AIError(AIErrorCode.FETCH_ERROR, "raw quota fixture", {
  status: 429, errorDetails: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay }],
});
const response = (value: unknown) => ({
  inferenceSource: InferenceSource.IN_CLOUD, text: () => JSON.stringify(value),
});

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each(["teacher", "auditor", "demo", "writer"] as const)("%s tries the third model, skips open models, and reports the earliest reset", async role => {
  let now = 100;
  const audit = { ...fakeAudit(), clock: { now: () => now } };
  const circuit = createCloudCircuit(audit.clock);
  const config = { get: () => settings, init: async () => ({ source: "default" as const, warnings: [] }) };
  const answer = { code: "AA", confidence: "high" };
  const valid = {
    teacher: { items: [{ specId, text: "A fictional answer." }] },
    auditor: { items: [{ id: "r1", ...answer }] },
    demo: { a1: { ...answer, evidence: "fictional" } },
    writer: { paragraph: "Aggregate description." },
  };
  let exhausted = false;
  const sdk = vi.spyOn(instances, "getCloudModel").mockImplementation(({ model }) => {
    const send = async () => {
      if (model === primary) throw quota("120s");
      if (model === fallback) throw quota("90s");
      if (exhausted) throw quota("240s");
      return response(valid[role]);
    };
    return {
      generateContent: async () => ({ response: await send() }),
      generateContentStream: async () => {
        const response = await send();
        return { stream: [response], response: Promise.resolve(response) };
      },
    } as unknown as GenerativeModel;
  });
  const teacher = preflightTeacher(config, audit, circuit);
  const auditor = cloudAuditor(audit, circuit);
  const { demoCoder } = preflightCoders(config, audit, circuit);
  const writer = methodsWriter(audit, circuit);
  const run = () => {
    if (role === "teacher") return teacher.generate({ systemInstruction: instruction, userPrompt: instruction, specIds: [specId], repair: false });
    if (role === "auditor") return auditor.code({
      release: { projectId: "fixture", dataClass: "REAL_CONSENTED", rows: [{ id: "r1", text: "Fictional sample." as ConsentedText }] },
      codes, systemPrompt: instruction, codebookFields: [], settings, beforeAttempt: async () => {},
    });
    if (role === "writer") return writer.polish({
      projectId: "fixture", template: "Aggregate description." as AggregateText, style: "plain", settings, preserves: () => true,
    });
    return demoCoder.code({ id: "v0", systemPrompt: instruction, codes },
      [{ idx: 0, rowId: "r1", text: markSynthetic("Fictional sample.") }]);
  };
  const models = () => sdk.mock.calls.map(([target]) => target.model);
  await run();
  expect(models()).toEqual([primary, fallback, lastResort]);
  expect(await audit.ledger.list()).toMatchObject([{ model: lastResort, attempts: 3, status: "ok" }]);
  now += 1_000;
  exhausted = true;
  await expect(run()).rejects.toMatchObject({ code: "cloud-chain-exhausted", allQuota: true, retryAfterMs: 89_000, model: fallback });
  await expect(run()).rejects.toMatchObject({ code: "cloud-chain-exhausted", allQuota: true, retryAfterMs: 89_000 });
  expect(models()).toEqual([primary, fallback, lastResort, lastResort]);
});

it("deduplicates equal model IDs before dispatch and attributes the successful retry", async () => {
  const audit = fakeAudit();
  const sdk = vi.spyOn(instances, "getCloudModel").mockImplementation(({ model }) => ({
    generateContent: async () => {
      if (model === primary) throw quota("120s");
      return { response: response({ items: [{ specId, text: "A fictional answer." }] }) };
    },
  } as unknown as GenerativeModel));
  const teacher = preflightTeacher({
    init: async () => ({ source: "default", warnings: [] }),
    get: () => ({ ...settings, teacher_fallback_model: primary }),
  }, audit);
  const run = () => teacher.generate({ systemInstruction: instruction, userPrompt: instruction, specIds: [specId], repair: false });
  await expect(run()).resolves.toMatchObject({
    model: lastResort, provenance: { models: [primary, lastResort], usedFallback: true },
  });
  await expect(run()).resolves.toMatchObject({
    model: lastResort, provenance: { models: [lastResort], usedFallback: true },
  });
  expect(sdk.mock.calls.map(([target]) => target.model)).toEqual([primary, lastResort, lastResort]);
  expect(await audit.ledger.list()).toMatchObject([{ model: lastResort, attempts: 2 }, { model: lastResort, attempts: 1 }]);
});

it("keeps the hybrid writer available on Nano while all cloud models are cooling down", async () => {
  const audit = fakeAudit();
  const circuit = createCloudCircuit(audit.clock);
  for (const model of [primary, fallback, lastResort]) circuit.start(model, 60_000)?.settle("degraded", 90_000, "per minute");
  vi.stubGlobal("LanguageModel", { availability: async () => "available" });
  const cloud = vi.spyOn(instances, "getCloudModel");
  const local = vi.spyOn(localModel, "createLocalCoder").mockReturnValue({
    async generateContentStream() {
      const chunk = { ...response({ paragraph: "Aggregate description." }), inferenceSource: InferenceSource.ON_DEVICE };
      return { stream: [chunk], response: Promise.resolve(chunk) };
    },
  } as unknown as GenerativeModel);
  await expect(methodsWriter(audit, circuit).polish({
    projectId: "fixture", template: "Aggregate description." as AggregateText, style: "plain", settings, preserves: () => true,
  })).resolves.toMatchObject({ source: "on_device", valid: true });
  expect(local).toHaveBeenCalledOnce();
  expect(cloud).not.toHaveBeenCalled();
  expect(await audit.ledger.list()).toMatchObject([{ inferenceSource: "on_device", attempts: 1 }]);
});

it.each([
  [[429, 429, 429], "The cloud model’s quota is exhausted for now.", "quota"],
  [[500, 503, 502], "The cloud models are temporarily unavailable or out of quota.", "http-5xx"],
  [[500, 429, 429], "The cloud models are temporarily unavailable or out of quota.", "quota"],
] as const)("formats the complete chain of HTTP outcomes %j and records the final dispatch", async (statuses, message, errorCode) => {
  const audit = fakeAudit();
  const circuit = createCloudCircuit(audit.clock);
  const models = [primary, fallback, lastResort];
  const sdk = vi.spyOn(instances, "getCloudModel").mockImplementation(({ model }) => ({
    generateContent: async () => {
      const index = models.indexOf(model);
      const status = statuses[index];
      if (status === 429) throw quota(index === 0 ? "360s" : "720s");
      throw new AIError(AIErrorCode.FETCH_ERROR, "raw SDK error", { status });
    },
  } as unknown as GenerativeModel));
  const teacher = preflightTeacher({
    init: async () => ({ source: "default", warnings: [] }),
    get: () => ({ ...settings, teacher_circuit_open_ms: 360_000, retry_max_attempts: 1 }),
  }, audit, circuit);
  const run = () => teacher.generate({ specIds: [specId], repair: true, systemInstruction: instruction, userPrompt: instruction });
  for (const attempts of [3, 0]) {
    const failure = await run().catch(error => error);
    expect(inferenceError(failure, "Generic error")).toBe(`${message} Try again after ~6 min.`);
    expect((await audit.ledger.list()).at(-1)?.attempts).toBe(attempts);
  }
  expect(sdk.mock.calls.map(([target]) => target.model)).toEqual(models);
  expect((await audit.ledger.list())[0]).toMatchObject({
    feature: "preflight/generate/retry", model: lastResort, attempts: 3, errorCode,
  });
});

it("records a timed-out final dispatch separately from the exhausted-chain message", async () => {
  vi.useFakeTimers();
  const audit = { ...fakeAudit(), clock: { now: Date.now } };
  const sdk = vi.spyOn(instances, "getCloudModel").mockImplementation(({ model }) => ({
    generateContent: async () => {
      if (model === primary) throw new AIError(AIErrorCode.FETCH_ERROR, "raw fixture error", { status: 500 });
      if (model === fallback) throw quota("720s");
      return new Promise(() => {});
    },
  } as unknown as GenerativeModel));
  const teacher = preflightTeacher({
    init: async () => ({ source: "default", warnings: [] }),
    get: () => ({ ...settings, teacher_circuit_open_ms: 360_000, retry_max_attempts: 1 }),
  }, audit);
  const call = teacher.generate({ specIds: [specId], repair: true, systemInstruction: instruction, userPrompt: instruction }).catch(error => error);
  await vi.advanceTimersByTimeAsync(0);
  expect(sdk.mock.calls.map(([target]) => target.model)).toEqual([primary, fallback, lastResort]);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(inferenceError(await call, "Generic error")).toBe("The cloud models are temporarily unavailable or out of quota. Try again after ~4 min.");
  expect(await audit.ledger.list()).toMatchObject([{
    feature: "preflight/generate/retry", status: "error", model: lastResort, attempts: 3, errorCode: "timeout", awaitingSource: true,
  }]);
});

it("keeps the primary quota outcome when the fallback times out waiting for a permit", async () => {
  vi.useFakeTimers();
  const acquireCloudPermit = vi.fn()
    .mockResolvedValueOnce(undefined)
    .mockImplementation(() => new Promise(() => {}));
  const audit = { ...fakeAudit(), acquireCloudPermit };
  const sdk = vi.spyOn(instances, "getCloudModel").mockReturnValue({
    generateContent: async () => { throw quota("120s"); },
  } as unknown as GenerativeModel);
  const teacher = preflightTeacher({
    init: async () => ({ source: "default", warnings: [] }),
    get: () => ({ ...settings, teacher_timeout_ms: 100, retry_max_attempts: 1 }),
  }, audit);
  const call = teacher.generate({ specIds: [specId], repair: false, systemInstruction: instruction, userPrompt: instruction })
    .catch(error => error);
  await vi.advanceTimersByTimeAsync(0);
  expect(acquireCloudPermit).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(300);
  const error = await call;
  expect(error).toMatchObject({ name: "TimeoutError" });
  expect(inferenceError(error, "Generic error")).toContain("The model timed out");
  expect(sdk.mock.calls.map(([target]) => target.model)).toEqual([primary]);
  expect(await audit.ledger.list()).toMatchObject([{
    model: primary, attempts: 1, status: "error", errorCode: "quota",
  }]);
});

it.each(["auditor", "writer"] as const)("%s stops at the SDK boundary when its kill switch is off, without trying the next model", async role => {
  const audit = fakeAudit();
  const sdk = vi.spyOn(instances, "getCloudModel");
  const featureEnabled = () => false;
  const call = role === "auditor"
    ? cloudAuditor(audit).code({
      release: { projectId: "p", dataClass: "REAL_CONSENTED", rows: [{ id: "r1", text: "A fictional consented answer." as ConsentedText }] },
      codes, codebookFields: [], systemPrompt: instruction, settings, beforeAttempt: async () => {}, featureEnabled,
    })
    : methodsWriter(audit).polish({
      projectId: "p", template: "Aggregate description." as AggregateText, style: "APA", settings,
      preserves: () => true, featureEnabled,
    });
  await expect(call).rejects.toMatchObject({ name: "FeatureDisabledError", code: "feature-disabled" });
  expect(sdk).not.toHaveBeenCalled();
  const entries = await audit.ledger.list();
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ status: "blocked", errorCode: "feature-disabled", attempts: 0 });
});

it("blocks a cloud attempt if judge access is revoked after the permit wait", async () => {
  let allowed = true;
  const audit = {
    ...fakeAudit(), cloudAccessAllowed: () => allowed,
    acquireCloudPermit: async () => { allowed = false; },
  };
  const sdk = vi.spyOn(instances, "getCloudModel");
  const teacher = preflightTeacher({ get: () => settings, init: async () => ({ source: "default", warnings: [] }) }, audit);
  await expect(teacher.generate({ specIds: [specId], repair: false, systemInstruction: instruction, userPrompt: instruction }))
    .rejects.toMatchObject({ name: "CloudAccessRequiredError", code: "cloud-sign-in-required" });
  expect(sdk).not.toHaveBeenCalled();
  expect(await audit.ledger.list()).toMatchObject([{ status: "blocked", errorCode: "cloud-sign-in-required", attempts: 0 }]);
});

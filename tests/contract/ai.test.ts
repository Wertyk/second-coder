// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { deleteApp, initializeApp } from "firebase/app";
import { AIErrorCode, InferenceSource, Schema } from "firebase/ai";
import { afterAll, afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { fakeAudit, localTestCall } from "../fakes/ai";
import { getAIClient } from "../../src/infrastructure/ai/client";
import { createCloudModel, createDemoCoder, type CloudTarget } from "../../src/infrastructure/ai/instances";
import { prepareLocalCoder, runGuardedLocal, runGuardedLocalStream, runInference, type CloudInferenceCall } from "../../src/infrastructure/ai/invoke";
import { CLOUD_SINK_BASE_URL, createLocalCoder } from "../../src/infrastructure/ai/localModel";
import { mapOutputSchema } from "../../src/infrastructure/ai/schemaMapper";
import { serializeDeviceInference } from "../../src/infrastructure/ai/device/serialInference";
import { LocalDatabase } from "../../src/infrastructure/persistence/dexie/db";
import { dexieLedger } from "../../src/infrastructure/persistence/dexie/ledgerRepository";
import { getLedgerSummary } from "../../src/application/usecases/getLedgerSummary";

const app = initializeApp({ apiKey: "dummy", projectId: "dummy-project", appId: "dummy-app" }, "ai-contract");
const system = "Assign one code to each response.";
const schema = mapOutputSchema({ mode: "batch", codes: ["WORKLOAD", "OTHER"], n: 1, evidence: true });
const format = { kind: "structured", schema } as const;
const constraint = JSON.parse(JSON.stringify(schema));
const answer = '{"a1":{"evidence":"Deadlines","code":"WORKLOAD","confidence":"high"}}';
const fields = { evidence: "Deadlines", code: "WORKLOAD", confidence: "high" };

function stubDevice(availabilityStatus: "unavailable" | "available" | "downloadable") {
  const availability = vi.fn().mockResolvedValue(availabilityStatus);
  const prompt = vi.fn().mockResolvedValue(answer);
  const promptStreaming = vi.fn(() => new ReadableStream<string>({
    start(controller) {
      controller.enqueue("Hello ");
      controller.enqueue("world");
      controller.close();
    },
  }));
  const create = vi.fn().mockResolvedValue({ prompt, promptStreaming, destroy: vi.fn() });
  vi.stubGlobal("LanguageModel", { availability, create });
  return { availability, create, prompt, promptStreaming };
}

const fetchStub = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchStub.mockReset();
  fetchStub.mockRejectedValue(new TypeError("Network unreachable in the contract test"));
  vi.stubGlobal("fetch", fetchStub);
});

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("real Firebase AI Logic Web SDK", () => {
  it("rejects already constructed models at the guarded entry points by type", () => {
    expectTypeOf<ReturnType<typeof createLocalCoder>>().not.toExtend<Parameters<typeof runGuardedLocal>[0]>();
    expectTypeOf<ReturnType<typeof createLocalCoder>>().not.toExtend<Parameters<typeof runGuardedLocalStream>[0]>();
  });

  it("rejects arbitrary models and model factories at the cloud boundary by type", () => {
    expectTypeOf<Extract<keyof CloudTarget, "create" | "generateContent">>().toBeNever();
    expectTypeOf<ReturnType<typeof createLocalCoder>>().not.toExtend<Parameters<typeof runInference>[0]>();
    expectTypeOf<Extract<CloudInferenceCall["dataClass"], "REAL">>().toBeNever();
    expectTypeOf<{ mode: "only_on_device"; model: string; systemPrompt: string }>().not.toExtend<CloudTarget>();
  });

  it("cannot dispatch a structured target without a schema", async () => {
    const target = { ...createCloudModel("fixture", system, { kind: "text" }), response: { kind: "structured" as const } };
    expectTypeOf<typeof target>().not.toExtend<CloudTarget>();
    const audit = fakeAudit();
    await expect(runInference(target as unknown as CloudTarget, "Fictional answer.", {
      ...localTestCall, instance: "teacher",
    }, audit)).rejects.toThrow(/schema/);
    expect(fetchStub).not.toHaveBeenCalled();
    expect(await audit.ledger.list()).toMatchObject([{ status: "error", attempts: 0 }]);
  });

  it.each([undefined, null, "not a schema"])("rejects a structured Nano request with constraint %s before dispatch", async schema => {
    const sdk = stubDevice("available");
    const getClient = vi.fn(() => getAIClient(app));
    const audit = fakeAudit();
    const format = { kind: "structured", ...(schema === undefined ? {} : { schema }) };
    const coder = prepareLocalCoder(system, format as unknown as Parameters<typeof prepareLocalCoder>[1], getClient);
    await expect(runGuardedLocal(coder, "Deadlines.", localTestCall, audit)).rejects.toThrow(/schema/);
    expect(getClient).not.toHaveBeenCalled();
    expect(sdk.create).not.toHaveBeenCalled();
    expect(sdk.prompt).not.toHaveBeenCalled();
    expect(fetchStub).not.toHaveBeenCalled();
    expect(await audit.ledger.list()).toMatchObject([{ status: "error", attempts: 0, inferenceSource: null }]);
  });

  it("checks Nano output against the frozen constraint sent at dispatch", async () => {
    const sdk = stubDevice("available");
    const schema = Schema.array({ items: Schema.string(), maxItems: 1 });
    const audit = fakeAudit();
    sdk.prompt.mockImplementationOnce(async (_, { responseConstraint }) => {
      schema.maxItems = 2;
      expect(responseConstraint.maxItems).toBe(1);
      expect(Object.isFrozen(responseConstraint)).toBe(true);
      expect(Object.isFrozen(responseConstraint.items)).toBe(true);
      return '["first","second"]';
    });
    const coder = prepareLocalCoder(system, { kind: "structured", schema }, () => getAIClient(app));
    await expect(runGuardedLocal(coder, "Deadlines.", localTestCall, audit)).resolves.toMatchObject({ validOutput: false });
    expect(await audit.ledger.list()).toMatchObject([{ status: "invalid", errorCode: "invalid-output", attempts: 1 }]);
  });

  it("accepts an explicit plain-text Nano hello response", async () => {
    const sdk = stubDevice("available");
    sdk.prompt.mockResolvedValueOnce("Hello.");
    const audit = fakeAudit();
    const coder = prepareLocalCoder(system, { kind: "text" }, () => getAIClient(app));
    await expect(runGuardedLocal(coder, "Say hello.", localTestCall, audit))
      .resolves.toMatchObject({ text: "Hello.", validOutput: true });
    expect(await audit.ledger.list()).toMatchObject([{ status: "ok", attempts: 1 }]);
  });

  it.each([
    ["wrong type", JSON.stringify({ a1: { ...fields, evidence: false } })],
    ["missing required field", JSON.stringify({ a1: { code: "WORKLOAD", confidence: "high" } })],
    ["enum violation", JSON.stringify({ a1: { ...fields, code: "unrequested" } })],
    ["unknown property", JSON.stringify({ a1: { ...fields, extra: true } })],
    ["more answers than requested", JSON.stringify({ a1: fields, a2: fields })],
    ["unparseable JSON", "not JSON"],
    ["valid control", answer],
  ])("checks Nano batch output with %s before semantic validation", async (name, text) => {
    const sdk = stubDevice("available");
    sdk.prompt.mockResolvedValueOnce(text);
    const audit = fakeAudit();
    const coder = prepareLocalCoder(system, format, () => getAIClient(app));
    await runGuardedLocal(coder, "Deadlines.", localTestCall, audit);

    const valid = name === "valid control";
    expect(sdk.prompt).toHaveBeenCalledExactlyOnceWith(expect.any(Array), { responseConstraint: constraint });
    expect(await audit.ledger.list()).toMatchObject([
      { status: valid ? "ok" : "invalid", attempts: 1, ...(valid ? {} : { errorCode: "invalid-output" }) },
    ]);
  });

  it("validates structured Nano streams after aggregating their chunks", async () => {
    const sdk = stubDevice("available");
    sdk.promptStreaming.mockImplementationOnce(() => new ReadableStream<string>({
      start(controller) {
        controller.enqueue('{"a1":');
        controller.enqueue('false}');
        controller.close();
      },
    }));
    const audit = fakeAudit();
    const coder = prepareLocalCoder(system, format, () => getAIClient(app));
    await runGuardedLocalStream(coder, "Deadlines.", localTestCall, audit);
    expect(await audit.ledger.list()).toMatchObject([{ status: "invalid", errorCode: "invalid-output", attempts: 1 }]);
  });

  it("records an unexpected cloud source through the guarded handle and the invalid cloud sink", async () => {
    const sdk = stubDevice("available");
    const audit = fakeAudit();
    // Simulate an SDK client missing its Chrome adapter behind the real local model factory.
    const ai = Object.create(getAIClient(app), { chromeAdapterFactory: { value: undefined } }) as ReturnType<typeof getAIClient>;
    const getClient = vi.fn(() => ai);
    const coder = prepareLocalCoder(system, format, getClient);
    fetchStub.mockResolvedValueOnce(Response.json({
      candidates: [{ content: { role: "model", parts: [{ text: answer }] }, finishReason: "STOP" }],
    }));

    expect(getClient).not.toHaveBeenCalled();
    await expect(runGuardedLocal(coder, "A fictional fixture.", { ...localTestCall, dataClass: "REAL" }, audit))
      .rejects.toMatchObject({ code: "unexpected-inference-source" });
    expect(sdk.availability).toHaveBeenCalled();
    expect(String(fetchStub.mock.calls[0][0])).toMatch(/^https:\/\/on-device-only\.invalid\//);
    expect(await audit.ledger.list()).toMatchObject([
      { status: "violation", inferenceSource: "in_cloud", attempts: 1, errorCode: "unexpected-inference-source" },
    ]);
  });

  it.each([["in_cloud", false], ["on_device", false], ["in_cloud", true]] as const)(
    "reconciles a late %s response on the same timed-out REAL ledger entry (malformed=%s)", async (source, malformed) => {
    const db = new LocalDatabase(crypto.randomUUID());
    await db.open();
    const ledger = dexieLedger(db);
    const summary = getLedgerSummary(ledger);
    const audit = { ...fakeAudit(), ledger };
    const observed = vi.fn();
    const unsubscribe = summary.subscribe(observed);
    const sdk = stubDevice("available");
    let respond!: () => void;
    const client = getAIClient(app);
    const ai = source === "in_cloud"
      ? Object.create(client, { chromeAdapterFactory: { value: undefined } }) as typeof client
      : client;
    if (source === "in_cloud") {
      fetchStub.mockImplementationOnce(() => new Promise<Response>(resolve => {
        respond = () => resolve(Response.json({ candidates: [{
          content: { role: "model", parts: [{ text: malformed ? "Malformed structured response." : answer }] }, finishReason: "STOP",
        }] }));
      }));
    } else {
      sdk.prompt.mockImplementationOnce(() => new Promise<string>(resolve => { respond = () => resolve(answer); }));
    }

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const coder = prepareLocalCoder(system, format, () => ai);
      const call = runGuardedLocal(coder, "Fictional row.", { ...localTestCall, dataClass: "REAL" }, audit,
        undefined, { timeoutMs: 10 });
      const timeout = expect(call).rejects.toMatchObject({ name: "TimeoutError" });
      const dispatched = source === "in_cloud" ? fetchStub : sdk.prompt;
      await vi.waitFor(() => expect(dispatched).toHaveBeenCalledOnce(), { interval: 1 });
      if (source === "in_cloud") expect(String(fetchStub.mock.calls[0][0])).toMatch(/^https:\/\/on-device-only\.invalid\//);
      await vi.advanceTimersByTimeAsync(10);
      await timeout;
      const [entry] = await ledger.list();
      expect(entry).toMatchObject({ status: "error", errorCode: "timeout", inferenceSource: null, attempts: 1, awaitingSource: true });

      respond();
      const violation = source === "in_cloud";
      const reconciled = {
        id: entry.id, status: violation ? "violation" : "error", inferenceSource: source, lateSource: source,
        errorCode: violation ? "unexpected-inference-source" : "timeout", attempts: 1, awaitingSource: false,
        ...(malformed && { invalidResponses: 1 }),
      };
      await vi.waitFor(() => expect(observed).toHaveBeenLastCalledWith(expect.objectContaining({
        entries: [expect.objectContaining(reconciled)],
        summary: expect.objectContaining({ realRowsLeftDevice: violation ? 1 : 0,
          byStatus: expect.objectContaining({ violation: violation ? 1 : 0, ok: 0 }) }),
      })), { interval: 1 });
      expect(await ledger.list()).toMatchObject([reconciled]);
    } finally {
      respond?.();
      vi.useRealTimers();
      unsubscribe();
      await db.delete();
    }
  });

  it.each(["cancelled", "expired"] as const)("ends a Nano recovery wait when it is %s", async end => {
    const sdk = stubDevice("available");
    const audit = fakeAudit();
    const controller = new AbortController();
    let respond!: (text: string) => void;
    sdk.prompt.mockImplementationOnce(() => new Promise<string>(resolve => { respond = resolve; }));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const coder = prepareLocalCoder(system, format, () => getAIClient(app));
      const call = runGuardedLocal(coder, "Fictional row.", localTestCall, audit, undefined, {
        timeoutMs: 10, signal: controller.signal, retry: { maxAttempts: 3, baseDelayMs: 0 },
      });
      const result = call.catch(error => error);
      await vi.waitFor(() => expect(sdk.prompt).toHaveBeenCalledOnce(), { interval: 1 });
      await vi.advanceTimersByTimeAsync(11);
      if (end === "cancelled") controller.abort();
      else await vi.advanceTimersByTimeAsync(30);
      expect(await result).toMatchObject({ name: end === "cancelled" ? "AbortError" : "DeviceRecoveryTimeoutError" });
      expect(sdk.prompt).toHaveBeenCalledOnce();
      expect(await audit.ledger.list()).toMatchObject([{ id: 1, status: "error", attempts: 1, awaitingSource: true }]);
      respond(answer);
      await vi.waitFor(async () => expect(await audit.ledger.list()).toMatchObject([
        { id: 1, status: "error", attempts: 1, awaitingSource: false, lateSource: "on_device" },
      ]), { interval: 1 });
      expect(sdk.prompt).toHaveBeenCalledOnce();
    } finally {
      respond?.(answer);
    }
  });

  it("expires a demo request in the device queue without dispatching or notifying an attempt", async () => {
    const sdk = stubDevice("available");
    const audit = fakeAudit();
    const onAttempt = vi.fn();
    let release!: () => void;
    let start!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { start = resolve; });
    const locked = serializeDeviceInference(async () => { start(); await held; });
    await started;
    const target = createDemoCoder(system, format, "gemini-3.5-flash-lite", getAIClient(app));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const failure = expect(runInference(target, "Fictional row.", { ...localTestCall, instance: "demoCoder" },
        audit, { timeoutMs: 10, onAttempt })).rejects.toThrow(/dispatch|timed out/i);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(10);
      await failure;
      expect(await audit.ledger.list()).toMatchObject([{ status: "error", errorCode: "timeout", attempts: 0 }]);
    } finally {
      release();
      await locked;
    }
    expect(sdk.availability).not.toHaveBeenCalled();
    expect(sdk.prompt).not.toHaveBeenCalled();
    expect(fetchStub).not.toHaveBeenCalled();
    expect(onAttempt).not.toHaveBeenCalled();
  });

  it("refuses a missing Prompt API before invoking the SDK or fetching", async () => {
    expect("LanguageModel" in globalThis).toBe(false);
    const coder = prepareLocalCoder(system, format, () => getAIClient(app));
    await expect(runGuardedLocal(coder, "Deadlines.", localTestCall, fakeAudit())).rejects.toMatchObject({
      name: "PrivacyGuardError", code: "no-prompt-api",
    });
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it("refuses a downloadable device model without fetching", async () => {
    const sdk = stubDevice("downloadable");
    const coder = prepareLocalCoder(system, format, () => getAIClient(app));
    await expect(runGuardedLocal(coder, "Deadlines.", localTestCall, fakeAudit())).rejects.toMatchObject({ code: "device-not-ready" });
    expect(sdk.create).not.toHaveBeenCalled();
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it("documents SDK fallback: raw ONLY_ON_DEVICE without LanguageModel attempts cloud inference at the sink", async () => {
    const model = createLocalCoder(system, constraint, getAIClient(app));
    await expect(model.generateContent("Synthetic canary.")).rejects.toMatchObject({ code: AIErrorCode.ERROR });
    expect(CLOUD_SINK_BASE_URL).toBe("https://on-device-only.invalid");
    expect(fetchStub).toHaveBeenCalledTimes(1);
    for (const [url] of fetchStub.mock.calls) {
      expect(String(url)).toMatch(/^https:\/\/on-device-only\.invalid\//);
    }
  });

  it("passes English text IO, initial prompts and the nested constraint to Chrome", async () => {
    const sdk = stubDevice("available");
    const coder = prepareLocalCoder(system, format, () => getAIClient(app));
    const result = await runGuardedLocal(coder, "Deadlines.", localTestCall, fakeAudit());
    expect(result).toMatchObject({ text: answer, inferenceSource: InferenceSource.ON_DEVICE, latencyMs: expect.any(Number) });
    const io = [{ type: "text", languages: ["en"] }];
    expect(sdk.availability).toHaveBeenNthCalledWith(1, { expectedInputs: io, expectedOutputs: io });
    expect(sdk.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      expectedInputs: io, expectedOutputs: io,
      initialPrompts: [{ role: "system", content: [{ type: "text", value: system }] }],
    }));
    expect(sdk.prompt.mock.calls).toHaveLength(1);
    expect(sdk.prompt).toHaveBeenCalledWith(expect.any(Array), { responseConstraint: constraint });
    expect(constraint).toMatchObject({
      type: "object", required: ["a1"], properties: {
        a1: {
          propertyOrdering: ["evidence", "code", "confidence"],
          required: ["evidence", "code", "confidence"],
          properties: { code: { enum: ["WORKLOAD", "OTHER"] }, confidence: { enum: ["high", "medium", "low"] } },
        },
      },
    });
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it("preserves the compiled instruction and schema when a demo falls back to Firebase", async () => {
    const sdk = stubDevice("unavailable");
    fetchStub.mockResolvedValueOnce(Response.json({
      candidates: [{ content: { role: "model", parts: [{ text: answer }] }, finishReason: "STOP" }],
    }));
    const model = createDemoCoder(system, format, "gemini-3.5-flash-lite", getAIClient(app));
    expect((await runInference(model, "Synthetic answer.", { ...localTestCall, instance: "demoCoder" }, fakeAudit())).inferenceSource).toBe(InferenceSource.IN_CLOUD);
    expect(sdk.create).not.toHaveBeenCalled();
    expect(fetchStub).toHaveBeenCalledTimes(1);
    const [url, request] = fetchStub.mock.calls[0];
    expect(new URL(String(url)).hostname).toBe("firebasevertexai.googleapis.com");
    expect(String(url)).toMatch(/:generateContent$/);
    expect(JSON.parse(String(request?.body))).toMatchObject({
      systemInstruction: { parts: [{ text: system }] },
      generationConfig: { responseMimeType: "application/json", responseSchema: {
        properties: { a1: { properties: { code: { enum: ["WORKLOAD", "OTHER"] } } } },
      } },
    });
  });

  it("reports sources on both streamed chunks and the aggregated on-device result", async () => {
    const sdk = stubDevice("available");
    const coder = prepareLocalCoder(system, { kind: "text" }, () => getAIClient(app));
    const result = await runGuardedLocalStream(coder, "Say hello.", localTestCall, fakeAudit());
    expect(result).toMatchObject({ text: "Hello world", inferenceSource: InferenceSource.ON_DEVICE, validOutput: true });
    expect(result.chunkSources).toEqual([InferenceSource.ON_DEVICE, InferenceSource.ON_DEVICE]);
    expect(sdk.promptStreaming).toHaveBeenCalledTimes(1);
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it("reuses a ready model and rechecks the guard before a cached model can stream", async () => {
    const sdk = stubDevice("available");
    const getClient = vi.fn(() => getAIClient(app));
    const coder = prepareLocalCoder(system, format, getClient);
    expect(getClient).not.toHaveBeenCalled();
    await runGuardedLocal(coder, "Deadlines.", localTestCall, fakeAudit());
    await runGuardedLocal(coder, "Deadlines again.", localTestCall, fakeAudit());
    expect(getClient).toHaveBeenCalledTimes(1);
    expect(sdk.prompt).toHaveBeenCalledTimes(2);

    sdk.availability.mockResolvedValue("downloadable");
    await expect(runGuardedLocalStream(coder, "Say hello.", localTestCall, fakeAudit())).rejects.toMatchObject({
      name: "PrivacyGuardError", code: "device-not-ready",
    });
    expect(sdk.promptStreaming).not.toHaveBeenCalled();
    expect(fetchStub).not.toHaveBeenCalled();
  });
});

afterAll(() => deleteApp(app));

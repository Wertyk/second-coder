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
import * as instances from "../../src/infrastructure/ai/instances";
import { inferenceError } from "../../src/presentation/viewmodels/inferenceError";
import { fakeAudit } from "../fakes/ai";

const primary = "gemini-fixture-primary";
const fallback = "gemini-fixture-fallback";
const quota = (model: string, seconds = "57638s", status = 429) => new AIError(AIErrorCode.FETCH_ERROR, `Raw SDK text for ${model}`, {
  status, errorDetails: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: seconds }],
});
const settings = {
  ...defaults, teacher_model: primary, teacher_fallback_model: fallback, teacher_circuit_open_ms: 60_000,
  auditor_model: primary, auditor_fallback_model: fallback, demo_cloud_model: primary, writer_cloud_model: primary, cloud_last_resort_model: fallback,
};
const config = { get: () => settings, init: async () => ({ source: "default" as const, warnings: [] }) };
const codes = ["AA", "OTHER"].map(parseCodeId);
const instruction = markCodebook("Classify fictional answers.");
const specId = parseSyntheticId("s001");

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it.each([
  ["teacher", 429, "57638s", 57_638_000],
  ["auditor", 429, "57638s", 57_638_000],
  ["demo coder", 429, "57638s", 57_638_000],
  ["auditor", 503, "172800s", 86_400_000],
] as const)(
  "%s immediately falls back on HTTP %i, bypasses the primary until the capped retry-after, and fails fast if fallback exhausts quota",
  async (role, status, retryAfter, cooldownMs) => {
    vi.useFakeTimers();
    const audit = { ...fakeAudit(), clock: { now: Date.now } };
    const circuit = createCloudCircuit(audit.clock);
    const answer = { code: "AA", confidence: "high" };
    const valid = {
      teacher: { items: [{ specId, text: "A fictional answer." }] },
      auditor: { items: [{ id: "r1", ...answer }] },
      "demo coder": { a1: { ...answer, evidence: "fictional" } },
    };
    let fallbackExhausted = false;
    const sdk = vi.spyOn(instances, "getCloudModel").mockImplementation(({ model }) => ({
      generateContent: async () => {
        if (model === primary) throw quota(model, retryAfter, status);
        if (fallbackExhausted) throw quota(model);
        return { response: { inferenceSource: InferenceSource.IN_CLOUD, text: () => JSON.stringify(valid[role]) } };
      },
    } as unknown as GenerativeModel));
    const requestedModels = () => sdk.mock.calls.map(([target]) => target.model);
    const teacher = preflightTeacher(config, audit, circuit);
    const auditor = cloudAuditor(audit, circuit);
    const { demoCoder } = preflightCoders(config, audit, circuit);
    const run = () => {
      if (role === "teacher") return teacher.generate({ systemInstruction: instruction, userPrompt: instruction, specIds: [specId], repair: false });
      if (role === "auditor") return auditor.code({
        release: { projectId: "fixture", dataClass: "REAL_CONSENTED", rows: [{ id: "r1", text: "Fictional sample." as ConsentedText }] },
        codes, systemPrompt: instruction, codebookFields: [], settings, beforeAttempt: async () => {},
      });
      return demoCoder.code({ id: "v0", systemPrompt: instruction, codes },
        [{ idx: 0, rowId: "r1", text: markSynthetic("Fictional sample.") }]);
    };
    const start = Date.now();
    const first = vi.fn();
    void run().then(first, first);
    await vi.advanceTimersByTimeAsync(0);
    expect(requestedModels()).toEqual([primary, fallback]);
    expect(first).toHaveBeenCalledOnce();
    expect(first.mock.calls[0][0]).not.toBeInstanceOf(Error);
    expect(circuit.openUntil(primary)).toBe(start + cooldownMs);

    await vi.advanceTimersByTimeAsync(60_001);
    await run();
    expect(requestedModels()).toEqual([primary, fallback, fallback]);

    fallbackExhausted = true;
    const failed = vi.fn();
    void run().then(failed, failed);
    await vi.advanceTimersByTimeAsync(1);
    expect(requestedModels()).toEqual([primary, fallback, fallback, fallback]);
    expect(failed).toHaveBeenCalledWith(expect.objectContaining({
      name: "CloudChainExhaustedError", model: cooldownMs === 57_638_000 ? primary : fallback,
      retryAfterMs: Math.min(57_638_000, cooldownMs - 60_001),
    }));
    expect(inferenceError(failed.mock.calls[0][0], "Unexpected error")).toMatch(/quota.*~16 h/i);
    expect(await audit.ledger.list()).toMatchObject([
      { attempts: 2, model: fallback, status: "ok" },
      { attempts: 1, model: fallback, status: "ok" },
      { attempts: 1, model: fallback, status: "error", errorCode: "quota" },
    ]);
  },
);

it("fails the writer immediately when its single configured model sends a long quota hint", async () => {
  vi.useFakeTimers();
  const audit = fakeAudit();
  const stream = vi.fn().mockRejectedValue(quota(primary));
  vi.spyOn(instances, "getCloudModel").mockReturnValue({ generateContentStream: stream } as unknown as GenerativeModel);
  const done = vi.fn();
  void methodsWriter(audit).polish({
    projectId: "fixture", template: "Aggregate description." as AggregateText,
    style: "plain", settings: { ...settings, teacher_fallback_model: primary, cloud_last_resort_model: primary }, preserves: () => true,
  }).then(done, done);
  await vi.advanceTimersByTimeAsync(1);
  expect(stream).toHaveBeenCalledOnce();
  expect(done).toHaveBeenCalledWith(expect.objectContaining({ name: "CloudChainExhaustedError", model: primary, retryAfterMs: 57_638_000 }));
  expect(inferenceError(done.mock.calls[0][0], "Unexpected error")).toBe(
    "The cloud model’s quota is exhausted for now. Try again after ~16 h.",
  );
});

it("bounds a logical cloud call even while an online dispatch waits for a permit", async () => {
  vi.useFakeTimers();
  const audit = fakeAudit();
  const permit = vi.fn(async () => new Promise<void>(() => {}));
  const sdk = vi.spyOn(instances, "getCloudModel");
  const clockedConfig = { ...config, get: () => ({ ...settings, teacher_timeout_ms: 10, retry_max_attempts: 1 }) };
  const teacher = preflightTeacher(clockedConfig, { ...audit, acquireCloudPermit: permit });
  const done = vi.fn();
  void teacher.generate({ systemInstruction: instruction, userPrompt: instruction, specIds: [specId], repair: false }).then(done, done);
  await vi.advanceTimersByTimeAsync(19);
  expect(permit).toHaveBeenCalledOnce();
  expect(done).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(done).toHaveBeenCalledWith(expect.objectContaining({ name: "TimeoutError" }));
  expect(sdk).not.toHaveBeenCalled();
  expect(await audit.ledger.list()).toMatchObject([{ attempts: 0, status: "error", errorCode: "timeout" }]);
});

it("extends an open circuit when a concurrent primary attempt reports a longer quota reset", () => {
  let now = 0;
  const circuit = createCloudCircuit({ now: () => now });
  const openMs = 60_000;
  const first = circuit.start(primary, openMs)!;
  const second = circuit.start(primary, openMs)!;
  first.settle("degraded");
  now = 1_000;
  second.settle("degraded", 57_638_000);
  expect(circuit.openUntil(primary)).toBe(57_639_000);
  now = 60_000;
  expect(circuit.start(primary, openMs)).toBeUndefined();
  now = 57_639_000;
  const probe = circuit.start(primary, openMs);
  expect(probe?.route).toBe("probe");
  expect(circuit.start(primary, openMs)).toBeUndefined();
  probe?.settle("responded");
  expect(circuit.start(primary, openMs)?.route).toBe("primary");
});

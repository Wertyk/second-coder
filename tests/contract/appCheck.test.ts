// @vitest-environment happy-dom
import { deleteApp, getApp } from "firebase/app";
import { AIErrorCode, InferenceSource } from "firebase/ai";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { AppCheckAttestationError } from "../../src/application/ports/inferenceErrors";
import { cloudTestCall, fakeAudit } from "../fakes/ai";

let limitedTokenCount = 0;
const sentTokens: (string | null)[] = [];
let rejectExchange = false;
let rejectInference: "permission" | "attestation" | undefined;

beforeAll(() => {
  vi.stubEnv("VITE_FIREBASE_API_KEY", "fixture-key");
  vi.stubEnv("VITE_FIREBASE_AUTH_DOMAIN", "fixture.example");
  vi.stubEnv("VITE_FIREBASE_PROJECT_ID", "fixture-app");
  vi.stubEnv("VITE_FIREBASE_MESSAGING_SENDER_ID", "1234");
  vi.stubEnv("VITE_FIREBASE_APP_ID", "fixture-app-id");
  vi.stubEnv("VITE_RECAPTCHA_ENTERPRISE_SITE_KEY", "fixture-site-key");
  vi.stubEnv("VITE_APPCHECK_DEBUG_TOKEN", "fixture-debug-value");
  vi.stubGlobal("grecaptcha", { enterprise: { ready: (callback: () => void) => callback(), render: vi.fn() } });
  vi.spyOn(console, "log").mockImplementation(() => {});

  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === "content-firebaseappcheck.googleapis.com" && url.pathname.endsWith(":exchangeDebugToken")) {
      const request = JSON.parse(String(init?.body));
      expect(request.debug_token).toBe("fixture-debug-value");
      if (rejectExchange && request.limited_use === true) return new Response(null, { status: 403 });
      const token = request.limited_use === true ? `limited-fixture-${++limitedTokenCount}` : "refresh-fixture";
      return Response.json({ token, ttl: "3600s" });
    }
    if (url.hostname === "firebasevertexai.googleapis.com" && url.pathname.endsWith(":generateContent")) {
      sentTokens.push(new Headers(init?.headers).get("X-Firebase-AppCheck"));
      if (rejectInference) return Response.json({ error: {
        message: "Raw fixture denial",
        ...(rejectInference === "attestation" && { details: [{ reason: "APP_CHECK_TOKEN_INVALID" }] }),
      } }, { status: 403 });
      return Response.json({
        candidates: [{ content: { role: "model", parts: [{ text: "Hello" }] }, finishReason: "STOP" }],
      });
    }
    throw new Error(`Unexpected endpoint in contract test: ${url.hostname}`);
  });
  vi.stubGlobal("fetch", fetch);
});

afterAll(async () => {
  await deleteApp(getApp());
  delete self.FIREBASE_APPCHECK_DEBUG_TOKEN;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("initializes App Check before AI and sends a limited-use token with each cloud request", async () => {
  const { createCloudModel } = await import("../../src/infrastructure/ai/instances");
  const { runInference } = await import("../../src/infrastructure/ai/invoke");
  const model = createCloudModel("gemini-3.5-flash-lite", "Greet the user.", { kind: "text" });
  for (let i = 0; i < 2; i++) {
    await expect(runInference(model, "Hello.", cloudTestCall, fakeAudit())).resolves.toMatchObject({
      text: "Hello", validOutput: true, inferenceSource: InferenceSource.IN_CLOUD,
    });
  }
  expect(limitedTokenCount).toBe(2);
  expect(sentTokens).toEqual(["limited-fixture-1", "limited-fixture-2"]);
});

it("distinguishes an App Check exchange rejection from an AI Logic 403", async () => {
  const { createCloudModel } = await import("../../src/infrastructure/ai/instances");
  const { runInference } = await import("../../src/infrastructure/ai/invoke");
  const model = createCloudModel("gemini-3.5-flash-lite", "Greet the user.", { kind: "text" });
  const { appCheckDiagnostics } = await import("../../src/infrastructure/firebase/appCheckDiagnostics");
  const recordCloudFailure = vi.fn();
  const audit = { ...fakeAudit(), recordCloudFailure };
  const initialRequests = sentTokens.length;
  try {
    rejectExchange = true;
    await expect(runInference(model, "Hello.", cloudTestCall, audit)).rejects.toMatchObject({
      name: AppCheckAttestationError.name,
      attestationCode: "appCheck/fetch-status-error",
      message: "App Check could not verify this browser.",
    });
    expect(appCheckDiagnostics.state()).toMatchObject({
      provider: "debug",
      exchanges: { "limited-use": { kind: "failed", code: "appCheck/fetch-status-error", at: expect.any(Number) } },
      lastFailure: { exchange: "limited-use", code: "appCheck/fetch-status-error" },
    });
    expect(recordCloudFailure).not.toHaveBeenCalled();
    expect(sentTokens).toHaveLength(initialRequests);

    rejectExchange = false;
    rejectInference = "permission";
    await expect(runInference(model, "Hello.", cloudTestCall, audit)).rejects.toMatchObject({
      code: AIErrorCode.FETCH_ERROR,
      customErrorData: { status: 403 },
    });
    expect(sentTokens).toHaveLength(initialRequests + 1);
    expect(recordCloudFailure).toHaveBeenLastCalledWith(expect.objectContaining({ status: 403, accessDenial: "model" }));
    expect(appCheckDiagnostics.state()).toMatchObject({
      exchanges: { "limited-use": { kind: "ok", at: expect.any(Number) } },
      lastFailure: { exchange: "limited-use", code: "appCheck/fetch-status-error" },
    });

    rejectInference = "attestation";
    await expect(runInference(model, "Hello.", cloudTestCall, audit)).rejects.toMatchObject({
      name: AppCheckAttestationError.name, attestationCode: "appCheck/request-rejected",
    });
    expect(recordCloudFailure).toHaveBeenLastCalledWith(expect.objectContaining({ status: 403, accessDenial: "app-check" }));
    expect(appCheckDiagnostics.state()).toMatchObject({ exchanges: { "limited-use": { kind: "ok" } } });
  } finally {
    rejectExchange = false;
    rejectInference = undefined;
  }
});

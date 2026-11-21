// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let firebase: typeof import("firebase/app");
const fetchStub = vi.fn<typeof fetch>();
const recaptchaScripts: HTMLScriptElement[] = [];

beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv("VITE_FIREBASE_API_KEY", "fixture-key");
  vi.stubEnv("VITE_FIREBASE_AUTH_DOMAIN", "fixture.example");
  vi.stubEnv("VITE_FIREBASE_PROJECT_ID", "fixture-app");
  vi.stubEnv("VITE_FIREBASE_MESSAGING_SENDER_ID", "1234");
  vi.stubEnv("VITE_FIREBASE_APP_ID", "fixture-app-id");
  vi.stubEnv("VITE_RECAPTCHA_ENTERPRISE_SITE_KEY", "fixture-site-key");
  vi.stubEnv("VITE_APPCHECK_DEBUG_TOKEN", "fixture-debug-value");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(console, "log").mockImplementation(() => {});

  fetchStub.mockReset();
  fetchStub.mockImplementation(async input => {
    if (new URL(String(input)).pathname.endsWith(":exchangeDebugToken")) {
      return Response.json({ token: "fixture-app-check", ttl: "3600s" });
    }
    throw new Error("Unexpected network endpoint in the cold-start contract.");
  });
  vi.stubGlobal("fetch", fetchStub);

  recaptchaScripts.length = 0;
  const appendChild = document.head.appendChild.bind(document.head);
  vi.spyOn(document.head, "appendChild").mockImplementation(node => {
    if (node instanceof HTMLScriptElement && node.src.includes("/recaptcha/")) {
      recaptchaScripts.push(node);
      return node;
    }
    return appendChild(node);
  });

  firebase = await import("firebase/app");
  const { firebaseStatus } = await import("../../src/infrastructure/firebase/app");
  expect(firebaseStatus.configured).toBe(true);
  expect(firebase.getApps()).toHaveLength(0);
});

afterEach(async () => {
  await Promise.all(firebase.getApps().map(app => firebase.deleteApp(app)));
  document.querySelectorAll('[id^="fire_app_check_"]').forEach(node => node.remove());
  delete self.FIREBASE_APPCHECK_DEBUG_TOKEN;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function expectColdStartUntouched() {
  // Let background App Check work settle if the model was created prematurely.
  await new Promise(resolve => setTimeout(resolve, 0));
  expect({
    fetches: fetchStub.mock.calls.length,
    scripts: recaptchaScripts.length,
    firebaseApps: firebase.getApps().map(app => app.name),
    appCheckDebugEnabled: self.FIREBASE_APPCHECK_DEBUG_TOKEN !== undefined,
    appCheckWidgets: document.querySelectorAll('[id^="fire_app_check_"]').length,
  }).toEqual({
    fetches: 0, scripts: 0, firebaseApps: [], appCheckDebugEnabled: false, appCheckWidgets: 0,
  });
}

describe.each([
  ["absent", "no-prompt-api"],
  ["downloadable", "device-not-ready"],
] as const)("cold start with Nano %s", (device, code) => {
  beforeEach(() => {
    if (device === "downloadable") {
      vi.stubGlobal("LanguageModel", { availability: async () => "downloadable" });
    } else {
      expect("LanguageModel" in globalThis).toBe(false);
    }
  });

  it.each(["On-device hello", "On-device stream"])("%s refuses before Firebase or App Check starts", async label => {
    const { Component } = await import("../../src/dev/spike/SpikePage");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => { root.render(createElement(Component)); });
      const button = [...container.querySelectorAll("button")].find(node => node.textContent === label);
      expect(button?.disabled).toBe(false);
      await act(async () => { button?.click(); });
      await vi.waitFor(async () => {
        await act(async () => {});
        expect(container.querySelector('[role="alert"]')?.textContent).toContain(code);
      });
      await expectColdStartUntouched();
    } finally {
      await act(async () => { root.unmount(); });
      container.remove();
    }
  });

  it("evaluation cache misses refuse before Firebase or App Check starts", async () => {
    const { evaluate } = await import("../../src/dev/spike/evaluate");
    const onCall = vi.fn();
    await evaluate([{
      id: "v001", codebookHash: "fixture", text: "Deadlines.", code: "WORKLOAD", kind: "typical",
      split: "val", origin: "gen", rationale: "",
    }], { systemPrompt: "Assign a code.", batchSize: 1, mode: "enum" }, onCall);
    expect(onCall).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      error: expect.objectContaining({ code }),
    }));
    await expectColdStartUntouched();
  });
});

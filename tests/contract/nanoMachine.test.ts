// @vitest-environment happy-dom
import { getApps } from "firebase/app";
import { afterEach, expect, it, vi } from "vitest";
import { createNanoMachine } from "../../src/infrastructure/ai/device/nanoMachine";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each([
  [undefined, "unsupported"], ["unavailable", "unavailable"], ["downloadable", "downloadable"],
  ["downloading", "downloading"], ["available", "ready"],
])("maps Prompt API availability %s to %s without starting Firebase", async (status, kind) => {
  const availability = vi.fn().mockResolvedValue(status);
  if (status !== undefined) vi.stubGlobal("LanguageModel", { availability });
  const startDownload = vi.fn();
  const machine = createNanoMachine(startDownload);
  expect(machine.state().kind).toBe("checking");
  expect(await machine.check()).toMatchObject({ kind });
  if (status !== undefined) expect(availability).toHaveBeenCalledWith({
    expectedInputs: [{ type: "text", languages: ["en"] }],
    expectedOutputs: [{ type: "text", languages: ["en"] }],
  });
  expect(startDownload).not.toHaveBeenCalled();
  expect(getApps()).toEqual([]);
  machine.dispose();
});

it("starts synchronously, shares the active download and reports progress until ready", async () => {
  const availability = vi.fn().mockResolvedValue("downloadable");
  vi.stubGlobal("LanguageModel", { availability });
  let complete!: () => void;
  const pending = new Promise<void>(resolve => { complete = resolve; });
  let report: (value: number) => void = () => {};
  const start = vi.fn((progress: (value: number) => void) => {
    report = progress;
    return pending;
  });
  const machine = createNanoMachine(start);
  const update = vi.fn();
  const unsubscribe = machine.subscribe(update);
  try {
    await machine.check();
    const downloading = machine.requestDownload();
    expect(start).toHaveBeenCalledTimes(1);
    expect(machine.requestDownload()).toBe(downloading);
    report(0.37);
    report(0.2);
    expect(machine.state()).toEqual({ kind: "downloading", progress: 0.37 });
    availability.mockResolvedValue("available");
    complete();
    await downloading;
    expect(machine.state()).toEqual({ kind: "ready", warm: false });
    expect(update).toHaveBeenCalled();
  } finally {
    unsubscribe();
    machine.dispose();
  }
});

it("observes external downloads on visibility changes and on a five-second poll", async () => {
  vi.useFakeTimers();
  const availability = vi.fn().mockResolvedValue("downloadable");
  vi.stubGlobal("LanguageModel", { availability });
  const machine = createNanoMachine(vi.fn());
  try {
    await machine.check();
    availability.mockResolvedValue("downloading");
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(machine.state()).toMatchObject({ kind: "downloading" });
    availability.mockResolvedValue("available");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(machine.state().kind).toBe("ready");
  } finally {
    machine.dispose();
  }
});

it.each([
  [new Error("raw SDK error"), "nano/download-failed", "Check your connection"],
  [new DOMException("raw SDK error", "QuotaExceededError"), "nano/insufficient-disk", "Free disk space"],
  [new DOMException("raw SDK error", "NotSupportedError"), "nano/unsupported", "Check Chrome and model support"],
])("publishes safe Nano download guidance for %s", async (error, code, action) => {
  vi.stubGlobal("LanguageModel", { availability: async () => "downloadable" });
  const machine = createNanoMachine(() => { throw error; });
  try {
    await machine.check();
    await machine.requestDownload();
    expect(machine.state()).toMatchObject({ kind: "error", code, message: expect.stringContaining(action) });
    expect(machine.diagnostics?.()).toMatchObject({ availability: "downloadable", lastError: { code } });
    expect(JSON.stringify(machine.state())).not.toContain("raw SDK error");
  } finally {
    machine.dispose();
  }
});

it("passes Chrome download progress through the Firebase SDK after the explicit request", async () => {
  const { deleteApp } = await import("firebase/app");
  for (const key of ["API_KEY", "AUTH_DOMAIN", "PROJECT_ID", "MESSAGING_SENDER_ID", "APP_ID"]) {
    vi.stubEnv(`VITE_FIREBASE_${key}`, "fixture");
  }
  vi.stubEnv("VITE_RECAPTCHA_ENTERPRISE_SITE_KEY", "fixture");
  vi.stubEnv("VITE_APPCHECK_DEBUG_TOKEN", "fixture");
  vi.stubGlobal("grecaptcha", { enterprise: { ready: (callback: () => void) => callback(), render: vi.fn() } });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ token: "fixture", ttl: "3600s" })));
  vi.spyOn(console, "log").mockImplementation(() => {});
  const availability = vi.fn().mockResolvedValue("downloadable");
  let complete!: () => void;
  const installed = new Promise<void>(resolve => { complete = resolve; });
  const create = vi.fn(async ({ monitor }: { monitor: (target: EventTarget) => void }) => {
    const target = new EventTarget();
    monitor(target);
    target.dispatchEvent(new ProgressEvent("downloadprogress", { loaded: 0.6, total: 1 }));
    await installed;
    availability.mockResolvedValue("available");
  });
  vi.stubGlobal("LanguageModel", { availability, create });

  const machine = createNanoMachine();
  try {
    expect(await machine.check()).toEqual({ kind: "downloadable" });
    expect(getApps()).toEqual([]);
    expect(create).not.toHaveBeenCalled();

    const download = machine.requestDownload();
    await vi.waitFor(() => expect(machine.state()).toEqual({ kind: "downloading", progress: 0.6 }));
    expect(create).toHaveBeenCalledOnce();
    complete();
    await download;
    expect(machine.state()).toEqual({ kind: "ready", warm: false });
  } finally {
    complete();
    machine.dispose();
    await Promise.all(getApps().map(app => deleteApp(app)));
    delete self.FIREBASE_APPCHECK_DEBUG_TOKEN;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  }
});

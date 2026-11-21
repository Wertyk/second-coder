import type { FirebaseApp } from "firebase/app";
import type { ConfigUpdateObserver, RemoteConfig } from "firebase/remote-config";
import { afterEach, expect, it, vi } from "vitest";
import { defaults } from "../../src/application/config/defaults";
import { createRemoteConfigPort } from "../../src/infrastructure/firebase/remoteConfig";

const app: FirebaseApp = { name: "fixture", options: {}, automaticDataCollectionEnabled: false };

function fixture(cached: Record<string, string> = {}) {
  const config: RemoteConfig = {
    app,
    settings: { fetchTimeoutMillis: 60_000, minimumFetchIntervalMillis: 43_200_000 },
    defaultConfig: {},
    fetchTimeMillis: -1,
    lastFetchStatus: "no-fetch-yet",
  };
  let observer: ConfigUpdateObserver | undefined;
  const sdk = {
    getRemoteConfig: vi.fn(() => config),
    ensureInitialized: vi.fn(async () => {}),
    fetchAndActivate: vi.fn(async () => false),
    activate: vi.fn(async () => true),
    onConfigUpdate: vi.fn((_: RemoteConfig, next: ConfigUpdateObserver) => {
      observer = next;
      return () => { observer = undefined; };
    }),
    getValue: vi.fn((_: RemoteConfig, key: string) => ({
      asString: () => cached[key] ?? "",
      asNumber: () => Number(cached[key]),
      asBoolean: () => cached[key] === "true",
      getSource: () => (Object.hasOwn(cached, key) ? "remote" : "default") as "remote" | "default",
    })),
  };
  return { config, sdk,
    update() { observer?.next({ getUpdatedKeys: () => new Set(Object.keys(cached)) }); },
    fail: () => observer?.error?.(Object.assign(new Error("raw fixture stream error"), { code: "remote-config/stream-error" })),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const featuresOff = (values: object) => Object.fromEntries(Object.entries(values)
  .map(([key, value]) => [key, key === "feature_cloud_requires_sign_in" || (!key.startsWith("feature_") && value)]));

it("requires judge sign-in until the Remote Config access override is confirmed", async () => {
  const { sdk } = fixture({ feature_cloud_requires_sign_in: "false" });
  sdk.fetchAndActivate.mockResolvedValue(true);
  const port = createRemoteConfigPort(app, sdk);
  expect(port.get().feature_cloud_requires_sign_in).toBe(true);
  await port.init();
  expect(port.get().feature_cloud_requires_sign_in).toBe(false);
});

it("returns typed defaults with every kill switch off while no configuration is confirmed", async () => {
  vi.stubEnv("DEV", false);
  const { config, sdk } = fixture();
  sdk.fetchAndActivate.mockRejectedValue(new Error("offline"));
  const port = createRemoteConfigPort(app, sdk);

  // Fail closed from the first read: an unconfirmed configuration never enables a feature.
  expect(port.get()).toEqual(featuresOff(defaults));
  await expect(port.init()).resolves.toMatchObject({ source: "default" });
  expect(port.get()).toEqual(featuresOff(defaults));
  expect(sdk.getRemoteConfig).toHaveBeenCalledWith(app);
  expect(config.defaultConfig).toEqual(defaults);
  expect(config.settings.minimumFetchIntervalMillis).toBe(3_600_000);
});

it("uses activated overrides, clamps out-of-range values and replaces invalid values", async () => {
  vi.stubEnv("DEV", true);
  const remote = { teacher_model: "gemini-4-test", route_min_accuracy: "0.95",
    nano_concurrency: "9", coder_batch_size: "20", feature_writer_enabled: "false", token_safety: "broken" };
  const cached = {};
  const { config, sdk } = fixture(cached);
  sdk.fetchAndActivate.mockImplementation(async () => {
    Object.assign(cached, remote);
    return true;
  });
  const port = createRemoteConfigPort(app, sdk);

  await expect(port.init()).resolves.toMatchObject({
    source: "remote",
    warnings: expect.arrayContaining([expect.stringContaining("token_safety")]),
  });
  expect(port.get()).toEqual({
    ...defaults,
    teacher_model: "gemini-4-test",
    route_min_accuracy: 0.95,
    coder_batch_size: 8,
    feature_writer_enabled: false,
  });
  expect(config.settings.minimumFetchIntervalMillis).toBe(10_000);
  expect(new Set(sdk.getValue.mock.calls.map(([, key]) => key))).toEqual(new Set(Object.keys(defaults)));
});

it.each([true, false])("preserves the cached config when activation returns false or fails (%s)", async fails => {
  const cached = {};
  const { sdk } = fixture(cached);
  sdk.ensureInitialized.mockImplementation(async () => {
    Object.assign(cached, { compile_patience: "4" });
  });
  if (fails) sdk.fetchAndActivate.mockRejectedValue(new Error("offline"));
  const port = createRemoteConfigPort(app, sdk);

  await expect(port.init()).resolves.toMatchObject({ source: "cached" });
  expect(port.get().compile_patience).toBe(4);
});

it("returns cached values at the three-second deadline and applies a late fetch", async () => {
  vi.useFakeTimers();
  const cached = { coder_batch_size: "6" };
  const { sdk } = fixture(cached);
  let finishActivation!: (activated: boolean) => void;
  const activation = new Promise<boolean>(resolve => { finishActivation = resolve; });
  sdk.fetchAndActivate.mockReturnValue(activation);
  const port = createRemoteConfigPort(app, sdk);
  const first = port.init();
  expect(port.init()).toBe(first);

  await vi.advanceTimersByTimeAsync(3000);
  await expect(first).resolves.toMatchObject({
    source: "cached",
    warnings: expect.arrayContaining([expect.stringContaining("3 seconds")]),
  });
  cached.coder_batch_size = "8";
  finishActivation(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(port.get().coder_batch_size).toBe(8);
});

it("returns defaults at the deadline and subscribes once the Firebase app arrives", async () => {
  vi.useFakeTimers();
  const values = { teacher_model: "gemini-fixture-fetched" };
  const { sdk, update, fail } = fixture(values);
  sdk.fetchAndActivate.mockResolvedValue(true);
  let resolveApp!: (value: FirebaseApp) => void;
  const port = createRemoteConfigPort(() => new Promise(resolve => { resolveApp = resolve; }), sdk);
  const observed = vi.fn();
  port.subscribe(observed);
  const first = port.init();

  await vi.advanceTimersByTimeAsync(3000);
  await expect(first).resolves.toMatchObject({
    source: "default", fetch: { status: "timeout" }, realtime: { status: "connecting" },
  });
  // The client has not loaded, so nothing is confirmed: every kill switch stays off.
  expect(port.get()).toEqual(featuresOff(defaults));
  expect(sdk.onConfigUpdate).not.toHaveBeenCalled();

  resolveApp(app);
  await vi.advanceTimersByTimeAsync(0);
  expect(port.get().teacher_model).toBe("gemini-fixture-fetched");
  // A confirmed remote snapshot restores the configured switches.
  expect(port.get().feature_auditor_enabled).toBe(true);
  expect(sdk.onConfigUpdate).toHaveBeenCalledOnce();
  expect(observed.mock.lastCall?.[0]).toMatchObject({
    source: "remote", fetch: { status: "ok" }, realtime: { status: "connecting" },
  });
  Object.assign(values, { teacher_model: "gemini-fixture-live", feature_writer_enabled: "false" });
  update();
  await vi.advanceTimersByTimeAsync(0);
  expect(port.get()).toMatchObject({ teacher_model: "gemini-fixture-live", feature_writer_enabled: false });
  expect(observed.mock.lastCall?.[0].realtime).toMatchObject({ status: "connected", lastUpdateAt: expect.any(Number) });
  fail();
  expect(observed.mock.lastCall?.[0].realtime.status).toBe("fallback-polling");
});

it("retries initialization failures with capped backoff before establishing the subscription", async () => {
  vi.useFakeTimers();
  const { sdk } = fixture();
  const getApp = vi.fn<() => Promise<FirebaseApp>>().mockRejectedValue(new Error("private startup error"));
  const port = createRemoteConfigPort(getApp, sdk);
  const observed = vi.fn();
  port.subscribe(observed);
  const first = port.init();
  await vi.advanceTimersByTimeAsync(0);
  await expect(first).resolves.toMatchObject({
    source: "default", fetch: { status: "failed" }, realtime: { status: "connecting" },
  });
  expect(JSON.stringify(observed.mock.calls)).not.toContain("private startup error");
  const delays = [1000, 2000, 4000, 8000, 16000, 30000, 30000];
  for (const [index, delay] of delays.entries()) {
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(getApp).toHaveBeenCalledTimes(index + 1);
    if (index === delays.length - 1) getApp.mockResolvedValue(app);
    await vi.advanceTimersByTimeAsync(1);
    expect(getApp).toHaveBeenCalledTimes(index + 2);
  }
  expect(sdk.onConfigUpdate).toHaveBeenCalledOnce();
  expect(observed.mock.lastCall?.[0]).toMatchObject({ fetch: { status: "ok" }, realtime: { status: "connecting" } });
});

it("recovers through fetch after the SDK memoizes a rejected cache read", async () => {
  vi.useFakeTimers();
  const values: Record<string, string> = {};
  const { sdk, update } = fixture(values);
  let storageAvailable = false;
  let initialization: Promise<void> | undefined;
  sdk.ensureInitialized.mockImplementation(() => initialization ??= Promise.reject(
    Object.assign(new Error("private cache read error"), { code: "remoteconfig/storage-get" }),
  ));
  sdk.fetchAndActivate.mockImplementation(async () => {
    if (!storageAvailable) throw Object.assign(new Error("private fetch storage error"), { code: "remoteconfig/storage-get" });
    values.teacher_model = "gemini-fixture-recovered";
    return true;
  });
  const port = createRemoteConfigPort(app, sdk);
  const observed = vi.fn();
  port.subscribe(observed);
  await expect(port.init()).resolves.toMatchObject({ fetch: { status: "failed" }, realtime: { status: "connecting" } });
  // While the active configuration cannot be verified, every feature kill switch stays off.
  expect(port.get()).toEqual({ ...defaults, feature_writer_enabled: false, feature_auditor_enabled: false });
  expect(port.get().feature_cloud_requires_sign_in).toBe(true);
  expect(sdk.onConfigUpdate).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  expect(sdk.fetchAndActivate).toHaveBeenCalledOnce();
  expect(sdk.onConfigUpdate).not.toHaveBeenCalled();

  storageAvailable = true;
  await vi.advanceTimersByTimeAsync(1999);
  expect(sdk.fetchAndActivate).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(sdk.ensureInitialized).toHaveBeenCalledOnce();
  expect(sdk.getRemoteConfig).toHaveBeenCalledOnce();
  expect(sdk.fetchAndActivate).toHaveBeenCalledTimes(2);
  expect(sdk.onConfigUpdate).toHaveBeenCalledOnce();
  expect(port.get().teacher_model).toBe("gemini-fixture-recovered");

  values.teacher_model = "gemini-fixture-live-after-recovery";
  update();
  await vi.advanceTimersByTimeAsync(0);
  expect(port.get().teacher_model).toBe("gemini-fixture-live-after-recovery");
  expect(observed.mock.lastCall?.[0]).toMatchObject({ fetch: { status: "ok" }, realtime: { status: "connected" } });
  expect(JSON.stringify(observed.mock.calls)).not.toContain("private");
});

it.each(["saved copy", "unavailable storage"] as const)("recovers an unchanged template after failed cache hydration (%s)", async backup => {
  vi.useFakeTimers();
  vi.stubEnv("DEV", true);
  const record = new Map<string, string>();
  const storage = {
    getItem: vi.fn((key: string) => record.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { record.set(key, value); }),
    removeItem: vi.fn((key: string) => { record.delete(key); }),
  };
  vi.stubGlobal("localStorage", storage);
  const overrides = { teacher_model: "gemini-fixture-unchanged", feature_writer_enabled: "false", feature_auditor_enabled: "false" };
  const firstValues = {};
  const first = fixture(firstValues);
  first.sdk.fetchAndActivate.mockImplementation(async () => {
    Object.assign(firstValues, overrides);
    first.config.fetchTimeMillis = 1000;
    return true;
  });
  const beforeReload = createRemoteConfigPort(app, first.sdk);
  await beforeReload.init();
  expect(beforeReload.get()).toMatchObject({ ...overrides, feature_writer_enabled: false, feature_auditor_enabled: false });
  if (backup === "unavailable storage") storage.getItem.mockImplementation(() => { throw new Error("private storage error"); });

  const next = fixture();
  next.config.fetchTimeMillis = 1000;
  const rejected = Promise.reject(Object.assign(new Error("private active_config read failure"), { code: "remoteconfig/storage-get" }));
  next.sdk.ensureInitialized.mockReturnValue(rejected);
  // A matching ETag leaves the SDK's new in-memory cache empty.
  const inTab = createRemoteConfigPort(app, { ...next.sdk, onConfigUpdate: undefined });
  const observed = vi.fn();
  inTab.subscribe(observed);
  await inTab.init();
  if (backup === "saved copy") {
    expect(inTab.get()).toMatchObject({ ...overrides, feature_writer_enabled: false, feature_auditor_enabled: false });
  }
  for (const wait of [1_000, 10_000]) {
    await vi.advanceTimersByTimeAsync(wait);
    if (backup === "saved copy") {
      expect(inTab.get()).toMatchObject({ ...overrides, feature_writer_enabled: false, feature_auditor_enabled: false });
      expect(observed.mock.lastCall?.[0]).toMatchObject({ source: "cached", fetch: { status: "ok" } });
      expect(observed.mock.lastCall?.[0].cacheErrorCode).toBeUndefined();
    } else {
      expect(inTab.get()).toEqual({ ...defaults, feature_writer_enabled: false, feature_auditor_enabled: false });
      expect(observed.mock.lastCall?.[0]).toMatchObject({
        source: "default", fetch: { usingDefaults: true }, cacheErrorCode: "remote-config/cache-unavailable",
      });
    }
  }
  expect(next.sdk.ensureInitialized).toHaveBeenCalledOnce();
  expect(next.sdk.fetchAndActivate).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(observed.mock.calls)).not.toContain("private");
});

it.each(["remove", "tombstone", "storage unavailable"] as const)("rejects an older backup after a failed replacement (%s)", async invalidation => {
  vi.useFakeTimers();
  const record = new Map<string, string>();
  const storage = {
    getItem: vi.fn((key: string) => record.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { record.set(key, value); }),
    removeItem: vi.fn((key: string) => { record.delete(key); }),
  };
  vi.stubGlobal("localStorage", storage);
  const values = { teacher_model: "gemini-fixture-obsolete", feature_writer_enabled: "true" };
  const current = fixture(values);
  current.config.fetchTimeMillis = 1000;
  current.sdk.fetchAndActivate.mockResolvedValueOnce(true);
  const port = createRemoteConfigPort(app, current.sdk);
  await port.init();
  expect(port.get().feature_writer_enabled).toBe(true);
  expect(record.size).toBe(1);

  const failCopy = () => { throw new Error("private backup write error"); };
  storage.setItem.mockImplementationOnce(failCopy);
  if (invalidation !== "remove") storage.removeItem.mockImplementationOnce(failCopy);
  if (invalidation === "storage unavailable") storage.setItem.mockImplementationOnce(failCopy);
  Object.assign(values, { teacher_model: "gemini-fixture-current", feature_writer_enabled: "false" });
  current.config.fetchTimeMillis = 2000;
  current.update();
  await vi.advanceTimersByTimeAsync(0);
  expect(port.get().feature_writer_enabled).toBe(false);
  expect(storage.removeItem).toHaveBeenCalledOnce();
  if (invalidation === "remove") expect(record.size).toBe(0);
  if (invalidation === "tombstone") expect([...record.values()]).toEqual(["null"]);

  const next = fixture();
  next.config.fetchTimeMillis = 2000;
  next.sdk.ensureInitialized.mockRejectedValueOnce(Object.assign(new Error("private active_config read error"), { code: "remoteconfig/storage-get" }));
  // A new document has no access to the previous document's in-memory invalidation.
  vi.resetModules();
  const { createRemoteConfigPort: createReloadedPort } = await import("../../src/infrastructure/firebase/remoteConfig");
  const reloaded = createReloadedPort(app, next.sdk);
  const observed = vi.fn();
  reloaded.subscribe(observed);
  await reloaded.init();
  expect(reloaded.get()).toEqual({ ...defaults, feature_writer_enabled: false, feature_auditor_enabled: false });
  await vi.advanceTimersByTimeAsync(1000);
  expect(reloaded.get()).toEqual({ ...defaults, feature_writer_enabled: false, feature_auditor_enabled: false });
  expect(observed.mock.lastCall?.[0]).toMatchObject({
    source: "default", fetch: { status: "ok", usingDefaults: true }, cacheErrorCode: "remote-config/cache-unavailable",
  });
});

it("activates streamed values, publishes a new snapshot, and retains the last valid override", async () => {
  const values = { teacher_model: "gemini-fixture-first", coder_batch_size: "5" };
  const { sdk, update } = fixture(values);
  const port = createRemoteConfigPort(app, sdk);
  const observed = vi.fn();
  port.subscribe(observed);
  await port.init();
  const started = port.get();
  values.teacher_model = "gemini-fixture-next";
  values.coder_batch_size = "99";
  update();
  await vi.waitFor(() => expect(port.get().teacher_model).toBe("gemini-fixture-next"));
  expect(sdk.activate).toHaveBeenCalledOnce();
  expect(port.get().coder_batch_size).toBe(8);
  expect(started.teacher_model).toBe("gemini-fixture-first");
  expect(observed).toHaveBeenLastCalledWith(expect.objectContaining({
    realtime: { status: "connected", lastUpdateAt: expect.any(Number) },
  }));
  values.teacher_model = "bad raw model value";
  update();
  await vi.waitFor(() => expect(observed.mock.lastCall?.[0].warnings).toContain("teacher_model is invalid. Keeping the previous value."));
  expect(port.get().teacher_model).toBe("gemini-fixture-next");
  expect(JSON.stringify(observed.mock.calls)).not.toContain("bad raw model value");
});

it("polls at the existing interval when the realtime observer fails", async () => {
  vi.useFakeTimers();
  vi.stubEnv("DEV", true);
  const values = { teacher_model: "gemini-fixture-first" };
  const { sdk, fail } = fixture(values);
  const port = createRemoteConfigPort(app, sdk);
  const observed = vi.fn();
  port.subscribe(observed);
  await port.init();
  fail();
  expect(observed.mock.lastCall?.[0].realtime).toMatchObject({ status: "fallback-polling" });
  values.teacher_model = "gemini-fixture-polled";
  sdk.fetchAndActivate.mockResolvedValue(true);
  await vi.advanceTimersByTimeAsync(9_999);
  expect(sdk.fetchAndActivate).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(sdk.fetchAndActivate).toHaveBeenCalledTimes(2);
  expect(port.get().teacher_model).toBe("gemini-fixture-polled");
  expect(JSON.stringify(observed.mock.calls)).not.toContain("raw fixture");
});

it("publishes each poll result and only advances the update time for an activated change", async () => {
  vi.useFakeTimers();
  vi.stubEnv("DEV", true);
  const values = { teacher_model: "gemini-fixture-cached" };
  const { sdk, config } = fixture(values);
  sdk.fetchAndActivate
    .mockRejectedValueOnce(new Error("private startup fetch failure"))
    .mockResolvedValueOnce(false)
    .mockRejectedValueOnce(Object.assign(new Error("private network failure"), { code: "remoteconfig/fetch-client-network" }))
    .mockImplementationOnce(async () => {
      values.teacher_model = "gemini-fixture-changed";
      return true;
    })
    .mockRejectedValueOnce(Object.assign(new Error("private response failure"), { code: "remoteconfig/fetch-status" }));
  const port = createRemoteConfigPort(app, { ...sdk, onConfigUpdate: undefined });
  const observed = vi.fn();
  port.subscribe(observed);
  await expect(port.init()).resolves.toMatchObject({ fetch: { status: "failed" }, realtime: { status: "fallback-polling" } });
  config.fetchTimeMillis = Date.now();
  const latest = () => observed.mock.lastCall?.[0];

  await vi.advanceTimersByTimeAsync(10_000);
  expect(latest().fetch).toMatchObject({ status: "ok", at: Date.now() });
  expect(latest().fetch.errorCode).toBeUndefined();
  expect(latest().realtime.lastUpdateAt).toBeUndefined();
  expect(port.get().teacher_model).toBe("gemini-fixture-cached");

  await vi.advanceTimersByTimeAsync(10_000);
  expect(latest().fetch).toMatchObject({ status: "failed", at: Date.now(), errorCode: "remote-config/fetch-client-network" });
  expect(latest().realtime.lastUpdateAt).toBeUndefined();
  expect(port.get().teacher_model).toBe("gemini-fixture-cached");

  await vi.advanceTimersByTimeAsync(10_000);
  const activationTime = Date.now();
  expect(latest().fetch).toMatchObject({ status: "ok", at: activationTime });
  expect(latest().fetch.errorCode).toBeUndefined();
  expect(latest().realtime).toEqual({ status: "fallback-polling", lastUpdateAt: activationTime });
  expect(port.get().teacher_model).toBe("gemini-fixture-changed");

  await vi.advanceTimersByTimeAsync(10_000);
  expect(latest().fetch).toMatchObject({ status: "failed", at: Date.now(), errorCode: "remote-config/fetch-status" });
  expect(latest().realtime.lastUpdateAt).toBe(activationTime);
  expect(port.get().teacher_model).toBe("gemini-fixture-changed");
  expect(JSON.stringify(observed.mock.calls)).not.toContain("private");
});

it("keeps an in-flight teacher chain on its snapshot while a new request uses the live primary", async () => {
  const { AIError, AIErrorCode, InferenceSource } = await import("firebase/ai");
  const { markCodebook } = await import("../../src/domain/privacy/brands");
  const { parseSyntheticId } = await import("../../src/domain/compile/identifiers");
  const { preflightTeacher } = await import("../../src/infrastructure/ai/adapters/teacher");
  const { fakeAudit } = await import("../fakes/ai");
  const instances = await import("../../src/infrastructure/ai/instances");
  const initial = "gemini-fixture-original";
  const initialFallback = "gemini-fixture-original-fallback";
  const next = "gemini-fixture-live";
  const remote = { teacher_model: initial, teacher_fallback_model: initialFallback };
  const { sdk, update } = fixture(remote);
  const port = createRemoteConfigPort(app, sdk);
  await port.init();

  let rejectHeld!: (reason: unknown) => void;
  const held = new Promise<never>((_, reject) => { rejectHeld = reject; });
  const specId = parseSyntheticId("s001");
  const models: string[] = [];
  const mock = vi.spyOn(instances, "getCloudModel").mockImplementation(({ model }) => ({
    async generateContent() {
      models.push(model);
      if (model === initial) return held;
      return { response: { inferenceSource: InferenceSource.IN_CLOUD,
        text: () => JSON.stringify({ items: [{ specId, text: "A fictional answer." }] }) } };
    },
  } as unknown as import("firebase/ai").GenerativeModel));
  const teacher = preflightTeacher(port, fakeAudit());
  const instruction = markCodebook("Generate a fictional answer.");
  const configured: string[][] = [];
  const run = () => teacher.generate({ specIds: [specId], repair: false, systemInstruction: instruction, userPrompt: instruction },
    { onConfigured: chain => { configured.push([...chain]); } });
  try {
    const inFlight = run();
    await vi.waitFor(() => expect(models).toEqual([initial]));
    remote.teacher_model = next;
    remote.teacher_fallback_model = "gemini-fixture-live-fallback";
    update();
    await vi.waitFor(() => expect(port.get().teacher_model).toBe(next));
    await expect(run()).resolves.toMatchObject({ model: next, provenance: { models: [next], usedFallback: false } });
    rejectHeld(new AIError(AIErrorCode.FETCH_ERROR, "private quota diagnostic", {
      status: 429, errorDetails: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "120s" }],
    }));
    await expect(inFlight).resolves.toMatchObject({
      model: initialFallback, provenance: { models: [initial, initialFallback], usedFallback: true },
    });
    expect(models).toEqual([initial, next, initialFallback]);
    expect(configured).toEqual([
      [initial, initialFallback, defaults.cloud_last_resort_model],
      [next, "gemini-fixture-live-fallback", defaults.cloud_last_resort_model],
    ]);
  } finally {
    mock.mockRestore();
  }
});

it("enables the configured switches when a successful unchanged poll confirms an empty template after a failed start", async () => {
  vi.useFakeTimers();
  vi.stubEnv("DEV", true);
  const { sdk } = fixture({});
  sdk.fetchAndActivate
    .mockRejectedValueOnce(new Error("private startup fetch failure"))
    .mockResolvedValueOnce(false);
  const port = createRemoteConfigPort(app, { ...sdk, onConfigUpdate: undefined });
  await expect(port.init()).resolves.toMatchObject({ fetch: { status: "failed" }, realtime: { status: "fallback-polling" } });
  // Nothing is confirmed yet: no cache values and a failed fetch keep every switch off.
  expect(port.get()).toEqual(featuresOff(defaults));

  await vi.advanceTimersByTimeAsync(10_000);
  // The server confirmed the active (empty) template without a change: the built-in switches apply.
  expect(port.get()).toEqual(defaults);
});

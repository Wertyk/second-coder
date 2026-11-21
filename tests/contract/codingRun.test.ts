// @vitest-environment happy-dom
import { allowCloud } from "../fakes/ai";
import "fake-indexeddb/auto";
import { deleteApp, getApps } from "firebase/app";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { runCodingJob } from "../../src/application/usecases/runCodingJob";
import { INVALID_CODE, parseCodeId } from "../../src/domain/codebook/types";
import { markCodebook, markSynthetic } from "../../src/domain/privacy/brands";
import { inProcessLocks, webLocks } from "../../src/infrastructure/browser/webLocks";
import { dexieCloudWait } from "../../src/infrastructure/persistence/dexie/cloudWait";
import { dexieCodingRuns } from "../../src/infrastructure/persistence/dexie/codingRuns";
import { LocalDatabase } from "../../src/infrastructure/persistence/dexie/db";
import { dexieLedger } from "../../src/infrastructure/persistence/dexie/ledgerRepository";
import { codingConfig, connection, demoProject, realProject } from "../fakes/coding";
import { fakeDevice } from "../fakes/local";

let adapters: typeof import("../../src/infrastructure/ai/adapters/coders");

beforeAll(async () => {
  for (const key of ["API_KEY", "AUTH_DOMAIN", "PROJECT_ID", "MESSAGING_SENDER_ID", "APP_ID"]) {
    vi.stubEnv(`VITE_FIREBASE_${key}`, "fixture");
  }
  vi.stubEnv("VITE_RECAPTCHA_ENTERPRISE_SITE_KEY", "fixture");
  vi.stubEnv("VITE_APPCHECK_DEBUG_TOKEN", "fixture");
  adapters = await import("../../src/infrastructure/ai/adapters/coders");
});

afterEach(() => { localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
afterAll(async () => {
  await Promise.all(getApps().map(app => deleteApp(app)));
  delete self.FIREBASE_APPCHECK_DEBUG_TOKEN;
  vi.unstubAllEnvs();
});

type Message = { content: { value: string }[] };
const answer = { code: "AA", confidence: "high", evidence: "survey" };
function stubNano(run: (rows: string[]) => string | Promise<string>) {
  vi.stubGlobal("LanguageModel", {
    availability: async () => "available",
    async create() {
      return { prompt(messages: Message[]) {
        const text = messages[0].content[0].value;
        return run(text.split("\n").slice(1).map(line => line.slice(line.indexOf(": ") + 2)));
      }, destroy() {} };
    },
  });
  vi.stubGlobal("grecaptcha", { enterprise: { ready: (callback: () => void) => callback(), render: vi.fn() } });
  vi.spyOn(console, "log").mockImplementation(() => {});
  const modelFetch = vi.fn(() => { throw new Error("Unexpected inference network request."); });
  vi.stubGlobal("fetch", (url: string) => new URL(String(url)).pathname.endsWith(":exchangeDebugToken")
    ? Promise.resolve(Response.json({ token: "fixture", ttl: "3600s" })) : modelFetch());
  return modelFetch;
}

function stubCloudDemo(generate: (request: RequestInit | undefined) => string) {
  const fetch = vi.fn((request: RequestInit | undefined) => Response.json({
    candidates: [{ finishReason: "STOP", content: { role: "model", parts: [{ text: generate(request) }] } }],
  }));
  vi.stubGlobal("LanguageModel", { availability: async () => "unavailable" });
  vi.stubGlobal("grecaptcha", { enterprise: { ready: (callback: () => void) => callback(), render: vi.fn() } });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.stubGlobal("fetch", (url: string, request?: RequestInit) => new URL(String(url)).pathname.endsWith(":exchangeDebugToken")
    ? Promise.resolve(Response.json({ token: "fixture", ttl: "3600s" })) : Promise.resolve(fetch(request)));
  return fetch;
}

const response = (rows: readonly string[]) => JSON.stringify(Object.fromEntries(rows.map((_, i) => [`a${i + 1}`, answer])));
const texts = (count: number) => Array.from({ length: count }, (_, i) => `Example survey response ${i + 1}.`);

function services(db: LocalDatabase, size = 5, connectivity = connection(), lock = inProcessLocks()) {
  let timestamp = 100;
  const clock = { now: () => ++timestamp };
  const ledger = dexieLedger(db);
  const assertCloudSafe = vi.fn(async () => {});
  const audit = { ledger, clock, cloudAccessAllowed: allowCloud.hasCloudAccess, assertCloudSafe, connectivity, lock };
  const models = adapters.codingRunModels(audit);
  const store = dexieCodingRuns(db);
  const config = codingConfig(size);
  const device = fakeDevice({ kind: "ready", warm: true });
  const deps = { store, config, cloudAccess: allowCloud, device, clock, connectivity, lock, models };
  return { coding: runCodingJob(deps), deps, ledger, assertCloudSafe, audit };
}

it("persists each batch, pauses, and resumes the same plan after reopening Dexie without duplicate labels", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const reopened = new LocalDatabase(db.name);
  const fetch = stubNano(async rows => {
    if (rows[0].endsWith("1.")) first.coding.pause("survey");
    return response(rows);
  });
  const first = services(db, 2);
  try {
    await realProject(db, texts(7));
    await first.coding.start("survey");
    expect(await first.coding.read("survey")).toMatchObject({ coded: 2, run: { cursor: 1, status: "paused" } });
    db.close();
    const second = services(reopened, 1, connection(false));
    await second.coding.resume("survey");
    const result = await second.coding.read("survey");
    expect(result).toMatchObject({ coded: 7, run: { cursor: 4, status: "completed" }, coverage: 1 });
    expect(result.run?.batches.map(batch => batch.rows)).toEqual([2, 2, 2, 1]);
    expect(await reopened.labels.count()).toBe(7);
    await second.coding.start("survey");
    expect(await reopened.labels.count()).toBe(7);
    expect(await second.ledger.list()).toHaveLength(4);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    db.close();
    await reopened.delete();
  }
});

it("commits the in-flight batch on cancel and resumes an interrupted cursor without repeating it", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const onSecondBatch = vi.fn();
  stubNano(async rows => {
    if (rows[0].endsWith("3.") && !onSecondBatch.mock.calls.length) {
      onSecondBatch();
      await hold;
    }
    return response(rows);
  });
  try {
    await realProject(db, texts(6));
    const { coding } = services(db, 2);
    const running = coding.start("survey").catch((error: unknown) => error);
    await vi.waitFor(() => expect(onSecondBatch).toHaveBeenCalledOnce());
    expect(await coding.read("survey")).toMatchObject({ coded: 2, run: { status: "running", cursor: 1 } });
    await coding.cancel("survey");
    expect(coding.live()?.stage).toBe("cancelling");
    release();
    expect(await running).toBeUndefined();
    expect(await coding.read("survey")).toMatchObject({ coded: 4, run: { status: "cancelled", cursor: 2 } });
    expect(await db.labels.count()).toBe(4);
    await db.runs.toCollection().modify({ status: "running" });
    await services(db, 2).coding.resume("survey");
    expect(await coding.read("survey")).toMatchObject({ coded: 6, run: { status: "completed", cursor: 3 } });
    expect(await db.labels.count()).toBe(6);
  } finally {
    release();
    await db.delete();
  }
});

it("codes 200 imported test rows while going offline mid-run with zero inference fetches and REAL ledger egress", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const connectivity = connection();
  const { coding, ledger, assertCloudSafe } = services(db, 5, connectivity);
  let count = 0;
  const fetch = stubNano(rows => {
    if (++count === 4) connectivity.setOnline(false);
    return response(rows);
  });
  try {
    await realProject(db, texts(200));
    await coding.start("survey");
    expect(connectivity.isOnline()).toBe(false);
    expect(await coding.read("survey")).toMatchObject({ coded: 200, run: { status: "completed" } });
    const entries = await ledger.list();
    expect(entries).toHaveLength(40);
    expect(entries.every(entry => entry.dataClass === "REAL" && entry.mode === "only_on_device" &&
      entry.inferenceSource === "on_device" && entry.attempts === 1)).toBe(true);
    expect(assertCloudSafe).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    await db.delete();
  }
});

it("splits quota and context failures and re-asks unresolved rows only once through the ledger", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const attempts: string[][] = [];
  stubNano(rows => {
    attempts.push(rows);
    const ids = rows.map(text => Number(text.match(/(\d+)\.$/)?.[1]));
    if (ids.length === 5) throw new DOMException("Input exceeds the context window.", "ContextOverflowError");
    if (ids.includes(4)) throw new DOMException("Quota exceeded.", "QuotaExceededError");
    if (ids.length === 1 && ids.includes(3)) return "{}";
    if (ids.includes(2)) return JSON.stringify({ a1: answer });
    return response(rows);
  });
  try {
    await realProject(db, texts(5));
    const { coding, ledger } = services(db);
    await coding.start("survey");
    expect(attempts.map(rows => rows.length)).toEqual([5, 3, 1, 1, 2, 1, 1]);
    const result = await coding.read("survey");
    expect(result.results.map(item => [item.suggestion?.code, item.suggestion?.invalidReason])).toEqual([
      ["AA", undefined], ["AA", undefined], [INVALID_CODE, "invalid-output"], [INVALID_CODE, "quota"], ["AA", undefined],
    ]);
    expect((await ledger.list()).reverse()).toMatchObject([
      { feature: "coding/code", items: 5, status: "error" },
      { feature: "coding/code", items: 3, status: "invalid" },
      { feature: "coding/code/retry", items: 1, status: "ok" },
      { feature: "coding/code/retry", items: 1, status: "invalid" },
      { feature: "coding/code", items: 2, status: "error" },
      { feature: "coding/code", items: 1, status: "error" },
      { feature: "coding/code", items: 1, status: "ok" },
    ]);
    expect(result.queue.map(item => item.row.ordinal)).toEqual([3, 4]);
  } finally {
    await db.delete();
  }
});

it("routes low-confidence and rule labels to local review, preserving coverage and suggestions", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const fetch = stubNano(() => JSON.stringify({ a1: answer, a2: { ...answer, confidence: "medium" } }));
  try {
    await realProject(db, ["One survey answer.", "A second survey answer.", "none"]);
    const { coding, ledger } = services(db);
    await coding.start("survey");
    const result = await coding.read("survey");
    expect(result.coverage).toBe(1 / 3);
    expect(result.queue.map(item => [item.row.ordinal, item.suggestion?.code, item.suggestion?.coder]))
      .toEqual([[2, "AA", "nano"], [3, "OTHER", "rule"]]);
    const [suggestion, rule] = result.queue.map(item => item.suggestion!.id);
    await coding.review("survey", suggestion);
    await coding.review("survey", suggestion);
    await coding.review("survey", rule, "BB");
    const reviewed = await coding.read("survey");
    expect(reviewed).toMatchObject({ reviewedCount: 2, queue: [], coverage: 1 / 3 });
    expect(reviewed.results[1]).toMatchObject({ suggestion: { code: "AA", confidence: "medium", evidence: "survey" },
      review: { code: "AA", coder: "human", round: "review", supersedes: suggestion, routing: "reviewed" } });
    expect(reviewed.results[2].review).toMatchObject({ code: "BB", coder: "human", resolution: "other_code" });
    expect(await ledger.list()).toHaveLength(1);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    await db.delete();
  }
});

it("blocks a competing Web Locks run and keeps Nano transports serial across bulk and pre-flight batches", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const owners = inProcessLocks();
  const request = vi.fn((name: string, options: LockOptions | LockGrantedCallback<unknown>, callback?: LockGrantedCallback<unknown>) => {
    if (typeof options === "function") return Promise.resolve(options({} as Lock));
    if (!callback) throw new Error("Missing lock callback.");
    if (name === "coding-run" || name.startsWith("coding-project:")) {
      expect(options.ifAvailable).toBe(true);
      return owners.tryRun(name, () => Promise.resolve(callback({} as Lock)))
        .then(result => result.acquired ? result.value : callback(null));
    }
    // The same browser lock serializes the existing dispatcher path for both adapters.
    const previous = deviceTail;
    const current = previous.then(() => callback({} as Lock));
    deviceTail = current.then(() => {}, () => {});
    return current;
  });
  let deviceTail = Promise.resolve();
  vi.spyOn(navigator, "locks", "get").mockReturnValue({ request } as unknown as LockManager);
  let running = 0;
  let peak = 0;
  const entered = vi.fn();
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  stubNano(async rows => {
    peak = Math.max(peak, ++running);
    entered();
    await hold;
    running--;
    return response(rows);
  });
  try {
    await realProject(db, texts(4));
    const service = services(db, 2, connection(), webLocks);
    const first = service.coding.start("survey").catch((error: unknown) => error);
    await vi.waitFor(() => expect(entered).toHaveBeenCalledOnce());
    await expect(runCodingJob(service.deps).start("survey")).rejects.toThrow("A coding run is active in another tab");
    const other = adapters.preflightCoders(service.deps.config, service.audit).localCoder.code(
      { id: "preflight", systemPrompt: markCodebook("Classify synthetic fixture."), codes: ["AA", "OTHER"].map(parseCodeId) },
      [{ idx: 0, rowId: "t1", text: markSynthetic("A fictional answer.") }],
    );
    await vi.waitFor(() => expect(request.mock.calls.filter(([name]) => name === "second-coder-nano")).toHaveLength(2));
    expect(entered).toHaveBeenCalledOnce();
    release();
    expect((await Promise.all([first, other]))[0]).toBeUndefined();
    expect(entered).toHaveBeenCalledTimes(3);
    expect(peak).toBe(1);
  } finally {
    release();
    await db.delete();
  }
});

it("refuses a REAL run without Nano and never invokes the demo coder", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  try {
    await realProject(db, texts(1));
    const { deps } = services(db);
    const demo = vi.spyOn(deps.models, "demo");
    const coding = runCodingJob({ ...deps, device: fakeDevice({ kind: "unavailable" }) });
    await expect(coding.start("survey")).rejects.toThrow("Nano must be ready");
    expect(await db.runs.count()).toBe(0);
    expect(demo).not.toHaveBeenCalled();
  } finally {
    await db.delete();
  }
});

it("rolls back a partially written batch and its cursor before resuming", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  stubNano(response);
  const failSecondWrite = (_id: string, label: { rowId: string }) => {
    if (label.rowId === "survey:2") throw new Error("Simulated local write failure.");
  };
  try {
    await realProject(db, texts(2));
    const { coding } = services(db, 2);
    db.labels.hook("creating", failSecondWrite);
    await expect(coding.start("survey")).rejects.toThrow();
    expect(await coding.read("survey")).toMatchObject({ coded: 0, run: { cursor: 0, status: "failed", batches: [] } });
    expect(await db.labels.count()).toBe(0);
    db.labels.hook("creating").unsubscribe(failSecondWrite);
    await coding.resume("survey");
    expect(await coding.read("survey")).toMatchObject({ coded: 2, run: { cursor: 1, status: "completed" } });
  } finally {
    await db.delete();
  }
});

it("queues the cloud stand-in for an offline DEMO run and labels it after reconnect", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const connectivity = connection(false);
  const cloudQueue = dexieCloudWait(db, connectivity);
  const stop = cloudQueue.start();
  try {
    await demoProject(db, ["A fictional survey answer."]);
    const { deps } = services(db, 5, connectivity);
    const demo = vi.spyOn(deps.models, "demo").mockImplementation(async (_, items, _settings, control) => {
      await control.beforeAttempt?.();
      return {
        predictions: items.map(({ rowId }) => ({ rowId, code: "AA", confidence: "high", evidence: "survey", source: "in_cloud", latencyMs: 1 })),
        unresolved: new Set(),
        validOutput: true,
      };
    });
    const coding = runCodingJob({ ...deps, cloudQueue, device: fakeDevice({ kind: "unavailable" }) });
    const run = coding.start("demo");
    await vi.waitFor(async () => expect(await db.jobs.toArray()).toMatchObject([{ kind: "coding-demo", status: "pending" }]));
    expect(demo).not.toHaveBeenCalled();
    connectivity.setOnline(true);
    await run;
    expect(demo).toHaveBeenCalledOnce();
    expect(await coding.read("demo")).toMatchObject({
      coded: 1, run: { status: "completed", batches: [{ sources: ["in_cloud"] }] },
      results: [{ suggestion: { inferenceSource: "in_cloud" } }],
    });
    expect(await db.jobs.count()).toBe(0);
  } finally {
    stop();
    await db.delete();
  }
});

it("releases the Nano lock and queues DEMO inference if connectivity drops while the call waits for the lock", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const network = connection();
  const cloudQueue = dexieCloudWait(db, network);
  const stop = cloudQueue.start();
  const { deps, ledger } = services(db, 2, network);
  const { entered, release, held, queuedForLock, serializeDeviceInference } = await holdNanoLock();
  const fetch = stubCloudDemo(() => JSON.stringify({ a1: answer }));
  const coding = runCodingJob({ ...deps, cloudQueue, device: fakeDevice({ kind: "unavailable" }) });
  let run: Promise<unknown> | undefined;
  try {
    await demoProject(db, ["A fictional survey answer."]);
    await entered;
    run = coding.start("demo").catch((error: unknown) => error);
    await vi.waitFor(() => expect(queuedForLock).toHaveBeenCalledTimes(2));
    network.setOnline(false);
    release();
    await held;
    await vi.waitFor(async () => expect(await db.jobs.where("kind").equals("coding-demo").count()).toBe(1));
    expect(await ledger.list()).toMatchObject([{ status: "pending", attempts: 0 }]);
    expect(fetch).not.toHaveBeenCalled();
    await expect(serializeDeviceInference(async () => "released")).resolves.toBe("released");
    network.setOnline(true);
    expect(await run).toBeUndefined();
    expect(fetch).toHaveBeenCalledOnce();
    expect(await ledger.list()).toMatchObject([{ status: "ok", attempts: 1, inferenceSource: "in_cloud" }]);
  } finally {
    release();
    network.setOnline(true);
    await run;
    stop();
    await db.delete();
  }
});

it.each(["pause", "cancel"] as const)("%s stops immediately while a coding batch waits for its first Nano dispatch", async action => {
  const db = new LocalDatabase(crypto.randomUUID());
  const { coding, ledger } = services(db, 2);
  const { entered, release, held, queuedForLock } = await holdNanoLock();
  const transport = vi.fn(response);
  stubNano(transport);
  let running: Promise<unknown> | undefined;
  try {
    await realProject(db, texts(4));
    await entered;
    running = coding.start("survey").catch((error: unknown) => error);
    await vi.waitFor(() => expect(queuedForLock).toHaveBeenCalledTimes(2));
    await coding[action]("survey");
    await vi.waitFor(async () => expect(await coding.read("survey")).toMatchObject({
      coded: 0, run: { status: action === "pause" ? "paused" : "cancelled", cursor: 0 },
    }));
    expect(await running).toBeUndefined();
    expect(await ledger.list()).toMatchObject([{ attempts: 0 }]);
    expect(transport).not.toHaveBeenCalled();
  } finally {
    release();
    await held;
    await running;
    await db.delete();
  }
});

async function holdNanoLock() {
  const { serializeDeviceInference } = await import("../../src/infrastructure/ai/device/serialInference");
  const queuedForLock = vi.fn();
  let tail: Promise<unknown> = Promise.resolve();
  const request = vi.fn((name: string, options: LockOptions | LockGrantedCallback<unknown>, callback?: LockGrantedCallback<unknown>) => {
    const run = typeof options === "function" ? options : callback!;
    if (name !== "second-coder-nano") return Promise.resolve(run({} as Lock));
    queuedForLock();
    const current = tail.then(() => run({} as Lock));
    tail = current.catch(() => {});
    return current;
  });
  vi.spyOn(navigator, "locks", "get").mockReturnValue({ request } as unknown as LockManager);
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const wait = new Promise<void>(resolve => { release = resolve; });
  const held = serializeDeviceInference(async () => { enter(); await wait; });
  return { entered, release, held, queuedForLock, serializeDeviceInference };
}

it.each(["pause", "cancel"] as const)("%s finishes an offline DEMO row retry before stopping at the batch boundary", async action => {
  const db = new LocalDatabase(crypto.randomUUID());
  const network = connection();
  const cloudQueue = dexieCloudWait(db, network);
  const stop = cloudQueue.start();
  const { deps, ledger } = services(db, 2, network);
  const inputs = texts(4);
  const sent: string[][] = [];
  const fetch = stubCloudDemo(request => {
    const prompt: string = JSON.parse(String(request?.body)).contents[0].parts[0].text;
    const rows = prompt.split("\n").slice(1).map(line => line.slice(line.indexOf(": ") + 2));
    sent.push(rows);
    if (sent.length === 1) {
      network.setOnline(false);
      return JSON.stringify({ a1: answer });
    }
    return response(rows);
  });
  const coding = runCodingJob({ ...deps, cloudQueue, device: fakeDevice({ kind: "unavailable" }) });
  let running: Promise<unknown> | undefined;
  try {
    await demoProject(db, inputs);
    running = coding.start("demo").catch((error: unknown) => error);
    await vi.waitFor(async () => expect(await db.jobs.where("kind").equals("coding-demo").count()).toBe(1));
    expect(coding.live()?.stage).toBe("waiting");
    expect(await ledger.list()).toEqual(expect.arrayContaining([
      expect.objectContaining({ feature: "coding/code/retry", status: "pending", attempts: 0 }),
    ]));

    await coding[action]("demo");
    expect(fetch).toHaveBeenCalledOnce();
    network.setOnline(true);
    expect(await running).toBeUndefined();
    expect(sent).toEqual([inputs.slice(0, 2), [inputs[1]]]);
    expect(await coding.read("demo")).toMatchObject({
      coded: 2, run: { status: action === "pause" ? "paused" : "cancelled", cursor: 1 },
    });
    expect(await db.labels.count()).toBe(2);

    if (action === "pause") await coding.resume("demo");
    else await coding.start("demo");
    expect(sent).toEqual([inputs.slice(0, 2), [inputs[1]], inputs.slice(2)]);
    expect(await coding.read("demo")).toMatchObject({ coded: 4, run: { status: "completed", cursor: 2 } });
    expect(await db.labels.count()).toBe(4);
  } finally {
    network.setOnline(true);
    await running;
    stop();
    await db.delete();
  }
});

// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { AIError, AIErrorCode, InferenceSource, Schema, type GenerativeModel } from "firebase/ai";
import { afterEach, expect, it, vi } from "vitest";
import type { BrowserLockOptions } from "../../src/application/ports/browser";
import type { LocalDataTransaction } from "../../src/application/ports/repositories";
import { importDataset } from "../../src/application/usecases/importDataset";
import { cloudTripwire } from "../../src/infrastructure/ai/guards/cloudTripwire";
import * as instances from "../../src/infrastructure/ai/instances";
import { runInference, runStream, runGuardedLocal, prepareLocalCoder, type CloudInferenceCall } from "../../src/infrastructure/ai/invoke";
import { webLocks } from "../../src/infrastructure/browser/webLocks";
import { LocalDatabase } from "../../src/infrastructure/persistence/dexie/db";
import { dexieRepositories } from "../../src/infrastructure/persistence/dexie/repositories";
import { allowCloud, fakeAudit } from "../fakes/ai";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const prompt = "A private fixture which must never be retained.";
const call = { feature: "test", instance: "teacher", dataClass: "SYNTHETIC", items: 3 } as const;
const response = (source: InferenceSource, text = "response") => ({ inferenceSource: source, text: () => text });

function stubSdk(model: object = {}) {
  return vi.spyOn(instances, "getCloudModel").mockReturnValue(model as GenerativeModel);
}

const target = instances.createCloudModel("fixture", "System.", { kind: "text" });

function gate() {
  let open!: () => void;
  const ready = new Promise<void>(resolve => { open = resolve; });
  return { ready, open };
}

function importSurvey(db: LocalDatabase, id: string, text: string, options: {
  prepare?: () => void;
  transaction?: LocalDataTransaction;
} = {}) {
  const data = dexieRepositories(db);
  const importer = importDataset({
    ...data, lock: webLocks, transaction: options.transaction ?? data.transaction,
    ids: { next: () => { options.prepare?.(); return id; } },
    csv: {
      async parse() { return { ok: true, value: { headers: ["answer"], records: [{ answer: text }] } }; },
      async preview() { throw new Error("Not used."); },
    },
  });
  return importer.commit(new File([], "survey.csv"), "answer");
}

it.each([
  ["only_in_cloud", InferenceSource.IN_CLOUD], ["prefer_on_device", InferenceSource.ON_DEVICE],
] as const)("writes one metadata-only record for a successful %s call", async (mode, source) => {
  const audit = fakeAudit();
  const text = mode === "prefer_on_device" ? '"response"' : "response";
  const generateContent = vi.fn().mockResolvedValue({ response: response(source, text) });
  stubSdk({ generateContent });
  const target = mode === "prefer_on_device"
    ? instances.createDemoCoder("", { kind: "structured", schema: Schema.string() }, "fixture")
    : instances.createCloudModel("fixture", "", { kind: "text" });
  const meta = mode === "prefer_on_device" ? { ...call, instance: "demoCoder" as const } : call;

  expect(await runInference(target, prompt, meta, audit)).toMatchObject({ inferenceSource: source });
  expect(await audit.ledger.list()).toEqual([{
    id: 1, ts: 100, feature: "test", instance: meta.instance, mode, inferenceSource: source,
    dataClass: "SYNTHETIC", items: 3, chars: prompt.length, model: "fixture",
    latencyMs: expect.any(Number), status: "ok", attempts: 1,
  }]);
});

it("records a guard refusal before constructing a local model", async () => {
  const audit = fakeAudit();
  const getClient = vi.fn();
  const coder = prepareLocalCoder("System.", { kind: "text" }, getClient);
  const meta = { ...call, instance: "localCoder", dataClass: "REAL" } as const;
  await expect(runGuardedLocal(coder, prompt, meta, audit)).rejects.toMatchObject({ code: "no-prompt-api" });
  expect(getClient).not.toHaveBeenCalled();
  expect(await audit.ledger.list()).toMatchObject([{ status: "blocked", inferenceSource: null, attempts: 0, errorCode: "no-prompt-api" }]);
});

it("reports failures once without persisting the SDK error message", async () => {
  const audit = fakeAudit();
  stubSdk({ generateContent: async () => { throw new AIError(AIErrorCode.FETCH_ERROR, prompt); } });
  await expect(runInference(target, prompt, call, audit)).rejects.toThrow();
  const records = await audit.ledger.list();
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({ status: "error", attempts: 1, errorCode: AIErrorCode.FETCH_ERROR });
  expect(JSON.stringify(records)).not.toContain(prompt);
});

it("records a stream once even when several chunks arrive", async () => {
  const audit = fakeAudit();
  const cloud = response(InferenceSource.IN_CLOUD);
  stubSdk({ generateContentStream: async () => ({ stream: [cloud, cloud], response: Promise.resolve(cloud) }) });
  expect((await runStream(target, prompt, call, audit)).chunkSources).toHaveLength(2);
  expect(await audit.ledger.list()).toMatchObject([{ status: "ok", attempts: 1, inferenceSource: "in_cloud" }]);
});

it("blocks a cloud request containing a normalized real survey excerpt before it creates a model", async () => {
  const { fakeData } = await import("../fakes/local");
  const data = fakeData();
  const records = { headers: ["answer"], records: [{ answer: prompt }] };
  const importer = importDataset({ ...data, csv: {
    preview: async () => ({ ok: true, value: { ...records, rowCount: 1 } }),
    parse: async () => ({ ok: true, value: records }),
  } });
  await importer.commit({ name: "tripwire.csv", size: 15, text: async () => "" }, "answer");
  const audit = { ...fakeAudit(), assertCloudSafe: cloudTripwire(data.projects, data.rows) };
  const create = stubSdk();
  const target = instances.createCloudModel("fixture", prompt.toUpperCase().replace(" WHICH ", "  WHICH\n"), { kind: "text" });
  await expect(runInference(target, "Fictional teacher task.", call, audit)).rejects.toMatchObject({ code: "real-text-in-cloud-prompt" });
  expect(create).not.toHaveBeenCalled();
  expect(await audit.ledger.list()).toMatchObject([{ status: "blocked", attempts: 0, inferenceSource: null }]);
});

it("persists a pending entry before the model starts and finalizes that same ID", async () => {
  const audit = fakeAudit();
  let respond!: (value: { response: ReturnType<typeof response> }) => void;
  const held = new Promise<{ response: ReturnType<typeof response> }>(resolve => { respond = resolve; });
  const generateContent = vi.fn(() => {
    beforeDispatch = audit.ledger.list();
    return held;
  });
  let beforeDispatch: ReturnType<typeof audit.ledger.list> | undefined;
  stubSdk({ generateContent });
  const result = runInference(target, prompt, call, audit);
  await vi.waitFor(() => expect(generateContent).toHaveBeenCalledOnce());
  expect(await beforeDispatch).toMatchObject([{ id: 1, status: "pending", attempts: 0, inferenceSource: null }]);
  expect(await audit.ledger.list()).toMatchObject([{ id: 1, status: "pending", attempts: 1, inferenceSource: null }]);
  respond({ response: response(InferenceSource.IN_CLOUD) });
  await result;
  expect(await audit.ledger.list()).toMatchObject([{ id: 1, status: "ok", attempts: 1, inferenceSource: "in_cloud" }]);
});

it("refuses dispatch if the pending record cannot be written", async () => {
  const audit = fakeAudit();
  const generateContent = vi.fn(() => ({ response: response(InferenceSource.IN_CLOUD) }));
  stubSdk({ generateContent });
  const failure = new Error("Fixture storage failure");
  await expect(runInference(target, prompt, call, { ...audit, ledger: {
    ...audit.ledger, begin: async () => { throw failure; },
  } })).rejects.toBe(failure);
  expect(generateContent).not.toHaveBeenCalled();
});

it("rejects REAL metadata on the cloud boundary before creating a model", async () => {
  const audit = fakeAudit();
  const create = stubSdk();
  const real = { ...call, dataClass: "REAL" } as unknown as CloudInferenceCall;
  await expect(runInference(target, prompt, real, audit)).rejects.toMatchObject({ code: "route-denied" });
  expect(create).not.toHaveBeenCalled();
  expect(await audit.ledger.list()).toMatchObject([{ status: "blocked", dataClass: "REAL", attempts: 0 }]);
});

it("applies the same meaningful-span and whole-field policy to inference and Firestore", async () => {
  const { firestorePreflight } = await import("../../src/infrastructure/firebase/firestore/preflightStores");
  const { fakeData } = await import("../fakes/local");
  const common = "working from home can";
  const span = "the shared mailbox records each incoming task after midnight";
  const real = `I found that ${common} be lonely, because ${span} while my team sleeps.`;
  const synthetic = `For me, ${common} help because my office has become a quiet place to focus.`;
  const data = fakeData();
  const records = { headers: ["answer"], records: [real, "Quiet mornings", "The timetable changed twice."].map(answer => ({ answer })) };
  await importDataset({ ...data, csv: {
    preview: async () => ({ ok: true, value: { ...records, rowCount: 3 } }),
    parse: async () => ({ ok: true, value: records }),
  } }).commit({ name: "tripwire.csv", size: 100, text: async () => "" }, "answer");
  const guard = cloudTripwire(data.projects, data.rows);
  const audit = { ...fakeAudit(), assertCloudSafe: guard };
  stubSdk({ generateContent: async () => ({ response: response(InferenceSource.IN_CLOUD) }) });
  const write = vi.fn(async () => {});
  const remote = firestorePreflight({ exists: async () => false, write }, { ensureSignedIn: async () => ({ uid: "fixture" }) }, guard);
  const sync = (text: string) => remote.save({ id: "stress", kind: "stress", set: {
    id: "stress", projectId: "project-1", codebookHash: "hash", generatorVersion: "v1",
    train: [{ id: "t001", codebookHash: "hash", text, code: "AA", kind: "typical",
      split: "train", origin: "gen", rationale: "Fixture." }],
    val: [], teacherModels: { train: "fixture", val: "fixture" },
  } });
  for (const text of [synthetic, "We like quiet mornings before beginning the tasks."]) {
    await expect(runInference(target, text, call, audit)).resolves.toBeDefined();
    await expect(sync(text)).resolves.toBeUndefined();
  }
  for (const text of [real, `The example quoted: ${span.toUpperCase().replace(" INCOMING ", " INCOMING\n")}`,
    "  QUIET   MORNINGS  ", "The timetable changed twice. We adapted."]) {
    await expect(runInference(target, text, call, audit)).rejects.toMatchObject({ code: "real-text-in-cloud-prompt" });
    await expect(sync(text)).rejects.toMatchObject({ code: "real-text-in-cloud-prompt" });
  }
  expect(write).toHaveBeenCalledTimes(4);
});

it("holds an import from another Dexie connection during fingerprinting and lets it commit while the cloud response is pending", async () => {
  vi.stubGlobal("navigator", {});
  const db = new LocalDatabase(crypto.randomUUID());
  const otherTab = new LocalDatabase(db.name);
  const readingRows = gate();
  const finishReading = gate();
  const importPrepared = gate();
  const finishResponse = gate();
  const order: string[] = [];
  let dispatch: Promise<unknown> | undefined;
  let importing: Promise<unknown> | undefined;
  try {
    await importSurvey(db, "prior", "An unrelated survey answer.");
    const data = dexieRepositories(db);
    const readGuard = cloudTripwire(data.projects, {
      ...data.rows,
      async list(id) {
        readingRows.open();
        await finishReading.ready;
        return data.rows.list(id);
      },
    });
    const audit = { ...fakeAudit(), lock: webLocks, assertCloudSafe: readGuard };
    stubSdk({
      async generateContent() {
        order.push("SDK invoked");
        await finishResponse.ready;
        return { response: response(InferenceSource.IN_CLOUD) };
      },
    });
    dispatch = runInference(target, prompt, call, audit);
    void dispatch.catch(() => {});
    await readingRows.ready;

    const { transaction } = dexieRepositories(otherTab);
    importing = importSurvey(otherTab, "incoming", prompt, {
      prepare: importPrepared.open,
      transaction: {
        async run(operation) {
          order.push("import transaction");
          const value = await transaction.run(operation);
          order.push("import committed");
          return value;
        },
      },
    });
    void importing.catch(() => {});
    await importPrepared.ready;
    expect(order).toEqual([]);

    finishReading.open();
    await vi.waitFor(() => expect(order).toEqual(["SDK invoked", "import transaction", "import committed"]));
    expect(await importing).toMatchObject({ ok: true });
    expect(await audit.ledger.list()).toMatchObject([{ status: "pending", attempts: 1 }]);
    expect(await data.projects.get("incoming")).toMatchObject({ kind: "REAL" });
    finishResponse.open();
    await expect(dispatch).resolves.toMatchObject({ inferenceSource: "in_cloud" });
  } finally {
    finishReading.open();
    finishResponse.open();
    await Promise.allSettled([dispatch, importing]);
    otherTab.close();
    await db.delete();
  }
});

it("waits for an import that holds the lock first, then blocks the matching dispatch with zero attempts", async () => {
  vi.stubGlobal("navigator", {});
  const db = new LocalDatabase(crypto.randomUUID());
  const otherTab = new LocalDatabase(db.name);
  const importLocked = gate();
  const commitImport = gate();
  const dispatchRequested = gate();
  const sdkInvoked = gate();
  let importing: Promise<unknown> | undefined;
  let dispatch: Promise<unknown> | undefined;
  try {
    const data = dexieRepositories(db);
    const { transaction } = dexieRepositories(otherTab);
    importing = importSurvey(otherTab, "incoming", prompt, {
      transaction: {
        async run(operation) {
          importLocked.open();
          await commitImport.ready;
          return transaction.run(operation);
        },
      },
    });
    void importing.catch(() => {});
    await importLocked.ready;

    const audit = {
      ...fakeAudit(),
      lock: {
        run<T>(name: string, options: BrowserLockOptions, operation: () => Promise<T>) {
          dispatchRequested.open();
          return webLocks.run(name, options, operation);
        },
      },
      cloudAccessAllowed: allowCloud.hasCloudAccess,
      assertCloudSafe: cloudTripwire(data.projects, data.rows),
    };
    const generateContent = vi.fn(async () => {
      sdkInvoked.open();
      return { response: response(InferenceSource.IN_CLOUD) };
    });
    stubSdk({ generateContent });
    dispatch = runInference(target, prompt, call, audit);
    void dispatch.catch(() => {});
    await Promise.race([dispatchRequested.ready, sdkInvoked.ready]);
    commitImport.open();
    await expect(importing).resolves.toMatchObject({ ok: true });
    await expect(dispatch).rejects.toMatchObject({ code: "real-text-in-cloud-prompt" });
    expect(generateContent).not.toHaveBeenCalled();
    expect(await audit.ledger.list()).toMatchObject([{ status: "blocked", attempts: 0, errorCode: "real-text-in-cloud-prompt" }]);
  } finally {
    commitImport.open();
    await Promise.allSettled([dispatch, importing]);
    otherTab.close();
    await db.delete();
  }
});

it("lets two cloud dispatches collect fingerprints concurrently", async () => {
  vi.stubGlobal("navigator", {});
  const finishReading = gate();
  const assertCloudSafe = vi.fn(() => finishReading.ready);
  const audit = { ...fakeAudit(), lock: webLocks, assertCloudSafe };
  const generateContent = vi.fn(async () => ({ response: response(InferenceSource.IN_CLOUD) }));
  stubSdk({ generateContent });
  const requests = [runInference(target, "First probe.", call, audit), runInference(target, "Second probe.", call, audit)];
  try {
    await vi.waitFor(() => expect(assertCloudSafe).toHaveBeenCalledTimes(2));
    expect(generateContent).not.toHaveBeenCalled();
  } finally {
    finishReading.open();
    await Promise.all(requests);
  }
  expect(generateContent).toHaveBeenCalledTimes(2);
});

it("uses the origin Web Locks API with exclusive real-data imports and shared real-data dispatches", async () => {
  const request = vi.fn(async (_name: string, _options: LockOptions, operation: () => Promise<unknown>) => operation());
  vi.stubGlobal("navigator", { locks: { request } });
  const db = new LocalDatabase(crypto.randomUUID());
  try {
    await expect(importSurvey(db, "incoming", prompt)).resolves.toMatchObject({ ok: true });
    const audit = { ...fakeAudit(), lock: webLocks };
    stubSdk({ generateContent: async () => ({ response: response(InferenceSource.IN_CLOUD) }) });
    await runInference(target, "A different probe.", call, audit);
    expect(request.mock.calls.map(([name, { mode, ifAvailable }]) => [name, mode, ifAvailable])).toEqual([
      ["real-data", "exclusive", undefined], ["real-data", "shared", undefined],
    ]);
  } finally {
    await db.delete();
  }
});

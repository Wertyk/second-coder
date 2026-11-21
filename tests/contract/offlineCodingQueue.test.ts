import "fake-indexeddb/auto";
import { expect, it, vi } from "vitest";
import { codebookHash } from "../../src/domain/codebook/hash";
import { classifySyncError, createPreflightSync, syncPreflight } from "../../src/infrastructure/firebase/firestore/preflightSync";
import { firestorePreflight } from "../../src/infrastructure/firebase/firestore/preflightStores";
import { dexieCloudWait } from "../../src/infrastructure/persistence/dexie/cloudWait";
import { LocalDatabase } from "../../src/infrastructure/persistence/dexie/db";
import { dexiePreflight, dexiePreflightQueue } from "../../src/infrastructure/persistence/dexie/preflight";
import { dexieRepositories } from "../../src/infrastructure/persistence/dexie/repositories";
import { connection } from "../fakes/coding";
import { preflightFixture } from "../fakes/preflight";

it("holds pre-flight artifacts and denies manual retries without cloud access", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  try {
    const store = dexiePreflight(db);
    await store.synthetic.save({
      id: "gated", projectId: "fixture", codebookHash: "fixture", generatorVersion: "v1",
      train: [], val: [], teacherModels: { train: "fixture", val: "fixture" },
    });
    const queue = dexiePreflightQueue(db);
    const remote = { save: vi.fn(async () => {}) };
    let allowed = false;
    const cloudAccess = { hasCloudAccess: () => allowed };
    const sync = createPreflightSync(queue, remote, connection(), cloudAccess);
    await expect(sync.retry("preflight-stress-gated")).rejects.toMatchObject({ code: "cloud-sign-in-required" });
    await syncPreflight(queue, remote, () => true, Date.now, cloudAccess);
    expect(remote.save).not.toHaveBeenCalled();
    expect(await queue.isPending("preflight-stress-gated")).toBe(true);
    allowed = true;
    await syncPreflight(queue, remote, () => true, Date.now, cloudAccess);
    expect(remote.save).toHaveBeenCalledOnce();
    expect(await queue.isPending("preflight-stress-gated")).toBe(false);
  } finally {
    await db.delete();
  }
});

it("queues a pre-flight teacher checkpoint offline and uploads the codebook version and report after reconnect", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const connectivity = connection(false);
  const data = { ...dexieRepositories(db), hash: { sha256: (value: Parameters<typeof codebookHash>[0]) => codebookHash(value, crypto.subtle) } };
  const documents = new Set<string>();
  const write = vi.fn<Parameters<typeof firestorePreflight>[0]["write"]>(async batch => {
    for (const doc of batch) documents.add(doc.path);
  });
  const remote = firestorePreflight({ exists: async path => documents.has(path), write },
    { ensureSignedIn: async () => ({ uid: "tester" }) }, async () => {});
  const queue = dexiePreflightQueue(db);
  const sync = createPreflightSync(queue, remote, connectivity);
  const stopSync = sync.start();
  try {
    const stores = dexiePreflight(db, sync.kick);
    const fixture = await preflightFixture(["perfect"], { stores, data, onDevice: true, connectivity });
    const job = fixture.start();
    await vi.waitFor(async () => {
      expect(await db.jobs.toArray()).toMatchObject([{ kind: "preflight-cloud", payloadRef: expect.stringMatching(/^run-/), status: "pending" }]);
    });
    expect(fixture.generated).toHaveLength(0);
    expect(fixture.progress.at(-1)?.wait).toBe("offline");
    expect(write).not.toHaveBeenCalled();

    connectivity.setOnline(true);
    const report = await job.result;
    expect(fixture.generated).toHaveLength(2);
    expect(await stores.versions.active("project")).not.toBeNull();
    await vi.waitFor(() => {
      expect([...documents].some(path => path.includes(`/compileReports/${report.id}`))).toBe(true);
      expect([...documents].some(path => path.includes("/codebookVersions/"))).toBe(true);
    });
    await vi.waitFor(async () => expect(await db.jobs.where("status").equals("pending").count()).toBe(0));
    expect(await db.jobs.where("status").equals("completed").count()).toBe(2);

    connectivity.setOnline(false);
    const offlineReport = await fixture.run();
    expect(fixture.generated).toHaveLength(2);
    expect(await db.jobs.where("status").equals("pending").toArray()).toMatchObject([{ kind: "preflight-report", payloadRef: offlineReport.id, status: "pending" }]);
    expect([...documents].some(path => path.includes(offlineReport.id))).toBe(false);
    connectivity.setOnline(true);
    await vi.waitFor(async () => expect(await db.jobs.where("status").equals("pending").count()).toBe(0));
    expect([...documents].some(path => path.includes(`/compileReports/${offlineReport.id}`))).toBe(true);
  } finally {
    stopSync();
    await db.delete();
  }
});

it("removes a cancelled offline checkpoint without starting a teacher request on reconnect", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const connectivity = connection(false);
  try {
    const fixture = await preflightFixture(["perfect"], { stores: dexiePreflight(db), onDevice: true, connectivity });
    const job = fixture.start();
    const cancelled = expect(job.result).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(async () => expect(await db.jobs.count()).toBe(1));
    job.cancel();
    await cancelled;
    await vi.waitFor(async () => expect(await db.jobs.count()).toBe(0));
    connectivity.setOnline(true);
    expect(fixture.generated).toHaveLength(0);
  } finally {
    await db.delete();
  }
});

it("persists Firestore jobs while offline and backs off to a five-attempt cap", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const connectivity = connection(false);
  const data = { ...dexieRepositories(db), hash: { sha256: (value: Parameters<typeof codebookHash>[0]) => codebookHash(value, crypto.subtle) } };
  try {
    const fixture = await preflightFixture(["perfect"], { stores: dexiePreflight(db), data, onDevice: true });
    await fixture.run();
    const save = vi.fn(async () => { throw Object.assign(new Error("Remote unavailable."), { code: "unavailable" }); });
    const queue = dexiePreflightQueue(db);
    let now = 100;
    const drain = () => syncPreflight(queue, { save }, connectivity.isOnline, () => now);
    await drain();
    expect(save).not.toHaveBeenCalled();
    expect(await db.jobs.count()).toBe(2);
    connectivity.setOnline(true);
    for (let attempt = 1; attempt <= 5; attempt++) {
      await drain();
      expect(save).toHaveBeenCalledTimes(attempt * 2);
      const nextAt = attempt < 5 ? now + 5_000 * 2 ** (attempt - 1) : 0;
      expect(await db.jobs.toArray()).toMatchObject(Array.from({ length: 2 }, () => ({
        attempts: attempt, nextAt, status: attempt < 5 ? "pending" : "blocked", lastErrorCode: "unavailable", lastAttemptAt: now,
      })));
      await drain();
      expect(save).toHaveBeenCalledTimes(attempt * 2);
      now = nextAt;
    }
    expect(await queue.pending(Number.MAX_SAFE_INTEGER)).toEqual([]);
  } finally {
    await db.delete();
  }
});

it("blocks permanent Firestore errors immediately, stores only a safe code and resets a blocked job", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const data = { ...dexieRepositories(db), hash: { sha256: (value: Parameters<typeof codebookHash>[0]) => codebookHash(value, crypto.subtle) } };
  try {
    await (await preflightFixture(["perfect"], { stores: dexiePreflight(db), data, onDevice: true })).run();
    const queue = dexiePreflightQueue(db);
    const code = "permission-denied";
    const raw = "Private value in transport error.";
    const save = vi.fn(async (): Promise<void> => { throw Object.assign(new Error(raw), { code }); });
    const drain = () => syncPreflight(queue, { save }, () => true, () => 123);
    await drain();
    await drain();
    expect(save).toHaveBeenCalledTimes(2);
    const jobs = await db.jobs.toArray();
    expect(jobs).toMatchObject(Array.from({ length: 2 }, () => ({
      status: "blocked", attempts: 1, lastErrorCode: code, lastAttemptAt: 123,
    })));
    expect(JSON.stringify(jobs)).not.toContain(raw);
    await queue.retry(jobs[0].id);
    expect(await db.jobs.get(jobs[0].id)).toMatchObject({ status: "pending", attempts: 0, nextAt: 0 });
    save.mockResolvedValue(undefined);
    await drain();
    expect(await db.jobs.get(jobs[0].id)).toMatchObject({ status: "completed", attempts: 1, lastAttemptAt: 123 });
  } finally {
    await db.delete();
  }
});

it("does not spend an attempt when a sync request encounters an offline wait", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const data = { ...dexieRepositories(db), hash: { sha256: (value: Parameters<typeof codebookHash>[0]) => codebookHash(value, crypto.subtle) } };
  try {
    await (await preflightFixture(["perfect"], { stores: dexiePreflight(db), data, onDevice: true })).run();
    const network = connection();
    const save = vi.fn(async () => {
      network.setOnline(false);
      throw Object.assign(new Error("Network changed."), { code: "unavailable" });
    });
    const queue = dexiePreflightQueue(db);
    const drain = () => syncPreflight(queue, { save }, network.isOnline, () => 456);
    await drain();
    await drain();
    expect(save).toHaveBeenCalledOnce();
    expect(await db.jobs.toArray()).toMatchObject(Array.from({ length: 2 }, () => ({
      attempts: 0, status: "pending", nextAt: 0,
    })));
    expect((await db.jobs.toArray()).every(job => !job.lastAttemptAt)).toBe(true);
  } finally {
    await db.delete();
  }
});

it.each([
  ["unavailable", "transient", "unavailable"], ["deadline-exceeded", "transient", "deadline-exceeded"],
  ["resource-exhausted", "transient", "resource-exhausted"], ["auth/network-request-failed", "transient", "network"],
  ["permission-denied", "permanent", "permission-denied"], ["unauthenticated", "permanent", "unauthenticated"],
  ["invalid-argument", "permanent", "invalid-argument"], ["failed-precondition", "permanent", "failed-precondition"],
  ["internal", "transient", "internal"], ["cancelled", "transient", "cancelled"], ["unknown", "transient", "unknown"],
  ["aborted", "transient", "aborted"], ["not-found", "permanent", "not-found"], ["already-exists", "permanent", "already-exists"],
  ["out-of-range", "permanent", "out-of-range"], ["unimplemented", "permanent", "unimplemented"], ["data-loss", "permanent", "data-loss"],
  ["real-text-in-cloud-prompt", "permanent", "real-text-in-cloud-prompt"], ["unrecognized", "permanent", "unknown"],
  ["offline", "offline", undefined],
])("classifies %s into a safe sync outcome", (code, kind, safeCode) => {
  expect(classifySyncError({ code, message: "Transport detail." })).toEqual(safeCode ? { kind, code: safeCode } : { kind });
});

it("brings legacy failed sync jobs into diagnostics with a safe unknown reason", async () => {
  const { default: Dexie } = await import("dexie");
  const name = crypto.randomUUID();
  const legacy = new Dexie(name);
  legacy.version(3).stores({ jobs: "id, kind, status, nextAt, [status+nextAt]" });
  const db = new LocalDatabase(name);
  try {
    await legacy.table("jobs").add({
      id: "old", kind: "preflight-stress", payloadRef: "legacy", status: "failed", attempts: 5, nextAt: 0,
    });
    legacy.close();
    expect(await db.jobs.get("old")).toMatchObject({ status: "blocked", lastErrorCode: "unknown", attempts: 5 });
    const queue = dexiePreflightQueue(db);
    const diagnostics = await new Promise<unknown>((resolve, reject) => {
      const stop = queue.subscribe(jobs => { stop(); resolve(jobs); }, () => { stop(); reject(new Error("Diagnostics failed.")); });
    });
    expect(diagnostics).toMatchObject([{ id: "old", kind: "preflight-stress", status: "blocked", lastErrorCode: "unknown" }]);
    expect(diagnostics).not.toContainEqual(expect.objectContaining({ payloadRef: "legacy" }));
  } finally {
    legacy.close();
    await db.delete();
  }
});

it("recovers a waiting pre-flight in a fresh instance and acknowledges the teacher job after it executes", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const reopened = new LocalDatabase(db.name);
  const firstNetwork = connection(false);
  const nextNetwork = connection(false);
  const hash = { sha256: (value: Parameters<typeof codebookHash>[0]) => codebookHash(value, crypto.subtle) };
  const originalCloudWait = dexieCloudWait(db, firstNetwork);
  const stopOriginalWait = originalCloudWait.start();
  const cloudWait = dexieCloudWait(reopened, nextNetwork);
  const stopWait = cloudWait.start();
  const save = vi.fn(async () => {});
  const sync = createPreflightSync(dexiePreflightQueue(reopened), { save }, nextNetwork);
  const stopSync = sync.start();
  try {
    const first = await preflightFixture(["perfect"], {
      stores: dexiePreflight(db), data: { ...dexieRepositories(db), hash }, onDevice: true,
      connectivity: firstNetwork,
    });
    const original = first.start();
    const abandoned = original.result.catch((error: unknown) => error);
    await vi.waitFor(async () => {
      expect(await db.jobs.toArray()).toMatchObject([{ kind: "preflight-cloud", status: "pending" }]);
    });
    expect(first.generated).toHaveLength(0);
    original.suspend();
    expect(await abandoned).toMatchObject({ name: "AbortError" });
    stopOriginalWait();
    db.close();

    const next = await preflightFixture(["perfect"], {
      stores: dexiePreflight(reopened, sync.kick), data: { ...dexieRepositories(reopened), hash },
      onDevice: true, connectivity: nextNetwork,
    });
    const pending = await next.compile.pending("project");
    expect(pending).toMatchObject({ stage: "generate", codebookId: "project:v1" });
    nextNetwork.setOnline(true);
    expect(await reopened.jobs.where("kind").equals("preflight-cloud").count()).toBe(1);
    expect(next.generated).toHaveLength(0);
    const generate = next.teacher.generate;
    const queuedDuringTeacher = vi.fn();
    vi.spyOn(next.teacher, "generate").mockImplementation(async (...args) => {
      queuedDuringTeacher(await reopened.jobs.where("kind").equals("preflight-cloud").count());
      return generate(...args);
    });
    const report = await next.compile.resumeSaved("project").result;
    expect(report.id).toBe(pending?.id);
    expect(next.generated).toHaveLength(2);
    expect(queuedDuringTeacher.mock.calls).toEqual([[1], [1]]);
    expect(await reopened.jobs.where("kind").equals("preflight-cloud").count()).toBe(0);
    expect(await next.compile.pending("project")).toBeUndefined();
    expect(await reopened.stressSets.count()).toBe(1);
    expect(await reopened.compileReports.count()).toBe(1);
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  } finally {
    stopOriginalWait();
    stopWait();
    stopSync();
    db.close();
    await reopened.delete();
  }
});

it("records a Firestore internal error, then retries after backoff and completes", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  try {
    const stores = dexiePreflight(db);
    await stores.synthetic.save({
      id: "stress", projectId: "project", codebookHash: "fixture", generatorVersion: "v1",
      train: [], val: [], teacherModels: { train: "fixture", val: "fixture" },
    });
    const remote = { save: vi.fn<() => Promise<void>>()
      .mockRejectedValueOnce(Object.assign(new Error("Transient test error."), { code: "internal" }))
      .mockResolvedValue(undefined) };
    const queue = dexiePreflightQueue(db);
    await syncPreflight(queue, remote, () => true, () => 100);
    expect(await db.jobs.get("preflight-stress-stress")).toMatchObject({
      status: "pending", attempts: 1, lastErrorCode: "internal", nextAt: 5_100,
    });
    await syncPreflight(queue, remote, () => true, () => 5_099);
    expect(remote.save).toHaveBeenCalledOnce();
    await syncPreflight(queue, remote, () => true, () => 5_100);
    expect(remote.save).toHaveBeenCalledTimes(2);
    expect(await db.jobs.get("preflight-stress-stress")).toMatchObject({ status: "completed", attempts: 2 });
  } finally {
    await db.delete();
  }
});

it("reopens a queued rewrite with its saved stress set, training evaluation and prompt ID", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const reopened = new LocalDatabase(db.name);
  const beforeReload = connection();
  const afterReload = connection(false);
  const hash = { sha256: (value: Parameters<typeof codebookHash>[0]) => codebookHash(value, crypto.subtle) };
  let stopWait: (() => void) | undefined;
  try {
    const original = await preflightFixture(["baseline", "improved", "worse"], {
      stores: dexiePreflight(db), data: { ...dexieRepositories(db), hash }, onDevice: true, connectivity: beforeReload,
    });
    const generate = original.teacher.generate;
    const savedTeacher = { models: ["gemini-before-reload", "gemini-fallback-before-reload"], usedFallback: true };
    vi.spyOn(original.teacher, "generate").mockImplementation(async (...args) => {
      const response = await generate(...args);
      return original.generated.length === 1
        ? { ...response, model: savedTeacher.models[1], provenance: savedTeacher }
        : response;
    });
    const evaluate = original.coder.code;
    vi.spyOn(original.coder, "code").mockImplementation(async (prompt, items, options) => {
      const result = await evaluate(prompt, items, options);
      if (prompt.id.endsWith("-v0") && items[0]?.rowId.startsWith("v")) beforeReload.setOnline(false);
      return result;
    });
    const job = original.start({ activate: false });
    const abandoned = job.result.catch((error: unknown) => error);
    await vi.waitFor(async () => expect(await original.compile.pending("project")).toMatchObject({ stage: "rewrite" }));
    expect(original.rewrites).toHaveLength(0);
    const [checkpoint] = await db.preflightRuns.toArray();
    const baselineId = `${checkpoint.id}-v0`;
    expect(checkpoint.waiting).toEqual({ stage: "rewrite", key: `${checkpoint.id}-v1` });
    expect(checkpoint.results.evaluation[baselineId].trainOutput.length).toBeGreaterThan(0);
    expect(checkpoint.results.stress.set.val.length).toBeGreaterThan(0);
    expect(checkpoint.results.generation.train.provenance).toEqual(savedTeacher);
    expect(checkpoint.results.stress.set.teacherRequests).toContainEqual(savedTeacher);
    job.suspend();
    expect(await abandoned).toMatchObject({ name: "AbortError" });
    db.close();

    stopWait = dexieCloudWait(reopened, afterReload).start();
    const next = await preflightFixture(["baseline", "improved", "worse"], {
      stores: dexiePreflight(reopened), data: { ...dexieRepositories(reopened), hash }, onDevice: true, connectivity: afterReload,
    });
    const coder = vi.spyOn(next.coder, "code");
    const recovered = next.compile.resumeSaved("project");
    await vi.waitFor(async () => expect(await next.compile.pending("project")).toMatchObject({ stage: "rewrite" }));
    afterReload.setOnline(true);
    const report = await recovered.result;
    expect(report.teacherRequests).toContainEqual(savedTeacher);
    expect(report.teacherModels).toEqual(expect.arrayContaining(savedTeacher.models));
    expect(report.teacherFallbackUsed).toBe(true);
    expect(report.id).toBe(checkpoint.id);
    expect(report.iterations[0].prompt.id).toBe(baselineId);
    expect(report.iterations[1].prompt.parentId).toBe(baselineId);
    expect(next.generated).toHaveLength(0);
    expect(coder.mock.calls.every(([prompt]) => prompt.id !== baselineId)).toBe(true);
    expect(next.rewrites.length).toBeGreaterThan(0);
    for (const request of next.rewrites) {
      for (const row of checkpoint.results.stress.set.val) {
        expect(request.userPrompt).not.toContain(row.text);
      }
    }
    expect(await next.stores.versions.active("project")).toBeNull();
    expect(await reopened.preflightRuns.count()).toBe(0);
    expect(await reopened.jobs.where("kind").equals("preflight-cloud").count()).toBe(0);
  } finally {
    stopWait?.();
    db.close();
    await reopened.delete();
  }
});

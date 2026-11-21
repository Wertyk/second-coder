import "fake-indexeddb/auto";
import { expect, it, vi } from "vitest";
import { deleteProject } from "../../src/application/usecases/deleteProject";
import { cloudTripwire } from "../../src/infrastructure/ai/guards/cloudTripwire";
import { inProcessLocks } from "../../src/infrastructure/browser/webLocks";
import { firestorePreflight } from "../../src/infrastructure/firebase/firestore/preflightStores";
import { createPreflightSync } from "../../src/infrastructure/firebase/firestore/preflightSync";
import { LocalDatabase } from "../../src/infrastructure/persistence/dexie/db";
import { dexiePreflightQueue } from "../../src/infrastructure/persistence/dexie/preflight";
import { dexieProjectDeletion } from "../../src/infrastructure/persistence/dexie/projectDeletion";
import { dexieRepositories } from "../../src/infrastructure/persistence/dexie/repositories";
import { connection, realProject } from "../fakes/coding";
import { entry } from "../fakes/fixtures";
import { preflightFixture } from "../fakes/preflight";
import { prediction, reliabilityFixture, setCodebook } from "../fakes/reliability";

const removedText = "This survey response contains private information that must be erased from the browser.";
const keptText = "A different respondent gave this unrelated answer which must stay on their own project.";

function deletion(db: LocalDatabase, kick = () => {}) {
  return deleteProject({ store: dexieProjectDeletion(db), lock: inProcessLocks(),
    clock: { now: () => 123 }, auth: { currentUid: () => "alice" }, kick });
}

it("cascades local project data, preserves independent copies and honors the ledger opt-in", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  try {
    const prompt = await realProject(db, [removedText], "remove");
    const survivor = await realProject(db, [keptText], "keep");
    await setCodebook(db, prompt);
    await setCodebook(db, survivor);
    const book = (await db.codebooks.get(prompt.codebookId))!;
    await db.codebooks.add({ ...book, id: "old-book", hash: "exclusive", version: 2 });
    const { service, config } = reliabilityFixture(db);
    await service.drawGoldSample("remove");
    await service.recordGoldLabel("remove", "remove:1", "AA");
    await db.labels.bulkAdd([prediction(prompt, "remove:1"), prediction(survivor, "keep:1")]);
    await service.completeIndependentRound("remove");
    await db.runs.add({ id: "coding", projectId: "remove", promptVersionId: prompt.id, status: "completed",
      cursor: 0, plan: [], batches: [], elapsedMs: 0, updatedAt: 1 });
    await db.consents.add({ id: "consent", projectId: "remove", rowIds: ["remove:1"], grantedAt: 10 });
    await db.preflightRuns.add({ id: "preflight", projectId: "remove", codebookId: book.id, config: config.get(), activate: true,
      results: { generation: {}, stress: {}, evaluation: {}, rewrite: {} } });
    const report = await (await preflightFixture(["perfect"])).run();
    await db.compileReports.add({ ...report, id: "report", projectId: "remove", codebookHash: book.hash, codebookId: book.id });
    const set = { id: "stress", projectId: "remove", codebookHash: book.hash, generatorVersion: "fixture", train: [], val: [],
      teacherModels: { train: "fixture", val: "fixture" } } as const;
    await db.stressSets.bulkAdd([
      { ...set, train: [], val: [] },
      { ...set, id: "cloned-stress", projectId: "keep", train: [], val: [] },
    ]);
    const example = { code: "AA", text: "Fictional answer", kind: "typical", split: "train", origin: "gen", rationale: "" } as const;
    await db.synthetic.bulkAdd([
      { ...example, id: "shared", codebookHash: book.hash }, { ...example, id: "unique", codebookHash: "exclusive" },
    ]);
    await db.jobs.bulkAdd([
      { id: "stress-job", kind: "preflight-stress", payloadRef: set.id, status: "pending", attempts: 0, nextAt: 0 },
      { id: "report-job", kind: "preflight-report", payloadRef: "report", status: "completed", attempts: 1, nextAt: 0 },
      { id: "coding-job", kind: "coding-demo", payloadRef: "coding", status: "pending", attempts: 0, nextAt: 0 },
      { id: "teacher-job", kind: "preflight-cloud", payloadRef: "preflight", status: "pending", attempts: 0, nextAt: 0 },
      { id: "kept-job", kind: "preflight-stress", payloadRef: "cloned-stress", status: "pending", attempts: 0, nextAt: 0 },
    ]);
    await db.ledger.bulkAdd([
      { ...entry(), id: 1, projectId: "remove" }, { ...entry(), id: 2, projectId: "keep" }, { ...entry(), id: 3 },
    ]);

    const remove = deletion(db);
    await remove("remove", { clearLedger: true, deleteCloudCopies: false });
    expect(await db.projects.toCollection().primaryKeys()).toEqual(["keep"]);
    expect(await db.rows.toCollection().primaryKeys()).toEqual(["keep:1"]);
    expect(await db.labels.toCollection().primaryKeys()).toEqual(["prediction:keep:1"]);
    expect(await db.promptVersions.toCollection().primaryKeys()).toEqual([survivor.id]);
    expect(await db.codebooks.toCollection().primaryKeys()).toEqual([survivor.codebookId]);
    expect(await db.stressSets.toCollection().primaryKeys()).toEqual(["cloned-stress"]);
    expect(await db.synthetic.toCollection().primaryKeys()).toEqual(["shared"]);
    expect(await db.jobs.toCollection().primaryKeys()).toEqual(["kept-job"]);
    for (const table of [db.runs, db.consents, db.goldSamples, db.preflightRuns, db.compileReports]) expect(await table.count()).toBe(0);
    expect(await db.ledger.toCollection().primaryKeys()).toEqual([2, 3]);

    await remove("keep", { clearLedger: false, deleteCloudCopies: false });
    expect(await db.ledger.toCollection().primaryKeys()).toEqual([2, 3]);
    expect(await db.synthetic.count()).toBe(0);
  } finally {
    await db.delete();
  }
});

it("persists a cloud erasure while offline and deletes descendants before parents on reconnect", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const network = connection(false);
  const root = "users/alice/projects/remove";
  const report = `${root}/compileReports/report`;
  const set = `${root}/syntheticSets/set-train`;
  const documents = new Set([root, report, `${report}/iterations/0`, set, `${set}/examples/t001`, `${root}/codebookVersions/version`]);
  const list = vi.fn(async (path: string) => [...documents].filter(doc => doc.startsWith(`${path}/`) && !doc.slice(path.length + 1).includes("/")));
  const remove = vi.fn(async (paths: readonly string[]) => {
    for (const path of paths) {
      expect([...documents].some(doc => doc.startsWith(`${path}/`))).toBe(false);
      documents.delete(path);
    }
  });
  const writer = { exists: async () => false, write: vi.fn(async () => {}), list, remove };
  const remote = firestorePreflight(writer, { ensureSignedIn: async () => ({ uid: "alice" }) }, async () => {});
  const queue = dexiePreflightQueue(db);
  const sync = createPreflightSync(queue, remote, network);
  const stop = sync.start();
  try {
    await realProject(db, [removedText], "remove");
    await deletion(db, sync.kick)("remove", { clearLedger: false, deleteCloudCopies: true });
    expect(await db.projects.get("remove")).toBeUndefined();
    expect(await queue.pending()).toMatchObject([{ kind: "project-delete", projectId: "remove", attempts: 0 }]);
    expect(list).not.toHaveBeenCalled();
    network.setOnline(true);
    await vi.waitFor(async () => {
      expect(documents.size).toBe(0);
      expect(await db.jobs.toArray()).toMatchObject([{ kind: "project-delete", status: "completed", attempts: 1 }]);
    });
    expect(remove.mock.lastCall).toEqual([[root]]);
    expect(writer.write).not.toHaveBeenCalled();
  } finally {
    stop();
    await db.delete();
  }
});

it("refreshes the tripwire after erasure and still blocks surviving survey rows", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  try {
    await realProject(db, [removedText], "remove");
    await realProject(db, [keptText], "keep");
    const { rows, projects } = dexieRepositories(db);
    const guard = cloudTripwire(projects, rows);
    await expect(guard([removedText])).rejects.toMatchObject({ code: "real-text-in-cloud-prompt" });
    await deletion(db)("remove", { clearLedger: false, deleteCloudCopies: false });
    await expect(guard([removedText])).resolves.toBeUndefined();
    await expect(guard([keptText])).rejects.toMatchObject({ code: "real-text-in-cloud-prompt" });
  } finally {
    await db.delete();
  }
});

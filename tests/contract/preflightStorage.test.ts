import { codebookJson } from "../../src/infrastructure/io/codebookJson";
import "fake-indexeddb/auto";
import Dexie from "dexie";
import { expect, it, vi } from "vitest";
import { importDataset } from "../../src/application/usecases/importDataset";
import { webLocks } from "../../src/infrastructure/browser/webLocks";
import { editCodebook } from "../../src/application/usecases/editCodebook";
import { codebookHash } from "../../src/domain/codebook/hash";
import { dexiePreflight, dexiePreflightQueue } from "../../src/infrastructure/persistence/dexie/preflight";
import { LocalDatabase } from "../../src/infrastructure/persistence/dexie/db";
import { dexieRepositories } from "../../src/infrastructure/persistence/dexie/repositories";
import { syncPreflight } from "../../src/infrastructure/firebase/firestore/preflightSync";
import { firestorePreflight, type DocumentFields } from "../../src/infrastructure/firebase/firestore/preflightStores";
import { preflightFixture } from "../fakes/preflight";
import { book } from "../fakes/fixtures";

const realTexts = [
  "An unpublished record of private respondent experiences with the organization and its clients.",
  "Confidential write-in survey answer containing a respondent's personal details and private feedback.",
];

it.each([{ n: 0, accuracy: 0 }, { n: 5, accuracy: null }])("refuses to write an iteration without measured validation accuracy (%j)", async patch => {
  const fixture = await preflightFixture(["perfect"]);
  const report = await fixture.run();
  const selected = (await fixture.stores.versions.active("project"))!;
  Object.assign(report.iterations[0].val, patch);
  const writer = { exists: async () => false, write: vi.fn(async () => {}) };
  const remote = firestorePreflight(writer, { ensureSignedIn: async () => ({ uid: "alice" }) }, async () => {});
  await expect(remote.save({ id: "job", kind: "report", result: { report, selected, codebook: book } }))
    .rejects.toThrow(/validation support|validation accuracy/i);
  expect(writer.write).not.toHaveBeenCalled();
});

it("recalibrates an existing report and its active prompt from the stored validation metrics", async () => {
  const fixture = await preflightFixture(["val-only-weak"]);
  const { validationWatchlist: _watchlist, ...report } = await fixture.run();
  const selected = (await fixture.stores.versions.active("project"))!;
  const validation = report.iterations[0].val;
  const threshold = { levels: ["high", "medium", "low"], pooledAcc: validation.accuracy, coverage: 1 };
  const name = "preflight-routing-upgrade";
  const legacy = new Dexie(name);
  legacy.version(2).stores({
    projects: "id, kind",
    compileReports: "id, projectId, codebookHash",
    promptVersions: "id, codebookHash, [codebookHash+version], parentId",
  });
  const db = new LocalDatabase(name);
  try {
    await legacy.table("projects").add({
      id: "project", kind: "REAL", activeCodebookId: report.codebookId, activePromptVersionId: selected.id,
    });
    await legacy.table("compileReports").add({ ...report, threshold });
    await legacy.table("promptVersions").add({ ...selected, threshold });
    legacy.close();
    const stores = dexiePreflight(db);
    const expected = { levels: ["high"], pooledAcc: 1, coverage: validation.calibration.high.n / validation.n };
    expect(await stores.reports.latest("project")).toMatchObject({
      threshold: expected,
      validationWatchlist: [{ code: "AA", support: validation.perCode.AA.support }],
    });
    expect(await stores.versions.active("project")).toMatchObject({ id: selected.id, threshold: expected });
  } finally {
    legacy.close();
    await db.delete();
  }
});

it("stores the full report in Dexie and syncs only allow-listed codebook or synthetic documents", async () => {
  const db = new LocalDatabase("preflight-storage");
  try {
    const data = dexieRepositories(db);
    const hash = { sha256: (value: typeof book) => codebookHash(value, crypto.subtle) };
    const stores = dexiePreflight(db);
    const fixture = await preflightFixture(["baseline", "improved", "worse"], { stores, data: { ...data, hash } });
    const importSurvey = importDataset({
      ...data, lock: webLocks, ids: { next: () => crypto.randomUUID() },
      csv: {
        async parse() { return { ok: true, value: { headers: ["answer"], records: realTexts.map(answer => ({ answer })) } }; },
        async preview() { throw new Error("Not used."); },
      },
    });
    await importSurvey.commit(new File([], "survey.csv"), "answer");
    expect((await data.projects.list()).filter(project => project.kind === "REAL")).toHaveLength(2);
    const project = await data.projects.get("project");
    await data.rows.addMany((await data.rows.list((await data.projects.list()).find(item => item.id !== project?.id)!.id))
      .map(row => ({ ...row, id: crypto.randomUUID(), projectId: "project" })));
    expect(await data.rows.count("project")).toBe(2);

    const report = await fixture.run();
    const selected = await stores.versions.active("project");
    expect(selected?.threshold).toEqual(report.threshold);
    expect((await stores.reports.latest("project"))?.iterations[0].val).toEqual(report.iterations[0].val);

    const written = new Map<string, DocumentFields>();
    const remote = firestorePreflight({
      async exists(path) { return written.has(path); },
      async write(documents) {
        expect(documents.length).toBeLessThanOrEqual(500);
        for (const { path, fields } of documents) {
          expect(written.has(path)).toBe(false);
          written.set(path, fields);
        }
      },
    }, { ensureSignedIn: async () => ({ uid: "alice" }) }, async () => {});
    const queue = dexiePreflightQueue(db);
    const jobs = await queue.pending();
    expect(jobs).toHaveLength(2);
    await syncPreflight(queue, remote);
    expect(await queue.pending()).toEqual([]);
    for (const job of jobs) await remote.save(job);
    expect(written.size).toBe(report.syntheticCount + 2 + report.iterations.length * 2 + 1);

    const norm = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
    for (const [path, fields] of written) {
      expect(path).toMatch(/^users\/alice\/projects\/project\/(codebookVersions|compileReports|syntheticSets)\//);
      const value = norm(JSON.stringify(fields));
      for (const row of realTexts.map(norm)) {
        for (let i = 0; i <= row.length - 20; i++) expect(value).not.toContain(row.slice(i, i + 20));
      }
      expect(value).not.toMatch(/"calibration"|"percode"|"rows"|"ledger"/);
    }
    expect(written.get(`users/alice/projects/project/codebookVersions/${selected?.id}`)).toMatchObject({
      version: 2, author: "teacher", syntheticMetrics: { routeLevels: ["high"], routePooledAcc: 1 },
    });

    const editor = editCodebook({ ...data, hash, codebookJson });
    await editor.save("project", { ...book, primaryRule: "Choose by impact." }, project!.activeCodebookId);
    expect(await stores.versions.active("project")).toBeNull();
    await expect(stores.versions.activate("project", report.id)).rejects.toThrow(/Codebook changed/);
  } finally {
    await db.delete();
  }
});

it("reuses stress answers by codebook hash and generator version while syncing under each project", async () => {
  const { makeVersion } = await import("../../src/application/usecases/editCodebook");
  const db = new LocalDatabase(crypto.randomUUID());
  try {
    const data = { ...dexieRepositories(db), hash: { sha256: (value: typeof book) => codebookHash(value, crypto.subtle) } };
    const stores = dexiePreflight(db);
    const fixture = await preflightFixture(["perfect"], { stores, data, onDevice: true });
    const original = await fixture.run();
    await data.projects.add({ id: "second", name: "Second project", kind: "REAL", activeCodebookId: null });
    await data.codebooks.append(makeVersion("second", book, 1, original.codebookHash));
    const reused = await fixture.compile.start("second").result;
    expect(fixture.generated).toHaveLength(2);
    expect(reused.syntheticCount).toBe(original.syntheticCount);
    const sets = await db.stressSets.toArray();
    expect(sets.map(set => set.projectId).sort()).toEqual(["project", "second"]);
    expect(sets[0].train).toEqual(sets[1].train);
    expect(sets[0].val).toEqual(sets[1].val);
    expect(await stores.synthetic.get("second", original.codebookHash, "different-generator")).toBeUndefined();
    const paths: string[] = [];
    const remote = firestorePreflight({
      exists: async () => false,
      async write(documents) { paths.push(...documents.map(doc => doc.path)); },
    }, { ensureSignedIn: async () => ({ uid: "tester" }) }, async () => {});
    await syncPreflight(dexiePreflightQueue(db), remote);
    for (const id of ["project", "second"]) {
      expect(paths.some(path => path.startsWith(`users/tester/projects/${id}/syntheticSets/`))).toBe(true);
    }
  } finally {
    await db.delete();
  }
});

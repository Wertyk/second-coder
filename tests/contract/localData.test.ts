import { codebookJson } from "../../src/infrastructure/io/codebookJson";
import "fake-indexeddb/auto";
import { readFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { importDataset } from "../../src/application/usecases/importDataset";
import { webLocks } from "../../src/infrastructure/browser/webLocks";
import { papaparseCsv } from "../../src/infrastructure/io/papaparseCsv";
import { LocalDatabase } from "../../src/infrastructure/persistence/dexie/db";
import { dexieRepositories } from "../../src/infrastructure/persistence/dexie/repositories";
import { entry } from "../fakes/fixtures";

async function fixture(name: string) {
  const content = await readFile(new URL(`../fixtures/${name}`, import.meta.url), "utf8");
  return Object.assign(new Blob([content]), { name });
}

it.each([
  ["bom.csv", ["id", "text"], [{ id: "1", text: "Fictional answer" }]],
  ["multiline.csv", ["id", "text"], [{ id: "1", text: 'first line\n"second line"' }]],
  ["semicolon.csv", ["id", "text"], [{ id: "1", text: "A, B" }]],
  ["empty-lines.csv", ["id", "text"], [{ id: "1", text: "one" }, { id: "", text: "" }, { id: "2", text: "two" }]],
])("parses %s and previews the same fields", async (name, headers, records) => {
  const file = await fixture(name);
  expect(await papaparseCsv.parse(file)).toEqual({ ok: true, value: { headers, records } });
  expect(await papaparseCsv.preview(file)).toEqual({ ok: true, value: { headers, records, rowCount: records.length } });
});

it.each([
  ["", "empty-file"], [",\n1,2", "no-columns"], ['id,text\n1,"unterminated', "parse-error"],
])("reports a typed parse result for %j", async (contents, error) => {
  expect(await papaparseCsv.parse(new File([contents], "bad.csv"))).toEqual({ ok: false, error });
});

it("reloads 500 rows through a fresh Dexie connection and observes cross-connection ledger writes", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const repositories = dexieRepositories(db);
  const importer = importDataset({ ...repositories, lock: webLocks, csv: papaparseCsv, ids: { next: () => "reload" } });
  const file = await fixture("500-rows.csv");
  expect(await importer.preview(file)).toMatchObject({ value: { rowCount: 500, records: expect.arrayContaining([{ id: "5", text: "Fictional row 5" }]) } });
  expect(await importer.commit(file, "text")).toMatchObject({ ok: true, counts: { imported: 500 } });
  db.close();

  const reloaded = new LocalDatabase(db.name);
  const otherTab = new LocalDatabase(db.name);
  try {
    const reader = dexieRepositories(reloaded);
    expect(await reader.projects.list()).toMatchObject([{ id: "reload", kind: "REAL" }]);
    const rows = await reader.rows.list("reload");
    expect(rows).toHaveLength(500);
    expect(rows.at(-1)).toMatchObject({ ordinal: 500, text: "Fictional row 500" });
    const update = vi.fn();
    const stop = reader.ledger.subscribe(update);
    await vi.waitFor(() => expect(update).toHaveBeenCalledWith([]));
    const { id, ...metadata } = entry({ items: 2 });
    expect(id).toBe(1);
    await dexieRepositories(otherTab).ledger.append(metadata);
    await vi.waitFor(() => expect(update).toHaveBeenLastCalledWith([{ id: expect.any(Number), ...metadata }]));
    stop();
  } finally {
    otherTab.close();
    await reloaded.delete();
  }
});

it("rolls back projects and rows together on failure", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const data = dexieRepositories(db);
  try {
    const file = await fixture("semicolon.csv");
    const importer = importDataset({ ...data, lock: webLocks, csv: papaparseCsv, ids: { next: () => "atomic" },
      rows: { ...data.rows, addMany: async rows => {
        await data.rows.addMany(rows);
        throw new Error("Write failed.");
      } },
    });
    await expect(importer.commit(file, "text")).rejects.toThrow("Write failed.");
    expect(await data.projects.list()).toEqual([]);
    expect(await data.rows.list("atomic")).toEqual([]);
  } finally {
    await db.delete();
  }
});

it("serializes competing codebook saves and persists immutable version history", async () => {
  const { editCodebook } = await import("../../src/application/usecases/editCodebook");
  const { codebookHash } = await import("../../src/domain/codebook/hash");
  const { book } = await import("../fakes/fixtures");
  const db = new LocalDatabase(crypto.randomUUID());
  const otherTab = new LocalDatabase(db.name);
  const data = dexieRepositories(db);
  const hash = { sha256: (value: typeof book) => codebookHash(value, crypto.subtle) };

  try {
    await data.projects.add({ id: "survey", name: "Survey", kind: "REAL", activeCodebookId: null });
    const editor = editCodebook({ ...data, hash, codebookJson });
    const first = await editor.save("survey", book, null);
    if (!first.ok) throw new Error("Initial save failed.");
    const otherEditor = editCodebook({ ...dexieRepositories(otherTab), hash, codebookJson });
    const concurrent = await Promise.all([
      editor.save("survey", { ...book, name: "First change" }, first.head.id),
      otherEditor.save("survey", { ...book, name: "Second change" }, first.head.id),
    ]);
    expect(concurrent.filter(result => result.ok)).toHaveLength(1);
    expect(concurrent.filter(result => !result.ok)).toEqual([{ ok: false, error: "stale-codebook" }]);
    expect((await otherEditor.load("survey")).history).toMatchObject([{ version: 2 }, { version: 1, json: { name: book.name } }]);
  } finally {
    otherTab.close();
    await db.delete();
  }
});

it("falls back to local main-thread parsing when a large-file worker fails to start", async () => {
  const terminate = vi.fn();
  const attempted = vi.fn();
  class UnavailableWorker {
    terminate = terminate;
    onerror?: () => void;

    postMessage() {
      attempted();
      queueMicrotask(() => this.onerror?.());
    }
  }
  vi.stubGlobal("Worker", UnavailableWorker);
  try {
    const file = { name: "large.csv", size: 5_000_001, text: async () => "id,text\n1,Fictional response\n" };
    expect(await papaparseCsv.parse(file)).toMatchObject({ ok: true, value: { records: [{ id: "1", text: "Fictional response" }] } });
    expect(attempted).toHaveBeenCalledOnce();
    expect(terminate).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("reports orphaned pending calls as interrupted from a fresh Dexie connection", async () => {
  const { getLedgerSummary } = await import("../../src/application/usecases/getLedgerSummary");
  const db = new LocalDatabase(crypto.randomUUID());
  const ledger = dexieRepositories(db).ledger;
  const local = { ts: 10, feature: "coding", instance: "localCoder", mode: "only_on_device",
    dataClass: "REAL", items: 2, chars: 100 } as const;
  const id = await ledger.begin(local);
  const cloudId = await ledger.begin({ ...local, mode: "prefer_on_device" });
  expect(await ledger.list()).toMatchObject([{ id: cloudId, status: "pending" }, { id, status: "pending" }]);
  db.close();

  const reopened = new LocalDatabase(db.name);
  try {
    const ledger = dexieRepositories(reopened).ledger;
    const { entries, summary } = await getLedgerSummary(ledger).list();
    expect(entries).toMatchObject([
      { id: cloudId, status: "interrupted", inferenceSource: null },
      { id, status: "interrupted", inferenceSource: null },
    ]);
    expect(summary).toMatchObject({ byStatus: { pending: 0, interrupted: 2 }, interruptedRealCloudCalls: 1, realRowsLeftDevice: 0 });
    expect(await getLedgerSummary(ledger).exportJson()).toContain('"status": "interrupted"');
  } finally {
    await reopened.delete();
  }
});

it("keeps pending calls live across connections until their page session ends", async () => {
  const sessions = new Set<string>();
  vi.stubGlobal("navigator", { locks: {
    async request(name: string, hold: () => Promise<void>) {
      sessions.add(name);
      try { await hold(); } finally { sessions.delete(name); }
    },
    async query() { return { held: [...sessions].map(name => ({ name })) }; },
  } });
  const live = new LocalDatabase(crypto.randomUUID());
  const otherTab = new LocalDatabase(live.name);
  try {
    const id = await dexieRepositories(live).ledger.begin({
      ts: 10, feature: "coding", instance: "teacher", mode: "only_in_cloud",
      dataClass: "SYNTHETIC", items: 2, chars: 100,
    });
    const lookup = dexieRepositories(otherTab).ledger;
    expect(await lookup.list()).toMatchObject([{ id, status: "pending" }]);
    sessions.clear(); // The browser releases the lock when the owning page is gone.
    expect(await lookup.list()).toMatchObject([{ id, status: "interrupted" }]);
  } finally {
    otherTab.close();
    await live.delete();
    vi.unstubAllGlobals();
  }
});

it.each(["focus", "visibility", "poll"] as const)("refreshes a closed tab's pending ledger entry on %s", async trigger => {
  const held = new Set<string>();
  vi.stubGlobal("navigator", { locks: {
    async request(name: string, hold: () => Promise<void>) {
      held.add(name);
      try { await hold(); } finally { held.delete(name); }
    },
    async query() { return { held: [...held].map(name => ({ name })) }; },
  } });
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });

  const writer = new LocalDatabase(crypto.randomUUID());
  const reader = new LocalDatabase(writer.name);
  let unsubscribe: (() => void) | undefined;
  try {
    const id = await dexieRepositories(writer).ledger.begin({
      ts: 10, feature: "coding", instance: "teacher", mode: "only_in_cloud",
      dataClass: "SYNTHETIC", items: 2, chars: 100,
    });
    const updates = vi.fn();
    unsubscribe = dexieRepositories(reader).ledger.subscribe(updates);
    await vi.waitFor(() => expect(updates).toHaveBeenLastCalledWith([expect.objectContaining({ id, status: "pending" })]));

    held.clear(); // Browser tab termination drops the lock without an IndexedDB write.
    if (trigger === "focus") window.dispatchEvent(new Event("focus"));
    if (trigger === "visibility") document.dispatchEvent(new Event("visibilitychange"));
    if (trigger === "poll") await vi.advanceTimersByTimeAsync(5_000);

    await vi.waitFor(() => expect(updates).toHaveBeenLastCalledWith([expect.objectContaining({ id, status: "interrupted" })]));
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    unsubscribe?.();
    writer.close();
    await reader.delete();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each(["id,text\nrepeated,First\nrepeated,Second", "id,text\n2,First\n,Second", "id,text\nrepeated,First\nrepeated,"])(
  "rejects non-unique IDs in %j before saving a REAL project",
  async contents => {
    const db = new LocalDatabase(crypto.randomUUID());
    try {
      const repo = dexieRepositories(db);
      const importer = importDataset({ ...repo, csv: papaparseCsv, lock: webLocks, ids: { next: () => "duplicate" } });
      expect(await importer.commit(new File([contents], "duplicate.csv"), "text", "id")).toEqual({ ok: false, error: "duplicate-row-id" });
      expect(await repo.projects.list()).toEqual([]);
      expect(await repo.rows.count("duplicate")).toBe(0);
    } finally { await db.delete(); }
  },
);

it("rejects using the response column as the exported row ID", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  try {
    const repo = dexieRepositories(db);
    const importer = importDataset({ ...repo, csv: papaparseCsv, lock: webLocks, ids: { next: () => "same-column" } });
    const file = new File(["text\nAn answer stays private"], "private.csv");
    expect(await importer.commit(file, "text", "text")).toEqual({ ok: false, error: "invalid-id-column" });
    expect(await repo.projects.list()).toEqual([]);
  } finally { await db.delete(); }
});

import { codebookJson } from "../../src/infrastructure/io/codebookJson";
import { expect, it } from "vitest";
import { editCodebook } from "../../src/application/usecases/editCodebook";
import { importDataset } from "../../src/application/usecases/importDataset";
import { loadDemoDataset, DEMO_NAME } from "../../src/application/usecases/loadDemoDataset";
import { getLedgerSummary } from "../../src/application/usecases/getLedgerSummary";
import { prepareDeviceModel } from "../../src/application/usecases/prepareDeviceModel";
import { book, entry } from "../fakes/fixtures";
import { fakeData, fakeDevice, fakeLedger } from "../fakes/local";

const csv = {
  preview: async () => ({ ok: true as const, value: {
    headers: ["answer"], records: [{ answer: "A" }], rowCount: 1,
  } }),
  parse: async () => ({ ok: true as const, value: {
    headers: ["answer"], records: [{ answer: "A" }, { answer: " " }, { answer: "12345" }],
  } }),
};
const file = { name: "survey.csv", size: 12, text: async () => "" };

it("previews without writes and commits a REAL project with the chosen column", async () => {
  const data = fakeData();
  const importer = importDataset({ ...data, csv, maxChars: 4 });
  expect(await importer.preview(file)).toMatchObject({ ok: true, value: { headers: ["answer"] } });
  expect(await data.projects.list()).toEqual([]);
  expect(await importer.commit(file, "missing")).toEqual({ ok: false, error: "invalid-column" });
  const result = await importer.commit(file, "answer");
  expect(result).toMatchObject({ ok: true, project: { name: "survey", kind: "REAL" },
    counts: { imported: 2, skippedEmpty: 1, truncated: 1 } });
  expect(await data.rows.list("project-1")).toMatchObject([{ ordinal: 1, text: "A" }, { ordinal: 3, text: "1234", truncated: true }]);
});

it("returns a typed missing demo result and loads a fictional project with its codebook", async () => {
  const data = fakeData();
  const absent = loadDemoDataset({ ...data, csv, demo: { load: async () => null } });
  expect(await absent()).toEqual({ ok: false, error: "demo-not-available" });
  expect(await data.projects.list()).toEqual([]);
  const load = loadDemoDataset({ ...data, csv: {
    ...csv, parse: async () => ({ ok: true, value: { headers: ["row_id", "text"], records: [{ row_id: "r007", text: "Fictional response." }] } }),
  }, demo: { load: async () => ({ responses: file, codebook: book }) } });
  expect(await load()).toMatchObject({ ok: true, project: { name: DEMO_NAME, kind: "DEMO" } });
  expect(await data.rows.list("project-1")).toMatchObject([{ synthetic: true, sourceId: "r007" }]);
  expect(await data.codebooks.head("project-1")).toMatchObject({ version: 1, hash: expect.stringMatching(/^[a-f0-9]{64}$/) });
});

it("stores immutable versions only when content changes", async () => {
  const data = fakeData();
  await data.projects.add({ id: "p", name: "P", kind: "REAL", activeCodebookId: null });
  const editor = editCodebook({ ...data, codebookJson });
  expect(await editor.load("p")).toMatchObject({ head: null, history: [] });
  const first = await editor.save("p", book, null);
  expect(first).toMatchObject({ ok: true, changed: true, head: { version: 1 } });
  if (!first.ok) throw new Error("Codebook save failed.");
  const same = await editor.save("p", { ...book, version: 99, hash: "ignored" }, first.head.id);
  expect(same).toMatchObject({ ok: true, changed: false, head: { version: 1 } });
  expect(await editor.save("p", { ...book, name: "Changed" }, null)).toMatchObject({ ok: false, error: "stale-codebook" });
  const next = await editor.save("p", { ...book, name: "Changed" }, first.head.id);
  expect(next).toMatchObject({ ok: true, changed: true, head: { version: 2 } });
  expect((await editor.load("p")).history.map(version => version.json.name)).toEqual(["Changed", book.name]);
});

it("exposes the device snapshot and forwards state transitions and downloads", async () => {
  const device = fakeDevice({ kind: "downloadable" });
  const model = prepareDeviceModel(device);
  expect(await model.check()).toEqual({ kind: "downloadable" });
  const states: string[] = [];
  const stop = model.subscribe(() => states.push(model.state().kind));
  await model.requestDownload();
  expect(states).toEqual(["downloading"]);
  stop();
});

it("refreshes the actual privacy totals when ledger entries change", async () => {
  const ledger = fakeLedger();
  const query = getLedgerSummary(ledger);
  expect((await query.list()).summary.realRowsLeftDevice).toBe(0);
  const totals: number[] = [];
  const stop = query.subscribe(snapshot => totals.push(snapshot.summary.realRowsLeftDevice));
  await ledger.append(entry({ items: 4, inferenceSource: "in_cloud" }));
  expect(totals).toEqual([0, 4]);
  stop();
});

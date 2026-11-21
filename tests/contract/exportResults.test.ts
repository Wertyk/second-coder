import { allowCloud } from "../fakes/ai";
import "fake-indexeddb/auto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import type { CodingLabel } from "../../src/application/ports/codingRun";
import { expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ReliabilityCertificate } from "../../src/presentation/components/reliability/Certificate";
import { exportResults } from "../../src/application/usecases/exportResults";
import { loadRecordedPreflight } from "../../src/infrastructure/io/recordedPreflight";
import { LocalDatabase } from "../../src/infrastructure/persistence/dexie/db";
import { dexieReliability } from "../../src/infrastructure/persistence/dexie/reliability";
import { dexieLedger } from "../../src/infrastructure/persistence/dexie/ledgerRepository";

import { dexiePreflight } from "../../src/infrastructure/persistence/dexie/preflight";
import { codeIds, REVIEWED_AI_CODER, INVALID_CODE, type Label } from "../../src/domain/codebook/types";
import { markDemo } from "../../src/domain/privacy/brands";
import { drawSample } from "../../src/domain/reliability/gold";
import { preflightFixture } from "../fakes/preflight";
import { prediction, reliabilityFixture } from "../fakes/reliability";
import { importDataset } from "../../src/application/usecases/importDataset";
import { loadDemoDataset } from "../../src/application/usecases/loadDemoDataset";
import { generateMethods } from "../../src/application/usecases/generateMethods";
import { webLocks } from "../../src/infrastructure/browser/webLocks";
import { papaparseCsv } from "../../src/infrastructure/io/papaparseCsv";
import { codebookJson } from "../../src/infrastructure/io/codebookJson";
import { dexieRepositories } from "../../src/infrastructure/persistence/dexie/repositories";
import { codebookHash } from "../../src/domain/codebook/hash";
import { codingConfig } from "../fakes/coding";
import { book as rawBook, entry } from "../fakes/fixtures";

const path = new URL("../fixtures/export-sample/", import.meta.url);
const header = "row_id,ordinal,in_gold_sample,consented,gold_independent,gold_adjudicated,nano,nano_confidence,nano_source,nano_prompt_version,auditor,auditor_model,nano_routing,final_code,final_source";

async function fixture(kind: "DEMO" | "REAL" = "DEMO") {
  const test = await preflightFixture(["baseline", "improved"], { onDevice: true });
  const report = await test.run();
  const prompt = await test.stores.versions.active("project");
  const db = new LocalDatabase(`export-${crypto.randomUUID()}`);
  const projectId = "project";
  const rowText = 'Private account, "double quoted"\r\nand intentionally distinctive survey response.';
  const rows = Array.from({ length: 240 }, (_, i) => ({
    id: `project:${i + 1}`, sourceId: i === 0 && kind === "REAL" ? 'r,"1"' : `r${String(i + 1).padStart(3, "0")}`,
    projectId, ordinal: i + 1, text: markDemo(i ? `Private response number ${i} with locally stored text.` : rowText),
    synthetic: true as const,
  }));
  const codes = codeIds(rawBook);
  const gold = drawSample(rows, 60, 42);
  const samples = new Set(gold.map(row => row.id));
  const bookVersion = { id: report.codebookId, projectId, hash: report.codebookHash, version: 1,
    json: { ...rawBook, version: 1, hash: report.codebookHash } };
  const project = { id: projectId, name: "Demo Results", kind, activeCodebookId: bookVersion.id, activePromptVersionId: prompt!.id };
  if (kind === "REAL") {
    const repo = dexieRepositories(db);
    const importer = importDataset({ ...repo, lock: webLocks, csv: papaparseCsv, ids: { next: () => projectId } });
    const quote = (value: string) => '"' + value.replaceAll('"', '""') + '"';
    const csv = ["id,text", ...rows.map(row => [quote(row.sourceId), quote(row.text)].join(","))].join("\r\n");
    expect(await importer.commit(new File([csv], "Demo Results.csv"), "text", "id")).toMatchObject({ ok: true });
    await db.projects.put(project);
  } else {
    await db.projects.add(project);
    await db.rows.bulkAdd([...rows].reverse());
  }
  await db.codebooks.add(bookVersion);
  await db.promptVersions.add(prompt!);
  // Exercise redaction even when a researcher copied a response into an example.
  const contaminated = structuredClone(report);
  if (kind === "REAL") contaminated.iterations[0].prompt.systemPrompt += rowText;
  await db.compileReports.add(contaminated);
  await db.goldSamples.add({ projectId, rowIds: [...samples], source: "ai_reviewed", codebookId: bookVersion.id, seed: 42, minimum: 60 });
  const nano = rows.map(row => prediction(prompt!, row.id, {
    code: (row.ordinal - 1) % 37 === 0 ? INVALID_CODE : codes[(row.ordinal - 1 + Number((row.ordinal - 1) % 7 === 0)) % codes.length],
    routing: (row.ordinal - 1) % 4 === 0 || (row.ordinal - 1) % 37 === 0 ? "review" : "auto",
    model: "Gemini Nano",
  }));
  const reference = gold.map<Label>(({ id, ordinal }) => ({
    id: `gold-${id}`, rowId: id, code: codes[(ordinal - 1) % codes.length], codebookHash: bookVersion.hash,
    coder: REVIEWED_AI_CODER, round: "independent" as const, createdAt: 100,
  }));
  const audited = gold.slice(0, 30);
  const humanReview: CodingLabel = {
    ...nano[0], id: "review-1", coder: "human", round: "review", routing: "reviewed", code: "AA", supersedes: nano[0].id, createdAt: 102,
  };
  await db.labels.bulkAdd([...nano, ...reference,
    ...audited.map(({ id, ordinal }) => ({ id: `audit-${id}`, rowId: id, code: codes[(ordinal - 1 + Number((ordinal - 1) % 5 === 0)) % codes.length],
      codebookHash: bookVersion.hash, coder: "auditor" as const, model: "gemini-3.8-flash", createdAt: 101 })),
    humanReview,
  ]);
  await db.consents.add({ id: "audit", projectId, rowIds: audited.map(row => row.id), grantedAt: 100 });
  const reliability = reliabilityFixture(db).service;
  await reliability.completeIndependentRound(projectId);
  const disagreements = (await reliability.read(projectId)).queue.filter(row => row.nano.code !== INVALID_CODE);
  for (const row of disagreements.slice(0, 3)) await reliability.resolveDisagreement(projectId, row.rowId, "nano_right");
  const files = new Map<string, string>();
  const ledger = dexieLedger(db);
  const { id: _id, ...metadata } = entry({ projectId, items: 5 });
  await ledger.append({ ...metadata, evidence: rowText } as typeof metadata);
  const results = exportResults({ store: dexieReliability(db), ledger, sink: { download: (name, value) => { files.set(name, value); } },
    clock: { now: () => Date.UTC(2026, 10, 20) }, appVersion: "0.1.0",
    environment: () => ({ chromeMajor: 157, userAgentBrand: "Google Chrome" }) });
  return { db, projectId, rows, files, results, reliability, report, bookVersion };
}

it("exports RFC 4180 labels in ordinal order and only adds quoted response text by explicit opt-in", async () => {
  const { db, results, projectId, files, rows } = await fixture("REAL");
  try {
    expect(await results.read(projectId)).toMatchObject({ responseTextWarning: "This file will contain survey text." });
    await results.download(projectId, "labels.csv");
    const csv = files.get("demo-results_20261120_labels.csv")!;
    expect(csv.split("\r\n")[0]).toBe(header);
    expect(csv.split("\r\n")).toHaveLength(242);
    expect(csv.split("\r\n")[1]).toMatch(/^"r,""1""",1,.*?,reviewed,AA,human$/);
    expect(csv).not.toContain(rows[0].text);
    await results.download(projectId, "labels.csv", { includeText: true });
    expect(files.get("demo-results_20261120_labels.csv")).toContain(header + ',text\r\n');
    expect(files.get("demo-results_20261120_labels.csv")).toContain('"Private account, ""double quoted""\r\nand intentionally distinctive survey response."');
  } finally { await db.delete(); }
});

it("exports the frozen auto kappa, consensus and all audit pairs without survey text in metadata files", async () => {
  const { db, results, projectId, files, rows, reliability } = await fixture("REAL");
  try {
    const names = ["certificate.json", "compile_report.json", "ledger.json", "codebook.json"] as const;
    for (const name of names) await results.download(projectId, name);
    const certificate = JSON.parse(files.get("demo-results_20261120_certificate.json")!);
    expect(certificate.referenceCoder).toBe("ai_reviewed_by_author");
    expect(certificate.pairs["nano~gold_independent@auto"]).toMatchObject({
      filters: { nano_routing: "auto" }, overall: { kappa: (await reliability.read(projectId)).certificate!.pairs["nano~gold_independent@auto"].overall.kappa },
    });
    expect(Object.keys(certificate.pairs)).toHaveLength(5);
    await results.download(projectId, "labels.csv");
    const csv = files.get("demo-results_20261120_labels.csv")!;
    const decoded = await papaparseCsv.parse(new File([csv], "labels.csv"));
    expect(decoded.ok && decoded.value.records.every(record => record.nano_prompt_version === String(certificate.promptVersion))).toBe(true);
    expect(csv).not.toContain("run-");
    expect(certificate.preflight).toMatchObject({ flaggedAtBaseline: expect.any(Array), fixedFromBaseline: expect.any(Array),
      flaggedInSelectedVersion: expect.any(Array) });
    expect(JSON.parse(files.get("demo-results_20261120_ledger.json")!)).toMatchObject({ summary: { total: 1 }, entries: [{ items: 5 }] });
    expect(JSON.parse(files.get("demo-results_20261120_compile_report.json")!).environment.chromeMajor).toBe(157);
    for (const name of names.slice(0, 3)) {
      const raw = files.get(`demo-results_20261120_${name}`)!;
      for (const row of rows) expect(raw).not.toContain(JSON.stringify(row.text).slice(1, -1));
    }
  } finally { await db.delete(); }
});

it("matches the deterministic 240-row cross-language fixture", async () => {
  const { db, results, projectId, files } = await fixture();
  try {
    for (const name of ["labels.csv", "certificate.json"] as const) {
      await results.download(projectId, name);
      const value = files.get(`demo-results_20261120_${name}`)!;
      if (process.env.UPDATE_EXPORT_FIXTURE === "1") {
        mkdirSync(path, { recursive: true });
        writeFileSync(new URL(name, path), value);
      } else {
        expect(value).toBe(readFileSync(new URL(name, path), "utf8"));
      }
    }
  } finally { await db.delete(); }
});

it("validates recorded pre-flight and keeps recorded calibration separate from live reports", async () => {
  const { db, results, projectId, files, bookVersion, reliability } = await fixture();
  try {
    await results.download(projectId, "compile_report.json");
    const raw = JSON.parse(files.get("demo-results_20261120_compile_report.json")!);
    raw.createdAt = Date.UTC(2026, 10, 20);
    raw.recording = { chromeVersion: "157.0.0.0", onDeviceModel: "Gemini Nano", machine: "Fixture", notes: "" };
    const reply = (body: unknown) => async () => Response.json(body);
    expect(await loadRecordedPreflight(async () => new Response(null, { status: 404 }))).toBeNull();
    expect(await loadRecordedPreflight(reply({ ...raw, threshold: { levels: ["zero"] } }))).toBeNull();
    const recorded = await loadRecordedPreflight(reply(raw));
    expect(recorded?.recording?.chromeVersion).toBe("157.0.0.0");
    const store = dexiePreflight(db);
    expect(await store.useRecorded(projectId, recorded!)).toBe(false);
    await db.compileReports.clear();
    expect(await store.useRecorded(projectId, recorded!)).toBe(true);
    expect(await store.reports.latest(projectId)).toBeNull();
    const active = await store.versions.active(projectId);
    expect(active).toMatchObject({ calibrationSource: "recorded", codebookId: bookVersion.id, threshold: raw.threshold });
    const original = await db.goldSamples.get(projectId);
    await db.goldSamples.update(projectId, { frozen: undefined });
    await db.labels.bulkAdd(original!.rowIds.map(rowId => prediction(active!, rowId, { id: `recorded:${rowId}` })));
    await reliability.completeIndependentRound(projectId);
    const certificate = (await reliability.read(projectId)).certificate!;
    const recordingLabel = "Recorded calibration · Chrome 157 · 2026-11-20";
    expect(certificate).toMatchObject({ calibrationSource: "recorded", recordingLabel });
    expect(renderToStaticMarkup(createElement(ReliabilityCertificate, { certificate }))).toContain(recordingLabel);
    await results.download(projectId, "certificate.json");
    expect(JSON.parse(files.get("demo-results_20261120_certificate.json")!)).toMatchObject({
      calibrationSource: "recorded", recordingLabel, promptVersion: raw.selectedVersion, threshold: { levels: raw.threshold.levels },
    });
  } finally { await db.delete(); }
});

it("exports r001 through r240 from the demo and reports the real recording's pre-flight timeline", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  try {
    const base = new URL("../../public/demo/remote-work-wellbeing/", import.meta.url);
    const book = codebookJson.decode(JSON.parse(readFileSync(new URL("codebook.json", base), "utf8")));
    if (!book.ok) throw new Error("Demo codebook did not validate.");
    const repo = dexieRepositories(db);
    const load = loadDemoDataset({ ...repo, csv: papaparseCsv, ids: { next: () => "test-demo" },
      hash: { sha256: value => codebookHash(value, crypto.subtle) },
      demo: { load: async () => ({ responses: new File([readFileSync(new URL("responses.csv", base))], "responses.csv"), codebook: book.value }) },
    });
    expect(await load()).toMatchObject({ ok: true });
    let csv = "";
    const results = exportResults({ store: dexieReliability(db), ledger: dexieLedger(db),
      sink: { download: (_, content) => { csv = content; } }, clock: { now: () => 0 }, appVersion: "0.1.0", environment: () => ({}) });
    await results.download("test-demo", "labels.csv");
    const lines = csv.split("\r\n");
    expect(lines[0]).toBe(header);
    expect(lines.slice(1, -1).map(line => line.split(",").slice(0, 2))).toEqual(
      Array.from({ length: 240 }, (_, i) => [`r${String(i + 1).padStart(3, "0")}`, String(i + 1)]),
    );
    expect(lines[1]).toBe("r001,1,false,false,,,,,,,,,,,");

    const recording = await loadRecordedPreflight(async () => Response.json(JSON.parse(readFileSync(new URL("compile_report.json", base), "utf8"))));
    expect(recording).not.toBeNull();
    expect(await dexiePreflight(db).useRecorded("test-demo", recording!)).toBe(true);
    const methods = generateMethods({ cloudAccess: allowCloud, store: dexieReliability(db), ledger: dexieLedger(db), config: codingConfig(),
      writer: { polish: async () => { throw new Error("Unexpected inference."); } }, appVersion: "0.1.0" });
    const { text, descriptive, lockedDisclosures } = (await methods.read("test-demo"))!;
    expect(lockedDisclosures).toContain("Recorded calibration · Chrome 157 · 2026-11-20");
    expect(lockedDisclosures).toContain("The cloud teacher for the recorded calibration was configured as gemini-4-hydrogen.");
    expect(descriptive).not.toContain("Recorded calibration");
    expect(text).toContain("Training flagged BOUNDARIES and FLEXIBILITY at baseline, and the accepted rewrite resolved them.");
    expect(text).toContain("MEETINGS_COMMS was flagged in the selected version.");
  } finally { await db.delete(); }
});

it.each([["id", ["A-001", "3"]], [undefined, ["1", "3"]]] as const)(
  "exports REAL imports with ID selection %s and preserves ordinals across blank responses",
  async (idColumn, expected) => {
    const db = new LocalDatabase(crypto.randomUUID());
    try {
      const repo = dexieRepositories(db);
      const importer = importDataset({ ...repo, csv: papaparseCsv, lock: webLocks, ids: { next: () => "real-import" } });
      const file = new File(["id,text\r\nA-001,First response\r\nB-002,\r\n   ,Third response\r\n"], "results.csv");
      expect(await importer.commit(file, "text", idColumn)).toMatchObject({ ok: true, counts: { imported: 2 } });
      let csv = "";
      const results = exportResults({ store: dexieReliability(db), ledger: dexieLedger(db),
        sink: { download: (_, content) => { csv = content; } }, clock: { now: () => 0 }, appVersion: "0.1.0", environment: () => ({}) });
      await results.download("real-import", "labels.csv");
      expect(csv.split("\r\n").slice(1, -1).map(line => line.split(",").slice(0, 2))).toEqual([[expected[0], "1"], [expected[1], "3"]]);
      expect(csv).not.toContain("real-import:");
    } finally { await db.delete(); }
  },
);

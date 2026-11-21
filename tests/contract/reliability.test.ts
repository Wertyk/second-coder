import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { afterEach, expect, it } from "vitest";
import { demoCodebook } from "../../src/dev/demo/codebook";
import { INVALID_CODE, LEGACY_REVIEWED_AI_CODER, type Label } from "../../src/domain/codebook/types";
import { preflightMetrics } from "../../src/domain/compile/metrics";
import { buildSystemPrompt } from "../../src/domain/compile/prompting/system";
import type { CompileReport } from "../../src/domain/compile/report";
import { DEMO_SEED } from "../../src/domain/demo/specGrid";
import { drawSample } from "../../src/domain/reliability/gold";
import { goldSampleSize } from "../../src/domain/reliability/kappa";
import { LocalDatabase } from "../../src/infrastructure/persistence/dexie/db";
import { demoProject, realProject } from "../fakes/coding";
import { prediction, reliabilityFixture, setCodebook } from "../fakes/reliability";

const databases: LocalDatabase[] = [];
function local(name = crypto.randomUUID() as string) {
  const db = new LocalDatabase(name);
  databases.push(db);
  return db;
}

afterEach(async () => {
  for (const db of databases) db.close();
  for (const name of new Set(databases.splice(0).map(db => db.name))) await new LocalDatabase(name).delete();
});

it("draws a stable simple random sample and uses the specified precision planning formula", () => {
  const rows = Array.from({ length: 300 }, (_, i) => ({ ordinal: i + 1 }));
  const sample = drawSample(rows, 30, 42);
  expect(sample).toHaveLength(45);
  expect(new Set(sample).size).toBe(45);
  expect(drawSample([...rows].reverse(), 30, 42)).toEqual(sample);
  expect(drawSample(rows, 30, 43)).not.toEqual(sample);
  expect(drawSample(rows.slice(0, 32), 30, 42)).toHaveLength(30);
  expect(goldSampleSize(0.1, 0.8, 0.15)).toBe(86);
});

it("persists one blind sample across concurrent draws and reloads, then freezes the submitted comparison", async () => {
  const db = local();
  const prompt = await realProject(db, ["First answer", "Second answer", "Third answer", "Fourth answer", "Fifth answer"]);
  await setCodebook(db, prompt);
  const { service, store } = reliabilityFixture(db);
  await Promise.all([service.drawGoldSample("survey"), service.drawGoldSample("survey")]);
  const { sample } = await store.read("survey");
  expect(sample).toMatchObject({ seed: 42, codebookId: prompt.codebookId, source: "researcher" });
  expect(await db.goldSamples.count()).toBe(1);

  const rows = await db.rows.toArray();
  await db.labels.bulkAdd([
    prediction(prompt, rows[0].id, { code: "BB" }),
    prediction(prompt, rows[1].id, { code: "BB" }),
    prediction(prompt, rows[2].id, { code: "DD", confidence: "medium", routing: "review" }),
    prediction(prompt, rows[3].id, { code: "AA", confidence: "low", routing: "review" }),
    prediction(prompt, rows[4].id, { code: INVALID_CODE, routing: "review", confidence: undefined }),
    prediction(prompt, rows[2].id, {
      id: "bulk-review", code: "CC", coder: "human", round: "review", routing: "reviewed",
    }),
  ]);
  await expect(service.completeIndependentRound("survey")).rejects.toThrow(/Finish gold labeling/);
  expect(await service.read("survey")).toMatchObject({ certificate: null, queue: [], auditRows: [] });

  for (const [i, row] of rows.entries()) {
    await service.recordGoldLabel("survey", row.id, ["AA", "AA", "BB", "AA", "CC"][i]);
  }
  expect(await service.read("survey")).toMatchObject({ progress: 5, canSubmit: true, certificate: null, queue: [] });
  await service.completeIndependentRound("survey");
  const state = await service.read("survey");
  const original = state.certificate!.pairs["nano~gold_independent"];
  expect(original.n).toBe(5);
  expect(original.overall.po).toBe(0.2);
  expect(state.certificate).toMatchObject({ coverage: 0.4, autoAccepted: 2, coded: 5 });
  expect(state.certificate!.pairs["nano~gold_independent@auto"].n).toBe(2);
  expect(state.queue.map(item => item.nano.confidence)).toEqual(["high", "high", "medium", undefined]);
  expect(state.groups.find(group => group.code === "AA")?.ids).toEqual(expect.arrayContaining([rows[0].id, rows[1].id]));
  expect(state.groups.find(group => group.code === "AA")?.ids).toHaveLength(2);
  expect(state.groups.map(group => group.kappa ?? Infinity)).toEqual(
    state.groups.map(group => group.kappa ?? Infinity).sort((a, b) => a - b),
  );

  await service.resolveDisagreement("survey", rows[0].id, "nano_right");
  await service.resolveDisagreement("survey", rows[1].id, "codebook_issue");
  await service.resolveDisagreement("survey", rows[2].id, "other_code", "OTHER");
  await service.resolveDisagreement("survey", rows[4].id, "kept");
  await service.resolveDisagreement("survey", rows[4].id, "kept");
  const next = await service.read("survey");
  expect(next.certificate!.pairs["nano~gold_independent"]).toEqual(original);
  expect(next.certificate!.pairs["nano~gold_adjudicated"].overall.po).toBe(0.4);
  expect(next).toMatchObject({ resolved: 4, revisionRate: 0.25, flags: [{ a: "AA", b: "BB", count: 1 }] });
  const labels = (await store.read("survey")).labels;
  expect(labels.filter(label => label.round === "adjudicated")).toHaveLength(4);
  for (const resolved of labels.filter(label => label.round === "adjudicated")) {
    expect(resolved.supersedes).toBe(labels.find(label => label.round === "independent" && label.rowId === resolved.rowId)?.id);
  }
  await expect(service.recordGoldLabel("survey", rows[0].id, "DD")).rejects.toThrow(/cannot be labeled/);
  await db.promptVersions.add({ ...prompt, id: "replacement", version: 2 });
  await db.projects.update("survey", { activePromptVersionId: "replacement" });
  db.close();
  const reopened = reliabilityFixture(local(db.name));
  expect((await reopened.service.read("survey")).certificate).toEqual(next.certificate);
  expect((await reopened.store.read("survey")).sample?.rowIds).toEqual(sample?.rowIds);
});

it("exports 60 seeded demo memberships as author gold and validates the saved demo CSV on the next import", async () => {
  const db = local();
  const copy = local();
  const texts = Array.from({ length: 240 }, (_, i) => `Fictional demo answer ${i + 1}`);
  async function init(db: LocalDatabase) {
    const prompt = await demoProject(db, texts);
    await setCodebook(db, prompt);
    await db.rows.toCollection().modify(row => { if (row.synthetic) row.sourceId = `r${row.ordinal}`; });
  }
  await init(db);
  const owner = reliabilityFixture(db);
  await owner.service.drawGoldSample("demo");
  const { sample } = await owner.store.read("demo");
  const rows = await db.rows.toArray();
  expect(sample?.rowIds).toEqual(drawSample(rows, 60, DEMO_SEED).map(row => row.id));
  expect(await owner.service.exportGold("demo")).toBeNull();
  for (const id of sample!.rowIds) await owner.service.recordGoldLabel("demo", id, "AA");
  const csv = (await owner.service.exportGold("demo"))!;
  expect(csv.split("\r\n")).toHaveLength(62);
  expect(csv).toMatch(/^row_id,code,coder,round\r\nr\d+,AA,author,independent/);
  expect(csv).not.toContain("Fictional demo answer");
  await init(copy);
  const demo = reliabilityFixture(copy, { loadGold: async () => new File([csv], "gold.csv") });
  await demo.service.drawGoldSample("demo");
  expect(await demo.service.read("demo")).toMatchObject({ sample: { source: "author", size: 60 }, progress: 60 });
  const { rows: importedRows, prompt } = await demo.store.read("demo");
  await copy.labels.bulkAdd(importedRows.map(row => prediction(prompt!, row.id)));
  await demo.service.completeIndependentRound("demo");
  expect((await demo.service.read("demo")).certificate).toMatchObject({ goldSource: "author", referenceSource: "author", n: 60 });
});

it("loads and exports all 60 demo reference labels using the AI-reviewed coder id", async () => {
  const db = local();
  const prompt = await demoProject(db, Array.from({ length: 240 }, (_, i) => `Demo answer ${i + 1}`));
  await setCodebook(db, prompt);
  await db.codebooks.update(prompt.codebookId, { json: { ...demoCodebook, hash: prompt.codebookHash, version: 1 } });
  await db.rows.toCollection().modify(row => { if (row.synthetic) row.sourceId = `r${String(row.ordinal).padStart(3, "0")}`; });
  const csv = readFileSync("public/demo/remote-work-wellbeing/gold.csv", "utf8");
  const demo = reliabilityFixture(db, { loadGold: async () => new File([csv], "gold.csv") });

  await demo.service.drawGoldSample("demo");
  expect(await demo.service.read("demo")).toMatchObject({ sample: { source: "ai_reviewed", size: 60 }, progress: 60 });
  const { rows, labels } = await demo.store.read("demo");
  expect(new Set(labels.map(label => label.coder))).toEqual(new Set(["ai_reviewed_by_author"]));
  await db.labels.bulkAdd(rows.map(row => prediction(prompt, row.id, { code: "OTHER" })));

  await demo.service.completeIndependentRound("demo");
  db.close();
  const reopened = reliabilityFixture(local(db.name));
  await reopened.service.drawGoldSample("demo");
  expect((await reopened.store.read("demo")).sample).toMatchObject({ source: "ai_reviewed" });
  expect((await reopened.service.read("demo")).certificate).toMatchObject({
    goldSource: "ai_reviewed", referenceSource: "ai_reviewed", n: 60,
  });
  const exported = await reopened.service.exportGold("demo");
  expect(exported?.trim().split(/\r?\n/).sort()).toEqual(csv.trim().split(/\r?\n/).sort());
});

it("reads older gold CSVs and persisted reference labels as AI-reviewed", async () => {
  const legacyCoder = LEGACY_REVIEWED_AI_CODER;
  const db = local();
  const prompt = await demoProject(db, ["Demo answer"]);
  await setCodebook(db, prompt);
  await db.rows.update("demo:1", { sourceId: "r001" });
  const csv = `row_id,code,coder,round\r\nr001,AA,${legacyCoder},independent\r\n`;
  const demo = reliabilityFixture(db, { loadGold: async () => new File([csv], "gold.csv") });
  await demo.service.drawGoldSample("demo");
  const [label] = await db.labels.toArray();
  expect(label.coder).toBe("ai_reviewed_by_author");

  await db.labels.update(label.id, { coder: legacyCoder as Label["coder"] });
  await db.labels.add(prediction(prompt, "demo:1"));
  db.close();
  const reopened = reliabilityFixture(local(db.name));
  expect((await reopened.store.read("demo")).labels).toMatchObject([{ coder: "ai_reviewed_by_author" }]);
  await reopened.service.completeIndependentRound("demo");
  expect((await reopened.service.read("demo")).certificate).toMatchObject({ referenceSource: "ai_reviewed", n: 1 });
  expect(await reopened.service.exportGold("demo")).toBe(csv.replace(legacyCoder, "ai_reviewed_by_author"));
});

it("reports fixes and rewrites across the accepted history of a frozen prompt", async () => {
  const db = local();
  const baseline = await realProject(db, ["Example answer"]);
  await setCodebook(db, baseline);
  const firstSpec = { ...baseline.spec, rules: ["Use AA for the first stated factor."] };
  const first = { ...baseline, id: "first-rewrite", parentId: baseline.id, version: 1, spec: firstSpec };
  const selectedSpec = { ...firstSpec, rules: [...firstSpec.rules, "Use BB for the follow-up."], fewShotIds: ["t001"] };
  const fixture = (await db.codebooks.get(baseline.codebookId))!.json;
  const prompt = {
    ...first, id: "selected-prompt", parentId: first.id, version: 3, spec: selectedSpec,
    systemPrompt: buildSystemPrompt(fixture, selectedSpec, [{
      id: "t001", codebookHash: baseline.codebookHash, text: "A fictional example for CC.",
      code: "CC", kind: "typical", split: "train", origin: "gen", rationale: "",
    }]),
  };
  const rejected = { ...first, id: "rejected", parentId: first.id, version: 2,
    spec: { ...firstSpec, rules: [...firstSpec.rules, "Use DD for a rejected rule."] } };
  const metrics = preflightMetrics([], [], ["AA", "BB", "OTHER"]);
  const iteration = { train: metrics, val: metrics, ignoredChanges: [], nanoCalls: 0, msPerRow: 0, onDeviceCount: 0, inCloudCount: 0 };
  const report: CompileReport = {
    id: "report", projectId: prompt.projectId, codebookId: prompt.codebookId, codebookHash: prompt.codebookHash,
    createdAt: 1, teacherModel: "teacher-fixture", deviceSource: "on_device", syntheticCount: 0,
    stopReason: "TARGET", selectedVersion: 3, threshold: prompt.threshold, validationWatchlist: [{ code: "DD", support: 5 }],
    iterations: [
      { ...iteration, weak: [{ code: "AA", reasons: [] }], prompt: baseline, accepted: true },
      { ...iteration, weak: [{ code: "BB", reasons: [] }], prompt: first, accepted: true },
      { ...iteration, weak: [{ code: "DD", reasons: [] }], prompt: rejected, accepted: false },
      { ...iteration, weak: [], prompt, accepted: true },
    ],
  };
  await db.compileReports.add(report);
  await db.promptVersions.add(prompt);
  await db.projects.update(prompt.projectId, { activePromptVersionId: prompt.id });
  await db.labels.add(prediction(prompt, "survey:1"));
  const { service } = reliabilityFixture(db);
  await service.drawGoldSample(prompt.projectId);
  await service.recordGoldLabel(prompt.projectId, "survey:1", "AA");
  await service.completeIndependentRound(prompt.projectId);
  expect((await service.read(prompt.projectId)).certificate).toMatchObject({
    promptVersion: 3, codebookHash: prompt.codebookHash, threshold: prompt.threshold, coverage: 1,
    preflight: {
      flaggedOnTrain: ["AA", "BB"], fixed: ["AA", "BB"], rewritten: ["AA", "BB", "CC"],
      validationWatchlist: report.validationWatchlist,
      attempts: [
        { version: 1, accepted: true, codesRewritten: ["AA"] },
        { version: 2, accepted: false, codesRewritten: ["DD"] },
        { version: 3, accepted: true, codesRewritten: ["BB", "CC"] },
      ],
    },
    models: { teacher: "teacher-fixture" },
  });
});

it("rejects REAL adjudication without Nano and preserves the frozen certificate and labels", async () => {
  const db = local();
  const prompt = await realProject(db, ["First answer", "Second answer"]);
  await setCodebook(db, prompt);
  const { service } = reliabilityFixture(db);
  const rows = await db.rows.toArray();
  await db.labels.bulkAdd(rows.map(row => prediction(prompt, row.id, { code: "BB" })));
  await service.drawGoldSample("survey");
  for (const row of rows) await service.recordGoldLabel("survey", row.id, "AA");
  await service.completeIndependentRound("survey");
  const original = await service.read("survey");
  const labels = await db.labels.toArray();
  const reopened = reliabilityFixture(local(db.name), undefined, { state: () => ({ kind: "unsupported" }) }).service;
  await expect(reopened.resolveDisagreement("survey", rows[0].id, "nano_right")).rejects.toThrow(/gold labeling needs Nano/i);
  expect(await db.labels.toArray()).toEqual(labels);
  expect(await reopened.read("survey")).toMatchObject({ certificate: original.certificate, resolved: 0 });
});

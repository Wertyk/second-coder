import "fake-indexeddb/auto";
import { InferenceSource, type GenerativeModel } from "firebase/ai";
import { afterEach, expect, it, vi } from "vitest";
import { generateMethods } from "../../src/application/usecases/generateMethods";
import * as instances from "../../src/infrastructure/ai/instances";
import { methodsWriter } from "../../src/infrastructure/ai/adapters/writer";
import { cloudTripwire } from "../../src/infrastructure/ai/guards/cloudTripwire";
import { LocalDatabase } from "../../src/infrastructure/persistence/dexie/db";
import { dexieReliability } from "../../src/infrastructure/persistence/dexie/reliability";
import { dexieRepositories } from "../../src/infrastructure/persistence/dexie/repositories";
import { allowCloud, fakeAudit } from "../fakes/ai";
import { codingConfig, demoProject, realProject } from "../fakes/coding";
import { prediction, reliabilityFixture, setCodebook } from "../fakes/reliability";
import { REVIEWED_AI_CODER } from "../../src/domain/codebook/types";
import { entry } from "../fakes/fixtures";
import { REAL_DATA_LOCK } from "../../src/application/ports/browser";
import { numbersPreserved } from "../../src/domain/reliability/methods";


afterEach(() => vi.restoreAllMocks());

const privateText = "A real participant described specific changes to their schedule and private treatment plan.";

it("reports a saved Other code matching Nano in the exact Methods and protects its percentage", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const projectId = "fixture";
  try {
    const prompt = await realProject(db, [privateText], projectId);
    await setCodebook(db, prompt);
    const rowId = `${projectId}:1`;
    await db.labels.add(prediction(prompt, rowId, { code: "BB" }));
    const { service: reliability, store, config } = reliabilityFixture(db);
    await reliability.drawGoldSample(projectId);
    await reliability.recordGoldLabel(projectId, rowId, "AA");
    await reliability.completeIndependentRound(projectId);
    await reliability.resolveDisagreement(projectId, rowId, "other_code", "BB");
    const audit = fakeAudit();
    const service = generateMethods({ store, config, cloudAccess: allowCloud, ledger: audit.ledger,
      writer: methodsWriter(audit), appVersion: "0.1.0" });
    const template = (await service.read(projectId))!;
    expect(template.text).toContain("100.0% of resolved reference labels were changed to the model code");
    expect(numbersPreserved(template.descriptive, template.descriptive, template.protectedTerms)).toBe(true);
    expect(numbersPreserved(template.descriptive, template.descriptive.replace("100.0% of resolved", "0.0% of resolved"),
      template.protectedTerms)).toBe(false);
  } finally { await db.delete(); }
});

it.each([InferenceSource.ON_DEVICE, InferenceSource.IN_CLOUD])("streams aggregate-only Methods through the tripwire and ledger (%s)", async source => {
  const db = new LocalDatabase(crypto.randomUUID());
  const projectId = "fixture";
  try {
    const prompt = await realProject(db, [privateText], projectId);
    await setCodebook(db, prompt);
    await db.labels.add(prediction(prompt, `${projectId}:1`));
    const { service: reliability } = reliabilityFixture(db);
    await reliability.drawGoldSample(projectId);
    await reliability.recordGoldLabel(projectId, `${projectId}:1`, "AA");
    await reliability.completeIndependentRound(projectId);
    const repositories = dexieRepositories(db);
    const audit = { ...fakeAudit(), assertCloudSafe: vi.fn(cloudTripwire(repositories.projects, repositories.rows)) };
    const config = codingConfig();
    const service = generateMethods({ cloudAccess: allowCloud,
      store: dexieReliability(db), ledger: audit.ledger, config, writer: methodsWriter(audit), appVersion: "0.1.0",
    });
    const { text: template, descriptive, lockedDisclosures } = (await service.read(projectId))!;
    let answers = [descriptive];
    const generateContentStream = vi.fn(async (prompt: string) => {
      expect(prompt).toContain(descriptive);
      expect(prompt).not.toContain(lockedDisclosures);
      expect(prompt).not.toContain(privateText);
      expect((await audit.ledger.list()).slice(-1)).toMatchObject([{ status: "pending", dataClass: "AGGREGATE" }]);
      const response = { inferenceSource: source, text: () => JSON.stringify({ paragraph: answers.shift() }) };
      return { stream: [response], response: Promise.resolve(response) };
    });
    const sdk = vi.spyOn(instances, "getCloudModel").mockReturnValue({ generateContentStream } as unknown as GenerativeModel);
    await expect(service.polish(projectId, "APA")).resolves.toMatchObject({ template: { text: template }, draft: { text: template, source } });
    expect(sdk.mock.calls[0][0]).toMatchObject({ mode: "prefer_on_device", model: config.get().writer_cloud_model });
    expect(audit.assertCloudSafe).toHaveBeenCalledWith(expect.arrayContaining([descriptive]));
    expect(await audit.ledger.list()).toMatchObject([{ instance: "writer", mode: "prefer_on_device", status: "ok", inferenceSource: source }]);
    expect(sdk.mock.calls[0][0].systemPrompt).toContain("Plain text only. No LaTeX, Markdown or HTML. Keep the Greek letter κ and the symbols %, ±, – exactly.");
    answers = [descriptive.replace("N = 1", "$N = 1^{}$"), descriptive.replace("N = 1", "N = 2")];
    await expect(service.polish(projectId, "plain")).resolves.toMatchObject({
      template: { text: template }, warning: "The draft changed protected content; no draft is shown.",
    });
    expect(await audit.ledger.list()).toMatchObject([
      { status: "ok", feature: "methods/polish" },
      { status: "invalid", feature: "methods/polish" },
      { status: "invalid", feature: "methods/polish/retry", dataClass: "AGGREGATE", attempts: 1 },
    ]);
    expect(generateContentStream.mock.calls[1][0]).toBe(descriptive);
    expect(generateContentStream.mock.calls[2][0]).toContain("The previous draft failed the content checks.");
    expect(generateContentStream.mock.calls[2][0]).not.toContain("$N = 1^{}$");
    answers = ["**" + descriptive + "**", descriptive.replaceAll("κ", "Kappa")];
    await expect(service.polish(projectId, "plain")).resolves.toMatchObject({ template: { text: template }, draft: { text: template, source } });
    expect((await audit.ledger.list()).slice(-2)).toMatchObject([
      { status: "invalid", feature: "methods/polish" },
      { status: "ok", feature: "methods/polish/retry" },
    ]);
    expect(template).toContain("Cohen’s κ");
    answers = [descriptive.replace("N = 1", "$N = 1$").replaceAll("κ", () => "$\\kappa$")];
    await expect(service.polish(projectId, "plain")).resolves.toMatchObject({ template: { text: template }, draft: { text: template, source } });
    expect((await audit.ledger.list()).slice(-1)).toMatchObject([{ status: "ok", feature: "methods/polish", attempts: 1 }]);
  } finally { await db.delete(); }
});

it("blocks imported response text before the writer stream can dispatch", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const projectId = "fixture";
  try {
    await realProject(db, [privateText], projectId);
    const repositories = dexieRepositories(db);
    const audit = { ...fakeAudit(), assertCloudSafe: cloudTripwire(repositories.projects, repositories.rows) };
    const sdk = vi.spyOn(instances, "getCloudModel");
    await expect(methodsWriter(audit).polish({
      projectId, template: privateText as import("../../src/domain/privacy/brands").AggregateText,
      style: "plain", settings: codingConfig().get(), preserves: () => true,
    })).rejects.toMatchObject({ code: "real-text-in-cloud-prompt" });
    expect(sdk).not.toHaveBeenCalled();
    expect(await audit.ledger.list()).toMatchObject([{ instance: "writer", status: "blocked", attempts: 0 }]);
  } finally { await db.delete(); }
});

it("reports the minimum for the 60-row audit probe with no OTHER reference instances", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const projectId = "audit-probe";
  try {
    const prompt = await realProject(db, Array.from({ length: 60 }, (_, i) => `Fictional response ${i + 1}.`), projectId);
    await setCodebook(db, prompt);
    const { service: reliability } = reliabilityFixture(db);
    await db.labels.bulkAdd(Array.from({ length: 60 }, (_, i) =>
      prediction(prompt, `${projectId}:${i + 1}`, { code: i < 5 ? "OTHER" : i < 30 ? "AA" : "BB" })));
    await db.goldSamples.add({
      projectId, codebookId: prompt.codebookId, source: "researcher", seed: 42,
      rowIds: Array.from({ length: 60 }, (_, i) => `${projectId}:${i + 1}`),
    });
    for (let i = 0; i < 60; i++) await reliability.recordGoldLabel(projectId, `${projectId}:${i + 1}`, i < 30 ? "AA" : "BB");
    await reliability.completeIndependentRound(projectId);
    const audit = fakeAudit();
    const methods = generateMethods({ cloudAccess: allowCloud, store: dexieReliability(db), ledger: audit.ledger, config: codingConfig(),
      writer: methodsWriter(audit), appVersion: "0.1.0" });
    const certificate = (await reliability.read(projectId)).certificate!;
    expect(certificate.pairs["nano~gold_independent"].perCode.OTHER).toMatchObject({ kappa: 0, posA: 5, posB: 0, flag: "no_gold_instances" });
    const template = (await methods.read(projectId))!;
    expect(template.text).toContain("Per-code κ ranged from 0.00 (OTHER)");
    expect(template.lockedDisclosures).toContain("The reference never assigned OTHER");
  } finally { await db.delete(); }
});

it.each([
  ["none to one in the cloud", (full: string) => full.replace("none in the cloud", "one in the cloud")],
  ["dropped synthetic disclosure", (full: string) => full.replace("The data are synthetic.", "")],
  ["human inter-rater reliability substitution", (full: string) => full.replace("model-to-model agreement, not human inter-rater reliability", "human inter-rater reliability")],
  ["Markdown emphasis", (_full: string, input: string) => input.replace("open-ended responses", "*open-ended responses*")],
  ["Markdown link", (_full: string, input: string) => input.replace("open-ended responses", "[open-ended responses](#sample)")],
  ["Mixtral attribution", (_full: string, input: string) => input + " Mixtral coded the responses."],
  ["a new number word", (_full: string, input: string) => input + " One item was omitted."],
  ["a new privacy claim", (_full: string, input: string) => input + " Nothing was uploaded."],
])("rejects the audit probe for %s, retries once and displays the exact template", async (_label, change) => {
  const db = new LocalDatabase(crypto.randomUUID());
  const projectId = "demo";
  try {
    const prompt = await demoProject(db, ["A fictional response."]);
    await setCodebook(db, prompt);
    const rowId = `${projectId}:1`;
    await db.labels.bulkAdd([prediction(prompt, rowId), {
      id: "reference", rowId, code: "AA", codebookHash: prompt.codebookHash, coder: REVIEWED_AI_CODER,
      round: "independent", createdAt: 0,
    }]);
    await db.goldSamples.add({ projectId, codebookId: prompt.codebookId, source: "ai_reviewed", seed: 42, rowIds: [rowId] });
    await reliabilityFixture(db).service.completeIndependentRound(projectId);
    const audit = fakeAudit();
    await audit.ledger.append(entry({ projectId, feature: "coding/code", dataClass: "DEMO", items: 1 }));
    await audit.ledger.append(entry({ projectId, feature: "reliability/audit", instance: "auditor", mode: "only_in_cloud",
      dataClass: "DEMO", items: 1, inferenceSource: "in_cloud", model: "gemini-4-hydrogen" }));
    const service = generateMethods({ cloudAccess: allowCloud,
      store: dexieReliability(db), ledger: audit.ledger, config: codingConfig(), writer: methodsWriter(audit), appVersion: "0.1.0",
    });
    const template = (await service.read(projectId))!;
    let raw = change(template.text, template.descriptive);
    const stream = vi.fn(async (promptText: string) => {
      expect(promptText).toContain(template.descriptive);
      for (const phrase of ["none in the cloud", "The data are synthetic.", "model-to-model agreement", "inter-rater reliability", "The cloud audit sent"]) {
        expect(template.lockedDisclosures).toContain(phrase);
        expect(promptText).not.toContain(phrase);
      }
      const response = { inferenceSource: InferenceSource.ON_DEVICE, text: () => JSON.stringify({ paragraph: raw }) };
      return { stream: [response], response: Promise.resolve(response) };
    });
    vi.spyOn(instances, "getCloudModel").mockReturnValue({ generateContentStream: stream } as unknown as GenerativeModel);
    expect(raw).not.toBe(template.descriptive);
    await expect(service.polish(projectId, "APA")).resolves.toEqual({
      template, warning: "The draft changed protected content; no draft is shown.",
    });
    expect(stream).toHaveBeenCalledTimes(2);
    expect((await audit.ledger.list()).slice(-2)).toMatchObject([
      { feature: "methods/polish", status: "invalid" },
      { feature: "methods/polish/retry", status: "invalid" },
    ]);

    raw = template.descriptive.replace("The dataset contained", "The dataset included");
    const polished = await service.polish(projectId, "APA");
    expect(polished).toMatchObject({ template, draft: { text: `${raw} ${template.lockedDisclosures}`, source: "on_device" } });
    expect(template.text.slice(template.descriptive.length + 1)).toBe(polished.draft?.text.slice(raw.length + 1));
  } finally { await db.delete(); }
});

it("does not dispatch a queued Methods draft after the writer switch turns off at SDK entry", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const projectId = "fixture";
  try {
    const prompt = await realProject(db, [privateText], projectId);
    await setCodebook(db, prompt);
    await db.labels.add(prediction(prompt, `${projectId}:1`));
    const { service: reliability } = reliabilityFixture(db);
    await reliability.drawGoldSample(projectId);
    await reliability.recordGoldLabel(projectId, `${projectId}:1`, "AA");
    await reliability.completeIndependentRound(projectId);
    const audit = fakeAudit();
    let writerEnabled = true;
    const base = codingConfig();
    const config = { ...base, get: () => ({ ...base.get(), feature_writer_enabled: writerEnabled }) };
    const service = generateMethods({ cloudAccess: allowCloud,
      store: dexieReliability(db), ledger: audit.ledger, config, writer: methodsWriter(audit), appVersion: "0.1.0",
    });
    const generateContentStream = vi.fn();
    vi.spyOn(instances, "getCloudModel").mockReturnValue({ generateContentStream } as unknown as GenerativeModel);

    // A REAL import holds the shared lock, so the draft request queues after its initial switch check.
    let releaseImport!: () => void;
    const importHeld = audit.lock.run(REAL_DATA_LOCK, { mode: "exclusive" }, () => new Promise<void>(resolve => { releaseImport = resolve; }));
    const draft = service.polish(projectId, "APA");
    await new Promise(resolve => setTimeout(resolve, 20));
    writerEnabled = false;
    releaseImport();
    await importHeld;
    await draft.catch(() => undefined);

    expect(generateContentStream).not.toHaveBeenCalled();
    expect((await audit.ledger.list()).every(entry => entry.attempts === 0)).toBe(true);
  } finally {
    await db.delete();
  }
});

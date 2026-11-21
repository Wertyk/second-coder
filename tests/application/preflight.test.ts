import { allowCloud } from "../fakes/ai";
import { expect, it, vi } from "vitest";
import { defaults } from "../../src/application/config/defaults";
import { QuotaRetryAfterError } from "../../src/application/ports/inferenceErrors";
import { generateMethods } from "../../src/application/usecases/generateMethods";
import { markDemo } from "../../src/domain/privacy/brands";
import { codingConfig } from "../fakes/coding";
import { fakeData, fakeLedger } from "../fakes/local";
import { preflightFixture } from "../fakes/preflight";

it("flags train weaknesses, accepts only meaningful rewrites, and never discloses held-out evidence", async () => {
  const fixture = await preflightFixture(["baseline", "improved", "worse"]);
  const report = await fixture.run();
  expect(report.iterations.map(item => item.accepted)).toEqual([true, true, false]);
  expect(report.iterations[0].weak.map(item => item.code)).toEqual(["AA", "BB"]);
  expect(report.iterations[1].ignoredChanges).toContain("CC cues or definition");
  expect(report.iterations[1].prompt.spec.codes.find(code => code.id === "CC"))
    .toEqual(report.iterations[0].prompt.spec.codes.find(code => code.id === "CC"));
  expect(report.iterations[1].prompt.spec.codes[0].definition).toBe("Rewritten definition 1");
  expect(report.selectedVersion).toBe(1);
  expect(report.threshold.levels).toEqual(["high"]);
  expect(await fixture.stores.versions.active("project")).toMatchObject({ version: 1, threshold: report.threshold });
  expect(await fixture.stores.reports.latest("project")).toEqual(report);

  const { generated, rewrites, validationTexts } = fixture;
  expect(generated).toHaveLength(2);
  expect(rewrites).toHaveLength(2);
  for (const request of [...generated, ...rewrites]) {
    const serialized = JSON.stringify(request);
    expect(serialized).not.toMatch(/\bv\d{3}\b/);
    for (const text of validationTexts) expect(serialized).not.toContain(text);
  }
  expect(rewrites[0].userPrompt).toContain('"previousAttemptRejected":false');
  expect(rewrites[0].userPrompt).not.toContain("Val-only");
  expect(rewrites[0].userPrompt).not.toMatch(/valAccuracy|valKappa|calibration|coverage/);
});

it("passes a sound baseline and reuses the cached distinct stress sets", async () => {
  const fixture = await preflightFixture(["perfect"]);
  const initial = await fixture.run();
  const repeated = await fixture.run();
  expect(initial).toMatchObject({ stopReason: "PASSED_PREFLIGHT", threshold: { coverage: 1 }, iterations: [{ weak: [] }] });
  expect(repeated.iterations[0].val).toEqual(initial.iterations[0].val);
  expect(fixture.generated).toHaveLength(2);
  expect(fixture.rewrites).toEqual([]);
});

it.each([false, true])("preserves dispatch evidence in the stress cache and uses configuration in Copy Methods (fallback=%s)", async usedFallback => {
  const data = fakeData();
  const fixture = await preflightFixture(["perfect"], { data });
  const primary = defaults.teacher_model;
  const switched = defaults.teacher_fallback_model;
  const validationPrimary = "gemini-validation-primary";
  const generate = fixture.teacher.generate;
  const chain = [primary, switched, defaults.cloud_last_resort_model];
  const changedChain = [validationPrimary, switched, defaults.cloud_last_resort_model];
  fixture.teacher.generate = async (...args) => {
    const response = await generate(...args);
    const validation = fixture.generated.length === 2;
    await args[1]?.onConfigured?.(validation ? changedChain : chain);
    const model = validation ? (usedFallback ? switched : validationPrimary) : primary;
    const models = validation && usedFallback ? [validationPrimary, switched] : [model];
    return { ...response, model, provenance: { models, usedFallback: validation && usedFallback } };
  };
  const teacherRequests = [
    { models: [primary], usedFallback: false },
    { models: usedFallback ? [validationPrimary, switched] : [validationPrimary], usedFallback },
  ];
  const teacherModels = usedFallback ? [primary, validationPrimary, switched] : [primary, validationPrimary];
  const methods = generateMethods({ cloudAccess: allowCloud,
    ledger: fakeLedger(), config: codingConfig(), appVersion: "test",
    writer: { async polish() { throw new Error("Unexpected writer call"); } },
    store: {
      async readResults(projectId) {
        return {
          project: await data.projects.get(projectId), book: (await data.codebooks.head(projectId))!,
          rows: [{ id: "row", ordinal: 1, projectId, text: markDemo("A fictional answer."), synthetic: true }],
          latestReport: (await fixture.stores.reports.latest(projectId))!,
          coding: [], labels: [], reviews: [], consentedIds: [],
        };
      },
    },
  });

  const initial = await fixture.run();
  expect(initial.teacherConfiguration).toEqual({ initial: chain, changes: [changedChain] });
  const text = (await methods.read("project"))!.text;
  expect(text).toContain(`Cloud teacher models were configured as ${chain.join(", then ")}.`);
  expect(text).toContain(`Cloud teacher models configured during the run were ${primary}, ${switched}, ${chain[2]}, and ${validationPrimary}.`);
  expect(text).not.toMatch(/fallback|primary model only|answered/i);
  const cached = await fixture.run();
  for (const report of [initial, cached]) {
    expect(report).toMatchObject({ teacherRequests, teacherModels, teacherFallbackUsed: usedFallback });
  }
  expect(cached.teacherConfiguration).toEqual({ initial: chain, changes: [] });
  expect(fixture.generated).toHaveLength(2);
});

it("reports held-out misses without triggering a teacher rewrite", async () => {
  const fixture = await preflightFixture(["val-only-weak"]);
  const report = await fixture.run();
  expect(report).toMatchObject({
    stopReason: "PASSED_PREFLIGHT",
    validationWatchlist: [{ code: "AA", support: report.iterations[0].val.perCode.AA.support }],
    iterations: [{ weak: [] }],
  });
  expect(fixture.rewrites).toEqual([]);
  expect(await fixture.stores.reports.latest("project")).toEqual(report);
});

it("sends only the rejection flag when retrying from the best train version", async () => {
  const fixture = await preflightFixture(["baseline", "worse", "worse"]);
  const report = await fixture.run();
  expect(report).toMatchObject({ selectedVersion: 0, stopReason: "PLATEAU" });
  const [first, second] = fixture.rewrites;
  expect(second.userPrompt).toBe(first.userPrompt.replace('"previousAttemptRejected":false', '"previousAttemptRejected":true'));
});

it("keeps the best version if the rewrite teacher fails", async () => {
  const fixture = await preflightFixture(["baseline"]);
  fixture.teacher.rewrite = async () => { throw new Error("Teacher failed."); };
  expect(await fixture.run()).toMatchObject({ stopReason: "CLOUD_ERROR", selectedVersion: 0 });
});

it("surfaces rewrite quota exhaustion instead of publishing a generic cloud-failure result", async () => {
  const fixture = await preflightFixture(["baseline"]);
  const quota = new QuotaRetryAfterError(57_638_000, "gemini-fixture-fallback");
  fixture.teacher.rewrite = async () => { throw quota; };
  await expect(fixture.run()).rejects.toBe(quota);
  expect(await fixture.stores.reports.latest("project")).toBeNull();
});

it("waits at offline and paused checkpoints, then cancels without saving a partial report", async () => {
  const fixture = await preflightFixture(["perfect"]);
  fixture.setOnline(false);
  const run = fixture.start();
  await vi.waitFor(() => expect(fixture.progress.at(-1)?.wait).toBe("offline"));
  run.pause();
  fixture.setOnline(true);
  await vi.waitFor(() => expect(fixture.progress.at(-1)?.wait).toBe("paused"));
  expect(fixture.generated).toHaveLength(0);
  run.resume();
  await expect(run.result).resolves.toMatchObject({ stopReason: "PASSED_PREFLIGHT" });

  const offline = await preflightFixture(["perfect"]);
  offline.setOnline(false);
  const cancelled = offline.start();
  await vi.waitFor(() => expect(offline.progress.at(-1)?.wait).toBe("offline"));
  cancelled.cancel();
  await expect(cancelled.result).rejects.toMatchObject({ name: "AbortError" });
  expect(await offline.stores.reports.latest("project")).toBeNull();
});

it("evaluates cached rows with Nano offline and activates a reviewed recommendation on request", async () => {
  const fixture = await preflightFixture(["perfect"], { onDevice: true });
  const initial = await fixture.run();
  fixture.setOnline(false);
  const review = await fixture.start({ activate: false }).result;
  expect(review.deviceSource).toBe("on_device");
  expect((await fixture.stores.versions.active("project"))?.id).toBe(initial.iterations[0].prompt.id);
  await fixture.compile.activate("project", review.id);
  expect((await fixture.stores.versions.active("project"))?.id).toBe(review.iterations[0].prompt.id);
});

it("repairs a validation collision with fresh temporary IDs and rejects leaked answers", async () => {
  const fixture = await preflightFixture(["perfect"], { leak: true });
  const result = await fixture.run();
  expect(fixture.generated).toHaveLength(3);
  expect(result.iterations[0].val.n).toBe(32);
  expect(fixture.generated[2].specIds).toEqual(["s001"]);
  expect(fixture.generated[2].userPrompt).not.toContain(fixture.trainingTexts[0]);
});

it("blocks a rewrite prompt containing held-out data even when it comes from a training prediction", async () => {
  const fixture = await preflightFixture(["baseline"]);
  const code = fixture.coder.code;
  fixture.coder.code = async (...args) => {
    const output = await code(...args);
    if (args[1][0]?.rowId.startsWith("t")) output[0].rowId = "v001";
    return output;
  };
  await expect(fixture.run()).rejects.toThrow(/training IDs/);
  expect(fixture.rewrites).toHaveLength(0);
});

it("blocks held-out text found in an outgoing rewrite request", async () => {
  const fixture = await preflightFixture(["baseline", "improved", "worse"]);
  const rewrite = fixture.teacher.rewrite;
  fixture.teacher.rewrite = async (...args) => {
    const result = await rewrite(...args);
    result.spec.changeNotes = fixture.validationTexts[0];
    return result;
  };
  await expect(fixture.run()).rejects.toThrow(/held-out validation data/);
  expect(fixture.rewrites).toHaveLength(1);
});

it("keeps usable T1 answers from a partial response and repairs only the remaining specs", async () => {
  const fixture = await preflightFixture(["perfect"]);
  const generate = fixture.teacher.generate;
  fixture.teacher.generate = async (...args) => {
    const response = await generate(...args);
    return fixture.generated.length === 1 ? { ...response, items: response.items.slice(0, 3) } : response;
  };

  await expect(fixture.run()).resolves.toMatchObject({ stopReason: "PASSED_PREFLIGHT", syntheticCount: 64 });
  expect(fixture.generated.map(request => [request.specIds.length, request.repair])).toEqual([
    [32, false], [29, true], [32, false],
  ]);
});

it.each([true, false])("re-asks once with the budget overage and only evaluates a fitting repair (fits=%s)", async fits => {
  const fixture = await preflightFixture(["baseline", "perfect"]);
  const rewrite = fixture.teacher.rewrite;
  fixture.teacher.rewrite = async (...args) => {
    const reply = await rewrite(...args);
    if (fixture.rewrites.length === 1 || !fits) reply.spec.codes[0].definition = "Oversized instruction. ".repeat(1600);
    return reply;
  };

  const report = await fixture.run();
  const [initial, repair] = fixture.rewrites;
  expect(fixture.rewrites).toHaveLength(2);
  expect(repair.budgetOverage).toBeGreaterThan(0);
  expect(repair.userPrompt).toContain(initial.userPrompt);
  expect(repair.userPrompt).toContain(`${repair.budgetOverage} estimated tokens`);
  expect(repair.userPrompt).not.toMatch(/\bv\d{3}\b|Val-only|valAccuracy|calibration/);
  if (fits) {
    expect(report).toMatchObject({ stopReason: "TARGET", selectedVersion: 1 });
  } else {
    expect(report).toMatchObject({ stopReason: "PLATEAU", selectedVersion: 0, budgetOverage: expect.any(Number) });
  }
});

it("publishes answer counts without a rate during stress generation", async () => {
  const fixture = await preflightFixture(["perfect"]);
  await fixture.run();
  const generated = fixture.progress.filter(update => update.stage === "generate" && update.rowsDone > 0);
  expect(generated.at(-1)).toMatchObject({ rowsDone: 64, rowsTotal: 64, source: "in_cloud" });
  expect(generated.every(update => update.rowsPerSecond === undefined)).toBe(true);
});

it.each([true, false])("only computes a rate from at least a second of Nano transport time (on device=%s)", async onDevice => {
  const fixture = await preflightFixture(["perfect"], { onDevice });
  const code = fixture.coder.code;
  const times = [400, 1_200];
  fixture.coder.code = (prompt, items, options) => code(prompt, items, {
    ...options,
    onCall: result => options?.onCall?.({ ...result, latencyMs: times.shift()! }),
  });
  await fixture.run();
  const measured = fixture.progress.filter(update => update.stage === "code" && update.rowsDone > 0);
  expect(measured).toHaveLength(2);
  expect(measured.map(update => update.rowsPerSecond)).toEqual([undefined, onDevice ? 40 : undefined]);
});

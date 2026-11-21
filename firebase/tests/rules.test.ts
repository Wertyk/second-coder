import { firestorePreflight } from "../../src/infrastructure/firebase/firestore/preflightStores";
import { fakePreflightStores, preflightFixture } from "../../tests/fakes/preflight";
import { readFileSync } from "node:fs";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import firebase from "firebase/compat/app";
import "firebase/compat/firestore";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const projectId = "demo-second-coder";
const projectPath = "users/owner/projects/project";
const setPath = `${projectPath}/syntheticSets/train-1`;
const now = firebase.firestore.FieldValue.serverTimestamp;
const hash = "a".repeat(64);

const syntheticMetrics = {
  valAccuracy: 0.9, trainAccuracy: 0.85, routePooledAcc: 0.94, routeCoverage: 0.84, valKappa: 0.88,
  stressValN: 50, stressTrainN: 50, weakCodes: ["WORKLOAD", "OTHER"], routeLevels: ["high"], stopReason: "TARGET",
};
const iteration = {
  version: 1, promptVersionId: "aaaaaaaa-v1", accepted: true, valAccuracy: 0.9, trainAccuracy: 0.8, valKappa: 0.87,
  nanoCalls: 20, msPerRow: 790, onDeviceCount: 100, inCloudCount: 0, weakCodes: ["BOUNDARIES"], stopReason: "TARGET",
};

const documents = {
  projects: {
    path: projectPath,
    data: () => ({ name: "Work survey", createdAt: now(), updatedAt: now(), headVersionId: null, codeCount: 3 }),
    update: { name: "Renamed survey" },
  },
  codebookVersions: {
    path: `${projectPath}/codebookVersions/version-1`,
    data: () => ({
      codebookHash: hash, version: 1, codebookJson: '{"codes":[]}', specJson: '{"rules":[]}',
      systemPrompt: "Assign one category.", parentVersionId: null, author: "teacher",
      teacherModel: "gemini-4-hydrogen", schemaVersion: 1, syntheticMetrics, createdAt: now(),
    }),
    update: { systemPrompt: "Edited prompt." },
  },
  compileReports: {
    path: `${projectPath}/compileReports/report-1`,
    data: () => ({
      codebookHash: hash, teacherModel: "gemini-4-hydrogen", deviceSource: "on_device", syntheticCount: 100,
      iterationCount: 2, bestVersion: 1, stopReason: "TARGET", createdAt: now(),
    }),
    update: { stopReason: "PLATEAU" },
  },
  iterations: {
    path: `${projectPath}/compileReports/report-1/iterations/1`,
    data: () => ({ ...iteration, createdAt: now() }),
    update: { accepted: false },
  },
  syntheticSets: {
    path: setPath,
    data: () => ({
      codebookHash: hash, generatorVersion: "stress-v1", teacherModel: "gemini-4-hydrogen",
      split: "train", count: 50, createdAt: now(),
    }),
    update: { count: 49 },
  },
  examples: {
    path: `${setPath}/examples/t001`,
    data: () => ({
      text: "Deadlines piled up every week.", code: "WORKLOAD", kind: "boundary", split: "train",
      confusableWith: "BOUNDARIES", origin: "gen", createdAt: now(),
    }),
    update: { text: "Changed." },
  },
};

let env: RulesTestEnvironment;

beforeAll(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error("Run the Firestore rules suite with pnpm test:rules.");
  }
  env = await initializeTestEnvironment({
    projectId,
    firestore: { rules: readFileSync(new URL("../firestore.rules", import.meta.url), "utf8") },
  });
});

beforeEach(async () => env.clearFirestore());
afterAll(async () => env?.cleanup());

const owner = () => env.authenticatedContext("owner").firestore();
const other = () => env.authenticatedContext("other").firestore();
const guest = () => env.unauthenticatedContext().firestore();

describe.each(Object.entries(documents))("%s", (_, { path, data, update }) => {
  it("lets the owner create, read and delete a valid document", async () => {
    const doc = owner().doc(path);
    await assertSucceeds(doc.set(data()));
    expect((await assertSucceeds(doc.get())).exists).toBe(true);
    await assertSucceeds(doc.delete());
    expect((await assertSucceeds(doc.get())).exists).toBe(false);
  });

  it.each([["other uid", other], ["unauthenticated client", guest]] as const)(
    "denies a %s creating, reading, updating, and deleting",
    async (_actor, db) => {
      const doc = db().doc(path);
      await assertFails(doc.set(data()));
      await assertSucceeds(owner().doc(path).set(data()));
      await assertFails(doc.get());
      await assertFails(doc.update(update));
      await assertFails(doc.delete());
    },
  );

  it.each([
    ["survey rows", { rows: [{ text: "Survey row" }] }],
    ["gold labels", { gold: [{ rowId: "r1", code: "WORKLOAD" }] }],
    ["an unknown scalar", { extra: "x" }],
  ])("denies %s added by the owner", async (_label, extra) => {
    await assertFails(owner().doc(path).set({ ...data(), ...extra }));
  });

  it("denies a client-supplied creation timestamp", async () => {
    await assertFails(owner().doc(path).set({ ...data(), createdAt: firebase.firestore.Timestamp.fromMillis(0) }));
  });
});

describe("project metadata", () => {
  it("lets the owner update metadata and keeps createdAt immutable", async () => {
    const doc = owner().doc(projectPath);
    await assertSucceeds(doc.set(documents.projects.data()));
    await assertSucceeds(doc.update({ name: "New name", updatedAt: now() }));
    expect((await assertSucceeds(doc.get())).get("name")).toBe("New name");
    await assertFails(doc.update({ createdAt: now() }));
    await assertFails(doc.update({ labels: [] }));
    await assertFails(doc.update({ name: "a".repeat(121) }));
    await assertFails(doc.update({ codeCount: 11 }));
  });

  it("denies a project id with path-like characters", async () => {
    await assertFails(owner().doc("users/owner/projects/bad.id").set(documents.projects.data()));
  });
});

it.each([documents.codebookVersions, documents.compileReports, documents.iterations, documents.syntheticSets, documents.examples])(
  "denies owner updates to immutable document $path",
  async ({ path, data, update }) => {
    const doc = owner().doc(path);
    await assertSucceeds(doc.set(data()));
    await assertFails(doc.update(update));
  },
);

it.each([
  "rows/x",
  "users/owner/rows/x",
  "users/owner/ledger/x",
  `${projectPath}/rows/x`,
  `${projectPath}/labels/x`,
  `${projectPath}/gold/x`,
  `${projectPath}/consents/x`,
  `${setPath}/labels/x`,
  `${projectPath}/compileReports/report-1/rows/x`,
])("denies owner writes and reads at %s", async path => {
  const doc = owner().doc(path);
  await assertFails(doc.set({ text: "Survey row" }));
  await assertFails(doc.get());
});

it.each([
  ["name", documents.projects, "a".repeat(120), "a".repeat(121)],
  ["systemPrompt", documents.codebookVersions, "a".repeat(24_000), "a".repeat(24_001)],
  ["codebookJson", documents.codebookVersions, "a".repeat(60_000), "a".repeat(60_001)],
  ["iterationCount", documents.compileReports, 10, 11],
  ["weakCodes", documents.iterations, Array.from({ length: 12 }, (_, i) => `CODE_${i}`), Array.from({ length: 13 }, (_, i) => `CODE_${i}`)],
  ["count", documents.syntheticSets, 300, 301],
  ["text", documents.examples, "a".repeat(1_200), "a".repeat(1_201)],
] as const)("accepts %s at its limit and denies a larger value", async (field, { path, data }, max, tooLarge) => {
  const doc = owner().doc(path);
  await assertFails(doc.set({ ...data(), [field]: tooLarge }));
  await assertSucceeds(doc.set({ ...data(), [field]: max }));
});

describe("nested shapes are fully validated", () => {
  const codes = (n: number) => Array.from({ length: n }, (_, i) => `CODE_${i}`);

  it("accepts the legitimate nested shapes", async () => {
    await assertSucceeds(owner().doc(documents.codebookVersions.path).set(documents.codebookVersions.data()));
    await assertSucceeds(owner().doc(documents.compileReports.path).set(documents.compileReports.data()));
    for (const n of ["0", "1", "2"]) {
      await assertSucceeds(owner().doc(`${documents.compileReports.path}/iterations/${n}`).set({
        ...iteration, version: Number(n), createdAt: now(),
      }));
    }
    await assertSucceeds(owner().doc(`${projectPath}/codebookVersions/v-null`).set({
      ...documents.codebookVersions.data(), syntheticMetrics: null, specJson: '{"x":1}',
    }));
  });

  it("accepts 12 weak codes and denies 13", async () => {
    const doc = owner().doc(documents.codebookVersions.path);
    await assertFails(doc.set({ ...documents.codebookVersions.data(), syntheticMetrics: { weakCodes: codes(13) } }));
    await assertSucceeds(doc.set({ ...documents.codebookVersions.data(), syntheticMetrics: { weakCodes: codes(12) } }));
  });

  it.each([
    ["an unknown key (goldLabels)", { goldLabels: [] }],
    ["an unknown key (rows)", { rows: [] }],
    ["a nested map value", { valAccuracy: { rows: ["Survey row"] } }],
    ["an out-of-range accuracy", { valAccuracy: 1.5 }],
    ["a lowercase weak code", { weakCodes: ["workload"] }],
    ["a non-string weak code", { weakCodes: [{ text: "Survey row" }] }],
    ["an unknown routing level", { routeLevels: ["always"] }],
    ["an unknown stop reason", { stopReason: "DONE" }],
  ])("denies syntheticMetrics with %s", async (_label, metrics) => {
    await assertFails(owner().doc(documents.codebookVersions.path).set({
      ...documents.codebookVersions.data(), syntheticMetrics: metrics,
    }));
  });

  it.each([
    ["a nested codebook map", { codebookJson: { codes: [], rows: [] } }],
    ["a nested spec map", { specJson: { rules: [] } }],
    ["an unknown author", { author: "human" }],
    ["a malformed hash", { codebookHash: "not-a-hash" }],
  ])("denies a codebook version with %s", async (_label, invalid) => {
    await assertFails(owner().doc(documents.codebookVersions.path).set({ ...documents.codebookVersions.data(), ...invalid }));
  });

  it.each([
    ["a train metrics block", { ...iteration, train: { perCode: {} } }],
    ["a val metrics block", { ...iteration, val: { n: 50 } }],
    ["gold labels", { ...iteration, gold: [] }],
    ["an unknown key", { ...iteration, extra: 1 }],
    ["a missing required key", { version: 1, accepted: true, valAccuracy: 0.9 }],
    ["a lowercase weak code", { ...iteration, weakCodes: ["boundaries"] }],
    ["a map in weak codes", { ...iteration, weakCodes: [{ rowId: "r1" }] }],
    ["a string version", { ...iteration, version: "1" }],
  ])("denies a report iteration with %s", async (_label, bad) => {
    await assertFails(owner().doc(documents.iterations.path).set({ ...bad, createdAt: now() }));
  });

  it.each(["11", "x", "01a"])("denies an iteration id %s", async n => {
    await assertFails(owner().doc(`${documents.compileReports.path}/iterations/${n}`).set(documents.iterations.data()));
  });

  it("denies an embedded iterations list on the report summary", async () => {
    await assertFails(owner().doc(documents.compileReports.path).set({
      ...documents.compileReports.data(), iterations: [iteration],
    }));
  });

  it("denies a synthetic set that embeds examples", async () => {
    await assertFails(owner().doc(setPath).set({
      ...documents.syntheticSets.data(), examples: [{ text: "Survey row", code: "WORKLOAD" }],
    }));
  });

  it.each([
    ["a gold field", { gold: "WORKLOAD" }],
    ["a row id", { rowId: "r001" }],
    ["an unknown kind", { kind: "real" }],
    ["an unknown split", { split: "gold" }],
    ["a lowercase code", { code: "workload" }],
    ["a bad confusable code", { confusableWith: "x" }],
    ["an empty text", { text: "" }],
  ])("denies an example with %s", async (_label, invalid) => {
    await assertFails(owner().doc(documents.examples.path).set({ ...documents.examples.data(), ...invalid }));
  });

  it.each(["r001", "row-1", "t", `t${"a".repeat(41)}`])("denies an example id %s", async eid => {
    await assertFails(owner().doc(`${setPath}/examples/${eid}`).set(documents.examples.data()));
  });

  it.each(["t001", "v017", "x2-04"])("accepts the synthetic example id %s", async eid => {
    await assertSucceeds(owner().doc(`${setPath}/examples/${eid}`).set(documents.examples.data()));
  });
});

it("accepts the pre-flight adapter's actual batches, including an undefined routing accuracy", async () => {
  const db = owner();
  const remote = firestorePreflight({
    async exists(path) { return (await db.doc(path).get()).exists; },
    async write(documents) {
      const batch = db.batch();
      for (const { path, fields } of documents) {
        batch.set(db.doc(path), { ...fields, createdAt: now() });
      }
      await assertSucceeds(batch.commit());
    },
  }, { ensureSignedIn: async () => ({ uid: "owner" }) }, async () => {});
  const stores = fakePreflightStores();
  const { synthetic } = stores;
  const fixture = await preflightFixture(["worse", "worse", "worse"], { stores: {
    ...stores,
    synthetic: { ...synthetic, save: async set => {
      await synthetic.save(set);
      await remote.save({ id: set.id, kind: "stress", set });
    } },
  } });
  const report = await fixture.run();
  const selected = await stores.versions.active("project");
  const codebook = JSON.parse(fixture.generated[0].userPrompt.split("CODEBOOK JSON: ")[1].split("\n")[0]);
  expect(report.threshold).toEqual({ levels: [], coverage: 0, pooledAcc: null });
  await remote.save({ id: report.id, kind: "report", result: { report, selected: selected!, codebook } });
  const version = (await db.doc(`${projectPath}/codebookVersions/${selected?.id}`).get()).data();
  expect(version?.syntheticMetrics.routeLevels).toEqual([]);
  expect(version?.syntheticMetrics).not.toHaveProperty("routePooledAcc");
  expect((await db.doc(`${projectPath}/compileReports/${report.id}/iterations/0`).get()).data()).toMatchObject({ accepted: true });
});

import { defaults } from "../../src/application/config/defaults";
import type { ConfigPort } from "../../src/application/ports/config";
import { importDataset } from "../../src/application/usecases/importDataset";
import { markDemo } from "../../src/domain/privacy/brands";
import { baselineSpec } from "../../src/domain/compile/prompting/system";
import type { PromptVersion } from "../../src/domain/compile/report";
import { webLocks } from "../../src/infrastructure/browser/webLocks";
import { LocalDatabase } from "../../src/infrastructure/persistence/dexie/db";
import { dexieRepositories } from "../../src/infrastructure/persistence/dexie/repositories";
import { book } from "./fixtures";

export function connection(initial = true) {
  let online = initial;
  const listeners = new Set<() => void>();
  return {
    isOnline: () => online,
    setOnline(value: boolean) {
      online = value;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export function codingConfig(size = 5): ConfigPort {
  return {
    get: () => ({ ...defaults, coder_batch_size: size, retry_max_attempts: 1 }),
    init: async () => ({ source: "default", warnings: [] }),
  };
}

export async function demoProject(db: LocalDatabase, texts: string[]) {
  const id = "demo";
  await db.projects.add({ id, name: "Demo project", kind: "DEMO", activeCodebookId: null });
  await db.rows.bulkAdd(texts.map((text, i) => ({
    id: `${id}:${i + 1}`, projectId: id, ordinal: i + 1, text: markDemo(text), synthetic: true,
  })));
  return activatePrompt(db, id);
}

export async function realProject(db: LocalDatabase, texts: string[], projectId = "survey") {
  const { projects, rows, transaction } = dexieRepositories(db);
  await importDataset({
    projects, rows, transaction, lock: webLocks, ids: { next: () => projectId },
    csv: {
      async parse() { return { ok: true, value: { headers: ["answer"], records: texts.map(answer => ({ answer })) } }; },
      async preview() { throw new Error("Not used."); },
    },
  }).commit(new File([], "survey.csv"), "answer");
  return activatePrompt(db, projectId);
}

async function activatePrompt(db: LocalDatabase, projectId: string) {
  const version: PromptVersion = {
    id: `${projectId}-prompt`, projectId, codebookId: `${projectId}-book`, codebookHash: "fictional-hash",
    systemPrompt: "Code these survey answers.", systemTokensEst: 7, version: 0, author: "builder",
    spec: baselineSpec(book), trimmed: [],
    threshold: { levels: ["high"], pooledAcc: 0.932, coverage: 0.6 },
    metrics: { valAccuracy: 0.8, trainAccuracy: 0.9, valKappa: null },
  };
  await db.projects.update(projectId, { activeCodebookId: version.codebookId, activePromptVersionId: version.id });
  await db.promptVersions.add(version);
  return version;
}

import type { LedgerPort } from "../../../application/ports/ledger";
import type { LocalDataPorts } from "../../../application/ports/repositories";
import { dexieLedger } from "./ledgerRepository";
import type { LocalDatabase } from "./db";

export function dexieRepositories(db: LocalDatabase): LocalDataPorts & { ledger: LedgerPort } {
  return {
    ledger: dexieLedger(db),
    transaction: { run: operation => db.transaction("rw", [db.projects, db.rows, db.codebooks], operation) },
    projects: {
      async add(project) { await db.projects.add(project); },
      get: id => db.projects.get(id),
      list: () => db.projects.toCollection().sortBy("name"),
    },
    rows: {
      async addMany(rows) { await db.rows.bulkAdd(rows); },
      list: projectId => db.rows.where("projectId").equals(projectId).sortBy("ordinal"),
      count: projectId => db.rows.where("projectId").equals(projectId).count(),
    },
    codebooks: {
      async head(projectId) {
        const id = (await db.projects.get(projectId))?.activeCodebookId;
        return id ? await db.codebooks.get(id) ?? null : null;
      },
      history: async projectId => (await db.codebooks.where("projectId").equals(projectId).sortBy("version")).reverse(),
      append: version => db.transaction("rw", [db.projects, db.codebooks], async () => {
        await db.codebooks.add(version);
        const updated = await db.projects.update(version.projectId, { activeCodebookId: version.id, activePromptVersionId: null });
        if (!updated) throw new Error("Project not found.");
      }),
    },
  };
}

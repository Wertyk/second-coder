import { liveQuery } from "dexie";
import type { CodingContext, CodingLabel, CodingRunStore } from "../../../application/ports/codingRun";
import type { LocalDatabase } from "./db";

export function dexieCodingRuns(db: LocalDatabase): CodingRunStore {
  function read(projectId: string): Promise<CodingContext> {
    return db.transaction("r", [db.projects, db.rows, db.promptVersions, db.runs, db.labels], async () => {
      const project = await db.projects.get(projectId);
      const activeId = project?.activePromptVersionId;
      const version = activeId ? await db.promptVersions.get(activeId) : undefined;
      const active = version?.projectId === projectId && version.codebookId === project?.activeCodebookId ? version : null;
      const rows = await db.rows.where("projectId").equals(projectId).sortBy("ordinal");
      const runs = (await db.runs.where("projectId").equals(projectId).sortBy("updatedAt")).reverse();
      const run = runs.find(item => item.status === "running" || item.status === "paused" || item.status === "failed")
        ?? (active ? runs.find(item => item.promptVersionId === active.id) : runs[0]);
      const prompt = run ? await db.promptVersions.get(run.promptVersionId) ?? null : active;
      const labels = run ? (await db.labels.where("promptVersionId").equals(run.promptVersionId).toArray())
        .filter((label): label is CodingLabel => "routing" in label) : [];
      return { project, active, rows, run, prompt, labels };
    });
  }

  return {
    read,
    subscribe(projectId, update, onError) {
      const subscription = liveQuery(() => read(projectId)).subscribe({ next: update, error: onError });
      return () => subscription.unsubscribe();
    },
    async add(run) { await db.runs.add(run); },
    async setStatus(id, status, updatedAt) {
      if (!await db.runs.update(id, { status, updatedAt })) throw new Error("Coding run not found.");
    },
    async commitBatch(run, labels) {
      await db.transaction("rw", db.runs, db.labels, async () => {
        const current = await db.runs.get(run.id);
        if (current?.status !== "running" || current.cursor !== run.cursor - 1) {
          throw new Error("The coding run advanced before this batch could be saved.");
        }
        await db.labels.bulkAdd(labels);
        await db.runs.put(run);
      });
    },
    async saveReview(original, resolution) {
      await db.transaction("rw", db.labels, async () => {
        const label = await db.labels.get(original.id);
        if (!label || !("routing" in label) || label.routing !== "review") throw new Error("The coding suggestion is unavailable.");
        const existing = await db.labels.get(resolution.id);
        if (existing?.code === resolution.code) return;
        if (existing) throw new Error("This response has already been reviewed.");
        await db.labels.add(resolution);
      });
    },
  };
}

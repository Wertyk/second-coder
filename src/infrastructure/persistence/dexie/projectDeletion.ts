import type { ProjectDeletionStore } from "../../../application/ports/projectDeletion";
import type { LocalDatabase } from "./db";

export function dexieProjectDeletion(db: LocalDatabase): ProjectDeletionStore {
  return {
    erase(projectId, options, { now, ownerUid }) {
      return db.transaction("rw", [
        db.projects, db.rows, db.labels, db.runs, db.goldSamples, db.consents, db.promptVersions,
        db.codebooks, db.preflightRuns, db.compileReports, db.stressSets, db.synthetic, db.jobs, db.ledger,
      ], async () => {
        if (!await db.projects.get(projectId)) return false;

        const rows = db.rows.where("projectId").equals(projectId);
        const runs = db.runs.where("projectId").equals(projectId);
        const consents = db.consents.where("projectId").equals(projectId);
        const versions = db.promptVersions.where("projectId").equals(projectId);
        const codebooks = db.codebooks.where("projectId").equals(projectId);
        const preflights = db.preflightRuns.where("projectId").equals(projectId);
        const reports = db.compileReports.where("projectId").equals(projectId);
        const stressSets = db.stressSets.where("projectId").equals(projectId);
        const [rowIds, runIds, promptVersions, books, preflightIds, compileReports, sets] = await Promise.all([
          rows.primaryKeys(), runs.primaryKeys(), versions.toArray(), codebooks.toArray(),
          preflights.primaryKeys(), reports.toArray(), stressSets.toArray(),
        ]);
        const payloadRefs = new Set([
          ...runIds, ...preflightIds, ...compileReports.map(report => report.id), ...sets.map(set => set.id),
        ]);
        const hashes = new Set([
          ...books.map(book => book.hash), ...promptVersions.map(prompt => prompt.codebookHash),
          ...sets.map(set => set.codebookHash), ...compileReports.map(report => report.codebookHash),
        ]);

        await db.labels.where("rowId").anyOf(rowIds).delete();
        await db.jobs.filter(job => job.projectId === undefined ? payloadRefs.has(job.payloadRef) : job.projectId === projectId).delete();
        await rows.delete();
        await runs.delete();
        await db.goldSamples.delete(projectId);
        await consents.delete();
        await versions.delete();
        await codebooks.delete();
        await preflights.delete();
        await reports.delete();
        // Reused stress sets are saved as copies owned by the consuming project.
        await stressSets.delete();
        // Older examples were shared by hash, so keep those still used by another project.
        for (const hash of hashes) {
          const [bookCount, setCount, promptCount, reportCount] = await Promise.all([
            db.codebooks.where("hash").equals(hash).count(), db.stressSets.where("codebookHash").equals(hash).count(),
            db.promptVersions.where("codebookHash").equals(hash).count(), db.compileReports.where("codebookHash").equals(hash).count(),
          ]);
          if (!bookCount && !setCount && !promptCount && !reportCount) await db.synthetic.where("codebookHash").equals(hash).delete();
        }
        if (options.clearLedger) await db.ledger.where("projectId").equals(projectId).delete();
        await db.projects.delete(projectId);
        if (options.deleteCloudCopies) {
          await db.jobs.put({
            id: `project-delete-${projectId}`, kind: "project-delete", payloadRef: projectId, projectId,
            ...(ownerUid !== null && { ownerUid }),
            status: "pending", attempts: 0, nextAt: 0, createdAt: now,
          });
        }
        return true;
      });
    },
  };
}

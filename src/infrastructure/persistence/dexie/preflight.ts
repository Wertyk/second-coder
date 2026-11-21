import type { RecordedPreflightStore } from "../../../application/ports/results";
import { liveQuery } from "dexie";
import type { CloudSyncJob } from "../../../application/ports/cloudSync";
import type { PreflightStores, PreflightSyncJob, PreflightSyncQueue } from "../../../application/ports/preflight";
import { codebookForTeacher } from "../../../domain/compile/teacherPrompts";
import type { LocalDatabase } from "./db";

const syncKinds = ["preflight-stress", "preflight-report", "project-delete"] as const;
const teacherJobKind = "preflight-cloud";

const teacherJobId = (runId: string) => `preflight-cloud-${runId}`;

async function removeCheckpoint(db: LocalDatabase, runId: string) {
  await db.preflightRuns.delete(runId);
  await db.jobs.delete(teacherJobId(runId));
}

function syncJob(kind: "stress" | "report", payloadRef: string, projectId: string, createdAt: number) {
  return { id: `preflight-${kind}-${payloadRef}`, kind: `preflight-${kind}`, payloadRef, projectId,
    status: "pending", attempts: 0, nextAt: 0, createdAt } as const;
}

export function dexiePreflight(db: LocalDatabase, onSaved?: () => void, now = Date.now): PreflightStores & RecordedPreflightStore {
  return {
    useRecorded(projectId, recording) {
      return db.transaction("rw", [db.projects, db.codebooks, db.compileReports, db.preflightRuns, db.promptVersions], async () => {
        const project = await db.projects.get(projectId);
        if (project?.kind !== "DEMO" || !project.activeCodebookId || !recording.portablePrompt ||
            recording.deviceSource !== "on_device") return false;
        const book = await db.codebooks.get(project.activeCodebookId);
        if (!book || book.hash !== recording.codebookHash ||
            await db.compileReports.where("projectId").equals(projectId).count() ||
            await db.preflightRuns.where("projectId").equals(projectId).count()) return false;

        const id = `recorded:${projectId}:${recording.id}`;
        const ids = new Map(recording.iterations.map(({ prompt }) => [prompt.id, `${id}-v${prompt.version}`]));
        const iterations = recording.iterations.map(iteration => ({
          ...iteration, prompt: {
            ...iteration.prompt,
            id: ids.get(iteration.prompt.id)!,
            parentId: iteration.prompt.parentId ? ids.get(iteration.prompt.parentId) : undefined,
          },
        }));
        const selected = iterations.find(({ prompt }) => prompt.version === recording.selectedVersion);
        if (!selected?.prompt.systemPrompt) return false;
        const { train, val, prompt } = selected;
        await db.promptVersions.put({
          ...prompt, projectId, codebookId: book.id, codebookHash: book.hash, threshold: recording.threshold,
          metrics: { trainAccuracy: train.accuracy, valAccuracy: val.accuracy, valKappa: val.kappa },
          calibrationSource: "recorded",
          recordedReport: { ...recording, id, projectId, codebookId: book.id, iterations },
        });
        await db.projects.update(projectId, { activePromptVersionId: prompt.id });
        return true;
      });
    },
    checkpoints: {
      load: projectId => db.preflightRuns.where("projectId").equals(projectId).first(),
      async add(run) { await db.preflightRuns.add(run); },
      async save(run) {
        await db.transaction("rw", db.preflightRuns, db.jobs, async () => {
          await db.preflightRuns.put(run);
          if (run.waiting) {
            await db.jobs.put({
              id: teacherJobId(run.id), kind: teacherJobKind, payloadRef: run.id, projectId: run.projectId,
              status: "pending", attempts: 0, nextAt: 0,
            });
          } else {
            await db.jobs.delete(teacherJobId(run.id));
          }
        });
      },
      discard: id => db.transaction("rw", db.preflightRuns, db.jobs, () => removeCheckpoint(db, id)),
    },
    synthetic: {
      get: (projectId, hash, version) => db.transaction("r", db.stressSets, async () => {
        const local = await db.stressSets.where("[projectId+codebookHash+generatorVersion]").equals([projectId, hash, version]).first();
        return local ?? db.stressSets.where("[codebookHash+generatorVersion]").equals([hash, version]).first();
      }),
      async save(set) {
        await db.transaction("rw", db.stressSets, db.jobs, async () => {
          await db.stressSets.add(set);
          await db.jobs.add(syncJob("stress", set.id, set.projectId, now()));
        });
        onSaved?.();
      },
    },
    reports: {
      latest: projectId => db.transaction("r", db.projects, db.compileReports, async () => {
        const project = await db.projects.get(projectId);
        if (!project?.activeCodebookId) return null;
        const reports = await db.compileReports.where("projectId").equals(projectId)
          .filter(report => report.codebookId === project.activeCodebookId).sortBy("createdAt");
        return reports.at(-1) ?? null;
      }),
      async save({ report, selected }, activate) {
        await db.transaction("rw", [db.projects, db.compileReports, db.promptVersions, db.jobs, db.preflightRuns], async () => {
          const project = await db.projects.get(report.projectId);
          if (project?.activeCodebookId !== report.codebookId) throw new Error("Codebook changed during pre-flight. Run it again for the current codebook.");
          await db.compileReports.add(report);
          await db.promptVersions.add(selected);
          if (activate) await db.projects.update(report.projectId, { activePromptVersionId: selected.id });
          await db.jobs.add(syncJob("report", report.id, report.projectId, now()));
          await removeCheckpoint(db, report.id);
        });
        onSaved?.();
      },
    },
    versions: {
      active: projectId => db.transaction("r", db.projects, db.promptVersions, async () => {
        const project = await db.projects.get(projectId);
        if (!project?.activePromptVersionId) return null;
        const current = await db.promptVersions.get(project.activePromptVersionId);
        return current?.codebookId === project.activeCodebookId ? current : null;
      }),
      activate: (projectId, reportId) => db.transaction("rw", db.projects, db.compileReports, db.promptVersions, async () => {
        const project = await db.projects.get(projectId);
        const report = await db.compileReports.get(reportId);
        if (!report || report.projectId !== projectId) throw new Error("Pre-flight report not found.");
        if (project?.activeCodebookId !== report.codebookId) throw new Error("Codebook changed. Run pre-flight for the current codebook.");
        const selected = report.iterations.find(iteration => iteration.prompt.version === report.selectedVersion)?.prompt;
        if (!selected || !await db.promptVersions.get(selected.id)) throw new Error("Prompt version not found.");
        await db.projects.update(projectId, { activePromptVersionId: selected.id });
      }),
    },
  };
}

export function dexiePreflightQueue(db: LocalDatabase): PreflightSyncQueue {
  const syncJobs = () => db.jobs.where("kind").anyOf(syncKinds);
  function diagnostics(): Promise<CloudSyncJob[]> {
    return db.transaction("r", db.jobs, db.preflightRuns, async () => {
      const jobs = await db.jobs.where("kind").anyOf([...syncKinds, teacherJobKind])
        .filter(job => job.kind !== teacherJobKind || job.status === "blocked").toArray();
      const rows: CloudSyncJob[] = [];
      for (const { id, kind, payloadRef, attempts, status, lastAttemptAt, lastErrorCode, createdAt } of jobs) {
        if (kind === teacherJobKind && await db.preflightRuns.get(payloadRef)) continue;
        rows.push({
          id, kind: kind === teacherJobKind ? "interrupted-preflight" :
            kind === "preflight-stress" || kind === "preflight-report" ? kind : "project-delete",
          attempts, status: status === "failed" ? "blocked" : status,
          lastErrorCode: status === "failed" ? "unknown" : lastErrorCode, lastAttemptAt, createdAt,
        });
      }
      return rows.sort((a, b) => (b.lastAttemptAt ?? b.createdAt ?? 0) - (a.lastAttemptAt ?? a.createdAt ?? 0));
    });
  }

  return {
    subscribe(update, onError) {
      const subscription = liveQuery(diagnostics).subscribe({ next: update, error: onError });
      return () => subscription.unsubscribe();
    },
    async retry(id) {
      await db.jobs.where("id").equals(id)
        .and(job => syncKinds.some(kind => kind === job.kind) && (job.status === "blocked" || job.status === "failed"))
        .modify({ status: "pending", attempts: 0, nextAt: 0, lastAttemptAt: undefined, lastErrorCode: undefined });
    },
    dismiss: id => db.transaction("rw", db.jobs, db.preflightRuns, async () => {
      const job = await db.jobs.get(id);
      if (job?.kind === teacherJobKind && job.status === "blocked" && !await db.preflightRuns.get(job.payloadRef)) {
        await db.jobs.delete(id);
      }
    }),
    async isPending(id) { return (await db.jobs.get(id))?.status === "pending"; },
    async pending(now = Date.now()) {
      const jobs = await syncJobs().filter(job => job.status === "pending" && job.nextAt <= now).toArray();
      const pending: (PreflightSyncJob & { attempts: number })[] = [];
      for (const job of jobs) {
        if (job.kind === "project-delete") {
          pending.push({ id: job.id, attempts: job.attempts, kind: job.kind, projectId: job.payloadRef, ownerUid: job.ownerUid });
          continue;
        }
        if (job.kind === "preflight-stress") {
          const set = await db.stressSets.get(job.payloadRef);
          if (set) {
            pending.push({ id: job.id, attempts: job.attempts, kind: "stress", set });
            continue;
          }
        } else {
          const report = await db.compileReports.get(job.payloadRef);
          const id = report?.iterations.find(item => item.prompt.version === report.selectedVersion)?.prompt.id;
          const selected = id ? await db.promptVersions.get(id) : undefined;
          const codebook = report && await db.codebooks.get(report.codebookId);
          if (report && selected && codebook) {
            pending.push({ id: job.id, attempts: job.attempts, kind: "report", result: { report, selected, codebook: codebookForTeacher(codebook.json) } });
            continue;
          }
        }
        await db.jobs.update(job.id, { status: "blocked", nextAt: 0, lastAttemptAt: now, lastErrorCode: "failed-precondition" });
      }
      return pending;
    },
    async complete(id, attempts, lastAttemptAt) {
      await db.jobs.update(id, { attempts, lastAttemptAt, lastErrorCode: undefined, nextAt: 0, status: "completed" });
    },
    async failed(id, { nextAt, ...metadata }) {
      await db.jobs.update(id, { ...metadata, nextAt: nextAt ?? 0, status: nextAt === null ? "blocked" : "pending" });
    },
  };
}

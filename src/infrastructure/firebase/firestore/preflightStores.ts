import type { AuthPort } from "../../../application/ports/auth";
import { CloudAccessRequiredError, type CloudAccess } from "../../../application/ports/cloudAccess";
import type { PreflightSyncJob } from "../../../application/ports/preflight";
import { canonicalJson } from "../../../domain/codebook/hash";
import type { CloudPayloadGuard } from "../../ai/guards/cloudTripwire";
import type { CompileResult, StressSet } from "../../../domain/compile/report";

export type DocumentFields = Record<string, unknown>;
export interface PreflightDocument { path: string; fields: DocumentFields }
export interface PreflightDocumentWriter {
  exists(path: string): Promise<boolean>;
  write(documents: readonly PreflightDocument[]): Promise<void>;
}

export interface ProjectDocumentDeletion {
  list(collectionPath: string): Promise<string[]>;
  remove(paths: readonly string[]): Promise<void>;
}

async function eraseCloudProject({ list, remove }: ProjectDocumentDeletion, projectPath: string) {
  const reports = await list(`${projectPath}/compileReports`);
  for (const report of reports) await remove(await list(`${report}/iterations`));
  await remove(reports);
  const sets = await list(`${projectPath}/syntheticSets`);
  for (const set of sets) await remove(await list(`${set}/examples`));
  await remove(sets);
  await remove(await list(`${projectPath}/codebookVersions`));
  await remove([projectPath]);
}

// Remote versions are immutable history. The active routing threshold comes from local Dexie,
// where migration v3 recalibrates saved versions.
function reportDocuments(projectPath: string, { report, selected, codebook }: CompileResult): PreflightDocument[] {
  const { codebookHash, teacherModel, deviceSource, syntheticCount, selectedVersion, stopReason } = report;
  const path = `${projectPath}/compileReports/${report.id}`;
  const summary = { codebookHash, teacherModel, deviceSource, syntheticCount, bestVersion: selectedVersion,
    iterationCount: report.iterations.length, stopReason };
  const codebookJson = canonicalJson(codebook);
  const documents: PreflightDocument[] = [{ path, fields: summary }];

  for (const { prompt, train, val, weak, accepted, nanoCalls, msPerRow, onDeviceCount, inCloudCount } of report.iterations) {
    if (!Number.isInteger(val.n) || val.n < 1 || val.accuracy == null || !Number.isFinite(val.accuracy)) {
      throw new RangeError("A persisted pre-flight iteration requires validation support and measured validation accuracy.");
    }
    const { author, id, version, parentId, systemPrompt, spec } = prompt;
    const weakCodes = weak.map(item => item.code);
    // An undefined validation kappa is written as null under the rules.
    const metrics = {
      valAccuracy: val.accuracy,
      ...(train.accuracy !== null && { trainAccuracy: train.accuracy }),
      valKappa: val.kappa, weakCodes,
    };
    documents.push({
      path: `${path}/iterations/${version}`,
      fields: { version, promptVersionId: id, accepted,
        ...metrics, nanoCalls, msPerRow: Math.min(msPerRow, 600_000), onDeviceCount, inCloudCount, stopReason },
    });

    const specJson = canonicalJson(spec);
    if (codebookJson.length > 60_000 || specJson.length > 24_000 || systemPrompt.length > 24_000) continue;
    const routing = version === selectedVersion ? {
      routeLevels: selected.threshold.levels,
      routeCoverage: selected.threshold.coverage,
      // Omit routePooledAcc when undefined. The rules accept numbers only.
      ...(selected.threshold.pooledAcc !== null && { routePooledAcc: selected.threshold.pooledAcc }),
    } : {};
    documents.push({
      path: `${projectPath}/codebookVersions/${id}`,
      fields: {
        codebookHash, version: version + 1, codebookJson, specJson, systemPrompt, parentVersionId: parentId ?? null,
        author, ...(prompt.teacherModel && { teacherModel: prompt.teacherModel }), schemaVersion: 1,
        syntheticMetrics: { ...metrics, ...routing, stressTrainN: train.n, stressValN: val.n, stopReason },
      },
    });
  }
  return documents;
}

function stressDocuments(projectPath: string, set: StressSet, split: "train" | "val"): PreflightDocument[] {
  const path = `${projectPath}/syntheticSets/${set.id}-${split}`;
  return [
    { path, fields: { codebookHash: set.codebookHash, generatorVersion: set.generatorVersion,
      teacherModel: set.teacherModels[split], split, count: set[split].length } },
    ...set[split].map(({ id, text, code, kind, confusableWith, origin }) => ({
      path: `${path}/examples/${id}`,
      fields: { text, code, kind, split, ...(confusableWith && { confusableWith }), origin },
    })),
  ];
}

function textLeaves(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(textLeaves);
  if (value && typeof value === "object") return Object.values(value).flatMap(textLeaves);
  return [];
}

function freeText(fields: DocumentFields): string[] {
  const values = textLeaves(fields);
  for (const value of [fields.codebookJson, fields.specJson]) {
    if (typeof value === "string") values.push(...textLeaves(JSON.parse(value)));
  }
  return values;
}

export function firestorePreflight(
  writer: PreflightDocumentWriter & Partial<ProjectDocumentDeletion>, auth: Pick<AuthPort, "ensureSignedIn">,
  assertCloudSafe: CloudPayloadGuard,
  cloudAccess?: CloudAccess,
) {
  function assertAccess() {
    if (cloudAccess?.hasCloudAccess() === false) throw new CloudAccessRequiredError();
  }

  async function saveBatch(documents: PreflightDocument[]) {
    assertAccess();
    // Parent and children commit atomically. The parent also makes replay idempotent.
    if (await writer.exists(documents[0].path)) return;
    const strings = documents.flatMap(({ fields }) => freeText(fields));
    await assertCloudSafe(strings);
    assertAccess();
    await writer.write(documents);
  }

  return {
    async save(job: PreflightSyncJob) {
      if (job.kind !== "project-delete") assertAccess();
      const { uid } = await auth.ensureSignedIn();
      if (job.kind === "project-delete") {
        if (!writer.list || !writer.remove || (job.ownerUid !== undefined && job.ownerUid !== uid)) {
          throw Object.assign(new Error("The cloud project cannot be erased with the current account."), { code: "failed-precondition" });
        }
        await eraseCloudProject({ list: writer.list, remove: writer.remove }, `users/${uid}/projects/${job.projectId}`);
      } else if (job.kind === "stress") {
        const path = `users/${uid}/projects/${job.set.projectId}`;
        await saveBatch(stressDocuments(path, job.set, "train"));
        await saveBatch(stressDocuments(path, job.set, "val"));
      } else {
        const path = `users/${uid}/projects/${job.result.report.projectId}`;
        await saveBatch(reportDocuments(path, job.result));
      }
    },
  };
}

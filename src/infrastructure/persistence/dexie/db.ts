import Dexie, { type EntityTable } from "dexie";
import { defaults, type AppConfig } from "../../../application/ports/config";
import type { CodebookVersion, DatasetRow, Project } from "../../../application/ports/repositories";
import type { SavedPreflight } from "../../../application/ports/preflight";
import type { CloudSyncJob } from "../../../application/ports/cloudSync";
import type { ConsentRecord, GoldSample } from "../../../application/ports/reliability";
import type { Label } from "../../../domain/codebook/types";
import type { CodingLabel, CodingRun } from "../../../application/ports/codingRun";
import type { SyntheticExample } from "../../../domain/codebook/types";
import { routingThreshold, validationWatchlist } from "../../../domain/compile/metrics";
import type { CompileReport, PromptVersion, StressSet } from "../../../domain/compile/report";
import type { LedgerEntry } from "../../../domain/ledger/ledger";

type StoredJob = Omit<CloudSyncJob, "kind" | "status"> & {
  kind: string;
  status: CloudSyncJob["status"] | "failed";
  payloadRef: string;
  projectId?: string;
  ownerUid?: string;
  nextAt: number;
};
type StoredLedgerEntry = LedgerEntry & { ownerLock?: string };
type PreflightSettings = Pick<AppConfig, "route_min_accuracy" | "preflight_min_recall">;

export class LocalDatabase extends Dexie {
  projects!: EntityTable<Project, "id">;
  rows!: EntityTable<DatasetRow, "id">;
  codebooks!: EntityTable<CodebookVersion, "id">;
  promptVersions!: EntityTable<PromptVersion, "id">;
  synthetic!: EntityTable<SyntheticExample, "id">;
  labels!: EntityTable<Label | CodingLabel, "id">;
  runs!: EntityTable<CodingRun, "id">;
  consents!: EntityTable<ConsentRecord, "id">;
  goldSamples!: EntityTable<GoldSample, "projectId">;
  ledger!: EntityTable<StoredLedgerEntry, "id">;
  jobs!: EntityTable<StoredJob, "id">;
  compileReports!: EntityTable<CompileReport, "id">;
  stressSets!: EntityTable<StressSet, "id">;
  preflightRuns!: EntityTable<SavedPreflight, "id">;

  constructor(name = "second-coder", getPreflightSettings: () => PreflightSettings = () => defaults) {
    super(name);
    this.version(1).stores({
      projects: "id, kind",
      rows: "id, projectId, &[projectId+ordinal]",
      codebooks: "id, projectId, hash, &[projectId+version]",
      promptVersions: "id, codebookHash, [codebookHash+version], parentId",
      synthetic: "id, codebookHash, [codebookHash+split], code, kind",
      labels: "id, rowId, coder, [rowId+coder], promptVersionId, supersedes",
      runs: "id, projectId, promptVersionId, status",
      consents: "id, projectId, grantedAt",
      ledger: "++id, ts, dataClass, status",
      jobs: "id, kind, status, nextAt, [status+nextAt]",
      compileReports: "id, projectId, codebookHash, runId",
    });
    this.version(2).stores({
      compileReports: "id, projectId, codebookHash",
      stressSets: "id, [projectId+codebookHash+generatorVersion]",
    });
    this.version(3).upgrade(async transaction => {
      const reports = transaction.table<CompileReport, string>("compileReports");
      const versions = transaction.table<PromptVersion, string>("promptVersions");
      // Prior reports stored the calibration and recall, but had no record of the config used.
      const settings = getPreflightSettings();
      for (const report of await reports.toArray()) {
        const selected = report.iterations?.find(item => item.prompt.version === report.selectedVersion);
        if (!selected) continue;
        const { val, prompt } = selected;
        const threshold = routingThreshold(val.calibration, val.n, settings.route_min_accuracy);
        await reports.update(report.id, { threshold, validationWatchlist: validationWatchlist(val, settings.preflight_min_recall) });
        await versions.update(prompt.id, { threshold });
      }
    });
    this.version(4).stores({
      stressSets: "id, [projectId+codebookHash+generatorVersion], [codebookHash+generatorVersion]",
    }).upgrade(async transaction => {
      await transaction.table<StoredJob, string>("jobs").where("kind").anyOf("preflight-stress", "preflight-report")
        .filter(job => job.status === "failed")
        .modify({ status: "blocked", lastErrorCode: "unknown", nextAt: 0 });
    });
    this.version(5).stores({ preflightRuns: "id, &projectId" }).upgrade(async transaction => {
      // Older wait markers contain only a run ID and cannot be resumed.
      await transaction.table<StoredJob, string>("jobs").where("kind").equals("preflight-cloud")
        .modify({ status: "blocked", lastErrorCode: "failed-precondition" });
    });
    this.version(6).stores({ goldSamples: "projectId" });
    this.version(7).stores({
      ledger: "++id, ts, dataClass, status, projectId",
      promptVersions: "id, codebookHash, [codebookHash+version], parentId, projectId",
      stressSets: "id, [projectId+codebookHash+generatorVersion], [codebookHash+generatorVersion], projectId, codebookHash",
    });
  }
}

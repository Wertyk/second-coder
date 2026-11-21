import type { CodeId, CompiledSpec } from "../../domain/codebook/types";
import type { FewShotId, SyntheticId } from "../../domain/compile/identifiers";
import type { CompileReport, CompileResult, PreflightIteration, PromptVersion, StressSet, TeacherRequestProvenance } from "../../domain/compile/report";
import type { CodingOutput } from "./coding";
import type { AppConfig } from "./config";
import type { CloudSyncDiagnostics, CloudSyncErrorCode } from "./cloudSync";
import type { CodebookText, SyntheticText } from "../../domain/privacy/brands";

export interface CallControl {
  projectId?: string;
  signal?: AbortSignal;
  beforeAttempt?(): Promise<void>;
  onAttempt?(model: string, source?: "on_device" | "in_cloud"): void;
}

export interface TeacherCallControl extends CallControl {
  onConfigured?(chain: readonly string[]): Promise<void> | void;
}

export interface GenerationRequest {
  systemInstruction: CodebookText;
  userPrompt: CodebookText;
  specIds: readonly SyntheticId[];
  repair: boolean;
}

export interface RewriteRequest {
  systemInstruction: CodebookText;
  userPrompt: SyntheticText;
  codes: readonly CodeId[];
  fewShots: readonly { id: FewShotId; code: CodeId }[];
  trainingItems: number;
  budgetOverage?: number;
}

export class TeacherRequestError extends Error {
  constructor(message: string, readonly provenance: TeacherRequestProvenance, options?: ErrorOptions) {
    super(message, options);
    this.name = "TeacherRequestError";
  }
}

export interface TeacherPort {
  circuit?: { openUntil(): number; subscribe(listener: () => void): () => void };
  generate(request: GenerationRequest, options?: TeacherCallControl): Promise<{
    items: { specId: SyntheticId; text: SyntheticText }[];
    model: string;
    provenance?: TeacherRequestProvenance;
  }>;
  rewrite(request: RewriteRequest, options?: TeacherCallControl): Promise<{ spec: CompiledSpec; model: string; provenance?: TeacherRequestProvenance }>;
}

export interface PreflightEvaluation {
  iteration: PreflightIteration;
  trainOutput: CodingOutput[];
  correct: number;
  tokens: number;
}

export interface PreflightStepResults {
  generation: Awaited<ReturnType<TeacherPort["generate"]>>;
  stress: StressSet;
  evaluation: PreflightEvaluation;
  rewrite: Awaited<ReturnType<TeacherPort["rewrite"]>>;
}

export interface SavedPreflight {
  id: string;
  projectId: string;
  codebookId: string;
  config: AppConfig;
  activate: boolean;
  waiting?: { stage: PreflightStage; key: string };
  failedTeacherRequests?: TeacherRequestProvenance[];
  teacherConfigurationChanges?: string[][];
  results: { [K in keyof PreflightStepResults]: Record<string, PreflightStepResults[K]> };
}

export interface PreflightCheckpoints {
  load(projectId: string): Promise<SavedPreflight | undefined>;
  add(run: SavedPreflight): Promise<void>;
  save(run: SavedPreflight): Promise<void>;
  discard(id: string): Promise<void>;
}

export interface SyntheticCache {
  get(projectId: string, codebookHash: string, generatorVersion: string): Promise<StressSet | undefined>;
  save(set: StressSet): Promise<void>;
}

export interface CodebookVersionStore {
  active(projectId: string): Promise<PromptVersion | null>;
  activate(projectId: string, reportId: string): Promise<void>;
}

export interface CompileReportStore {
  latest(projectId: string): Promise<CompileReport | null>;
  save(result: Pick<CompileResult, "report" | "selected">, activate: boolean): Promise<void>;
}

export interface PreflightStores {
  synthetic: SyntheticCache;
  versions: CodebookVersionStore;
  reports: CompileReportStore;
  checkpoints?: PreflightCheckpoints;
}

export type PreflightSyncJob =
  | { id: string; kind: "stress"; set: StressSet }
  | { id: string; kind: "report"; result: CompileResult }
  | { id: string; kind: "project-delete"; projectId: string; ownerUid?: string };

export interface PreflightSyncQueue extends CloudSyncDiagnostics {
  isPending(id: string): Promise<boolean>;
  pending(now?: number): Promise<(PreflightSyncJob & { attempts: number })[]>;
  failed(id: string, failure: {
    attempts: number;
    lastErrorCode: CloudSyncErrorCode;
    lastAttemptAt: number;
    nextAt: number | null;
  }): Promise<void>;
  complete(id: string, attempts: number, lastAttemptAt: number): Promise<void>;
}

export type PreflightStage = "generate" | "code" | "weak" | "rewrite" | "recheck" | "threshold";

export interface PreflightProgress {
  stage: PreflightStage;
  rowsDone: number;
  rowsTotal: number;
  rowsPerSecond?: number;
  iteration: number;
  model?: string;
  source?: "on_device" | "in_cloud";
  wait?: "offline" | "paused";
  standIn?: boolean;
}

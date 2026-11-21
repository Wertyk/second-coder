import type { Label } from "../../domain/codebook/types";
import type { CompileReport, PromptVersion } from "../../domain/compile/report";
import type { AuditRelease } from "../../domain/privacy/auditRelease";
import type { scorePair } from "../../domain/reliability/certificate";
import type { ReferenceSource } from "../../domain/reliability/gold";
import type { CodingLabel } from "./codingRun";
import type { AppConfig } from "./config";
import type { CsvFile } from "./csv";
import type { CodebookVersion, DatasetRow, Project } from "./repositories";

export interface GoldSample {
  projectId: string;
  rowIds: string[];
  seed: number;
  minimum?: number;
  codebookId: string;
  source: ReferenceSource;
  frozen?: {
    at: number;
    promptVersionId: string;
    independent: ReturnType<typeof scorePair>;
    auto: ReturnType<typeof scorePair>;
  };
}

export interface ReliabilityContext {
  project?: Project;
  /** All project rows before the draw, then just the persisted sample members. */
  rows: DatasetRow[];
  book?: CodebookVersion;
  sample?: GoldSample;
  prompt?: PromptVersion;
  report?: CompileReport;
  coding: CodingLabel[];
  labels: Label[];
}

export interface ConsentRecord {
  id: string;
  projectId: string;
  rowIds: string[];
  grantedAt: number;
}

interface ReliabilityWrites {
  putSample(sample: GoldSample): Promise<void>;
  addLabels(labels: Label[]): Promise<void>;
}

export interface ReliabilityStore {
  read(projectId: string): Promise<ReliabilityContext>;
  subscribe(projectId: string, update: (value: ReliabilityContext) => void, onError: () => void): () => void;
  write<T>(projectId: string, execute: (state: ReliabilityContext, writes: ReliabilityWrites) => Promise<T>): Promise<T>;
  saveConsent(record: ConsentRecord): Promise<void>;
}

export interface ReliabilityAuditor {
  code(request: {
    release: AuditRelease;
    systemPrompt: string;
    codebookFields: readonly string[];
    codes: readonly string[];
    settings: Pick<AppConfig, "auditor_model" | "auditor_fallback_model" | "cloud_last_resort_model" | "teacher_timeout_ms" |
      "teacher_circuit_open_ms" | "retry_max_attempts" | "retry_base_delay_ms">;
    beforeAttempt(): Promise<void>;
    /** Live `feature_auditor_enabled`, checked again at the SDK boundary. */
    featureEnabled?(): boolean;
  }): Promise<{ model: string; items: { id: string; code: string; confidence: NonNullable<Label["confidence"]> }[] }>;
}

export interface DemoGoldSource {
  loadGold(): Promise<CsvFile | null>;
}

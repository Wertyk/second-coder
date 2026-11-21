import type { CodingBatch } from "../../domain/coding/plan";
import type { Label } from "../../domain/codebook/types";
import type { PromptVersion } from "../../domain/compile/report";
import type { DemoText, SensitiveText } from "../../domain/privacy/brands";
import type { CodingItem, CodingOptions, CodingOutput, CompiledPromptRef, Source } from "./coding";
import type { AppConfig } from "./config";
import type { DatasetRow, Project } from "./repositories";

export type CapacityReason = "quota" | "context";
export type InvalidReason = CapacityReason | "invalid-output";

export class CodingCapacityError extends Error {
  constructor(readonly reason: CapacityReason, readonly source?: Exclude<Source, "rule">) {
    super(reason);
  }
}

export interface BatchAttempt {
  predictions: CodingOutput[];
  unresolved: ReadonlySet<string>;
  validOutput: boolean;
}

type BatchCoder<T extends string> = (
  prompt: CompiledPromptRef, items: CodingItem<T>[], settings: AppConfig, options: CodingOptions, retry: boolean,
) => Promise<BatchAttempt>;

export interface CodingRunModels {
  schemaTokens(prompt: CompiledPromptRef, size: number, charsPerToken: number): number;
  real: BatchCoder<SensitiveText>;
  localDemo: BatchCoder<DemoText>;
  demo: BatchCoder<DemoText>;
}

export interface CodingLabel extends Label {
  promptVersionId: string;
  routing: "auto" | "review" | "reviewed";
  truncated?: boolean;
  invalidReason?: InvalidReason;
}

export interface CompletedBatch {
  sources: Source[];
  rows: number;
}

export interface CodingRun {
  id: string;
  projectId: string;
  promptVersionId: string;
  status: "running" | "paused" | "completed" | "cancelled" | "failed";
  cursor: number;
  plan: CodingBatch[];
  batches: CompletedBatch[];
  elapsedMs: number;
  updatedAt: number;
}

export interface CodingContext {
  project?: Project;
  active: PromptVersion | null;
  prompt: PromptVersion | null;
  rows: DatasetRow[];
  run?: CodingRun;
  labels: CodingLabel[];
}

export interface CodingRunStore {
  read(projectId: string): Promise<CodingContext>;
  subscribe(projectId: string, update: (value: CodingContext) => void, onError: () => void): () => void;
  add(run: CodingRun): Promise<void>;
  setStatus(id: string, status: CodingRun["status"], updatedAt: number): Promise<void>;
  commitBatch(run: CodingRun, labels: CodingLabel[]): Promise<void>;
  saveReview(original: CodingLabel, resolution: CodingLabel): Promise<void>;
}

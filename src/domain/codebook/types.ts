import type { DemoText, SensitiveText } from "../privacy/brands";

declare const codeIdBrand: unique symbol;
export type CodeId = string & { readonly [codeIdBrand]: true };

export function isCodeId(value: string): value is CodeId {
  return /^[A-Z][A-Z0-9_]{1,23}$/.test(value);
}

export function parseCodeId(value: string): CodeId {
  if (!isCodeId(value)) throw new Error("Invalid code identifier.");
  return value;
}
export const OTHER = "OTHER";
export const INVALID_CODE = "__INVALID__";
export const CONFIDENCES = ["high", "medium", "low"] as const;
export type Confidence = (typeof CONFIDENCES)[number];

export interface Code {
  id: string;
  label: string;
  definition: string;
  include: string[];
  exclude: { text: string; seeCode?: string }[];
  examples: { id: string; text: string }[];
}

export interface Codebook {
  id: string;
  name: string;
  question: string;
  language: "en" | "es" | "de" | "fr" | "ja";
  codes: Code[];
  other: { definition: string };
  primaryRule: string;
  settings?: { excludeExamplesFromTeacher: boolean };
  hash: string;
  version: number;
}

export interface Row {
  id: string;
  datasetId: string;
  text: SensitiveText | DemoText;
  truncated?: boolean;
}

export const REVIEWED_AI_CODER = "ai_reviewed_by_author";
// Read compatibility for older stored and exported labels.
export const LEGACY_REVIEWED_AI_CODER = "claude_reviewed_by_author";

export function isReviewedAiCoder(coder: string): boolean {
  return coder === REVIEWED_AI_CODER || coder === LEGACY_REVIEWED_AI_CODER;
}

export interface Label {
  id: string;
  rowId: string;
  codebookHash: string;
  coder: "nano" | "rule" | "auditor" | "human" | typeof REVIEWED_AI_CODER;
  code: string;
  confidence?: Confidence;
  evidence?: string;
  promptVersionId?: string;
  inferenceSource?: "on_device" | "in_cloud";
  round?: "independent" | "adjudicated" | "review";
  resolution?: "kept" | "nano_right" | "other_code" | "codebook_issue";
  supersedes?: string;
  model?: string;
  auditId?: string;
  latencyMs?: number;
  createdAt: number;
}

export type SyntheticKind = "typical" | "hard_positive" | "boundary" | "vague" | "off_topic" | "no_factor" | "multi_factor";
export type SyntheticSplit = "train" | "val";
export const SYNTHETIC_EXCLUSIONS = ["length", "duplicate", "leak", "suspect_label"] as const;
export type SyntheticExclusion = (typeof SYNTHETIC_EXCLUSIONS)[number];

export interface SyntheticExample {
  id: string;
  codebookHash: string;
  text: string;
  code: string;
  kind: SyntheticKind;
  confusableWith?: string;
  split: SyntheticSplit;
  origin: "gen" | `targeted@v${number}`;
  rationale: string;
  excluded?: SyntheticExclusion;
}

export interface CompiledSpec {
  changeNotes: string;
  codes: { id: string; definition: string; includeCues: string[]; excludeCues: string[] }[];
  rules: string[];
  fewShotIds: string[];
}

export interface CompiledPrompt {
  id: string;
  version: number;
  parentId?: string;
  author: "builder" | "teacher";
  spec: CompiledSpec;
  systemPrompt: string;
  systemTokensEst: number;
  trimmed: string[];
  teacherModel?: string;
}

export function codeIds(codebook: Pick<Codebook, "codes">): string[] {
  return [...codebook.codes.map(code => code.id), OTHER];
}

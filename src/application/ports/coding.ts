import type { CodeId, Confidence } from "../../domain/codebook/types";
import type { CodebookText, ConsentedText, DemoText, SensitiveText, SyntheticText } from "../../domain/privacy/brands";
import type { CallControl } from "./preflight";

export type Source = "on_device" | "in_cloud" | "rule";
export interface CompiledPromptRef {
  id: string;
  systemPrompt: CodebookText | SyntheticText;
  codes: readonly CodeId[];
}

export interface CodingItem<T extends string> {
  idx: number;
  rowId: string;
  text: T;
}

export interface CodingOutput {
  rowId: string;
  code: string;
  confidence?: Confidence;
  evidence?: string;
  source: Source;
  model?: string;
  latencyMs: number;
}

export interface CodingOptions extends CallControl {
  onCall?(result: {
    model: string;
    source: Exclude<Source, "rule">;
    items: number;
    finishedRows: number;
    latencyMs: number;
  }): void;
}

export interface CoderPort<T extends string> {
  code: (prompt: CompiledPromptRef, items: CodingItem<T>[], options?: CodingOptions) => Promise<CodingOutput[]>;
}

export type LocalCoderPort = CoderPort<SensitiveText | DemoText | SyntheticText>;
export type DemoCoderPort = CoderPort<DemoText | SyntheticText>;
export type AuditorPort = CoderPort<ConsentedText | DemoText>;

import type { Codebook } from "../../domain/codebook/types";

export interface CodebookFormatIssue {
  field: string;
  message: string;
}

export interface CodebookJsonDecoder {
  decode(value: unknown): { ok: true; value: Codebook } | { ok: false; issues: CodebookFormatIssue[] };
}

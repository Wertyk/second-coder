import { CONFIDENCES, INVALID_CODE, type Confidence } from "../../codebook/types";
import { isObject, reviewBatchResponse, type BatchViolation } from "../batchResponse";

export type OutputSpec =
  | { mode: "batch"; codes: readonly string[]; n: number; evidence: boolean }
  | { mode: "enum"; codes: readonly string[]; n: 1; evidence: false };

export interface PromptRow {
  id: string;
  text: string;
}

export interface ParsedAnswer {
  rowId: string;
  code: string;
  confidence?: Confidence;
  evidence?: string;
}

export function answerKey(index: number): string {
  return `a${index + 1}`;
}

export function buildUserPrompt(rows: readonly PromptRow[]): string {
  return ["Answers:", ...rows.map((row, i) => `${answerKey(i)}: ${row.text.replace(/[\r\n\u2028\u2029]+/g, " ").trim()}`)].join("\n");
}

function isConfidence(value: unknown): value is Confidence {
  return CONFIDENCES.some(confidence => confidence === value);
}

export function parseBatchOutput(text: string, rows: readonly PromptRow[], spec: OutputSpec) {
  if (rows.length !== spec.n) throw new RangeError("Row count does not match the output spec.");
  const isCode = (candidate: unknown): candidate is string =>
    typeof candidate === "string" && spec.codes.includes(candidate);

  if (spec.mode === "enum") {
    let code: unknown;
    let validJson = true;
    try {
      code = JSON.parse(text);
    } catch {
      validJson = false;
      code = text.trim();
    }
    const acceptedCode = isCode(code) ? code : undefined;
    const validOutput = acceptedCode !== undefined;
    const rowId = rows[0].id;
    const violations: BatchViolation[] = validOutput ? [] : ["invalid-field"];
    return {
      validJson, structurallyValid: validOutput, validOutput, violations,
      items: [{ rowId, code: acceptedCode ?? INVALID_CODE }], retry: validOutput ? [] : [rowId],
    };
  }

  const rowIds = new Map(rows.map((row, i) => [answerKey(i), row.id]));
  const { accepted, unresolved, structurallyValid, violations } = reviewBatchResponse<ParsedAnswer>(
    [...rowIds.keys()], text, (answer, key) => {
      if (!isObject(answer)) return { violation: "invalid-item" };
      if (!Object.hasOwn(answer, "code") || !Object.hasOwn(answer, "confidence") ||
          (spec.evidence && !Object.hasOwn(answer, "evidence"))) return { violation: "missing-required-field" };
      if (!isCode(answer.code) || !isConfidence(answer.confidence) ||
          (spec.evidence && typeof answer.evidence !== "string")) return { violation: "invalid-field" };
      return {
        value: {
          rowId: rowIds.get(key)!, code: answer.code, confidence: answer.confidence,
          ...(typeof answer.evidence === "string" && { evidence: answer.evidence }),
        },
        ...(Object.keys(answer).length !== (spec.evidence ? 3 : 2) && { violation: "unexpected-field" }),
      };
    }, "keyed",
  );
  const items = [...rowIds].map(([key, rowId]) => accepted.get(key) ?? { rowId, code: INVALID_CODE });
  const retry = unresolved.map(key => rowIds.get(key)!);
  return {
    validJson: !violations.includes("invalid-json"), structurallyValid,
    validOutput: structurallyValid && retry.length === 0, violations, items, retry,
  };
}

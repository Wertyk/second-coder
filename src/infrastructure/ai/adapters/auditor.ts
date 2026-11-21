import { InferenceSource, Schema } from "firebase/ai";
import type { ReliabilityAuditor } from "../../../application/ports/reliability";
import { CONFIDENCES, type Confidence } from "../../../domain/codebook/types";
import { isObject, reviewBatchResponse } from "../../../domain/compile/batchResponse";
import { auditPrompt } from "../../../domain/privacy/auditRelease";
import { createCloudCircuit } from "../cloudCircuit";
import { runResilientCloud } from "../cloudResilience";
import { createCloudModel } from "../instances";
import { runConsentedAudit, type InferenceAudit } from "../invoke";
import { auditRowIdEnum, codeIdEnum, confidenceEnum } from "../schemaPrivacy";

type Answer = Awaited<ReturnType<ReliabilityAuditor["code"]>>["items"][number];

function isConfidence(value: unknown): value is Confidence {
  return CONFIDENCES.some(level => level === value);
}

export function cloudAuditor(audit: InferenceAudit, circuit = createCloudCircuit(audit.clock)): ReliabilityAuditor {
  return {
    async code({ release, codes, systemPrompt, codebookFields, settings, beforeAttempt, featureEnabled }) {
      const ids = release.rows.map(row => row.id);
      const schema = Schema.object({ properties: {
        items: Schema.array({ minItems: ids.length, maxItems: ids.length, items: Schema.object({ properties: {
          id: auditRowIdEnum(ids),
          code: codeIdEnum(codes),
          confidence: confidenceEnum(),
        } }) }),
      } });
      function review(text: string) {
        return reviewBatchResponse<Answer>(ids, text, (item, id) => {
          if (!isObject(item)) return { violation: "invalid-item" };
          if (typeof item.code !== "string" || !codes.includes(item.code) || !isConfidence(item.confidence)) {
            return { violation: "invalid-field" };
          }
          if (Object.keys(item).length !== 3) return { violation: "unexpected-field" };
          return { value: { id, code: item.code, confidence: item.confidence } };
        }, "items", "id");
      }
      const prompt = auditPrompt(release);
      const result = await runResilientCloud({
        models: [settings.auditor_model, settings.auditor_fallback_model, settings.cloud_last_resort_model],
        timeoutMs: settings.teacher_timeout_ms, openMs: settings.teacher_circuit_open_ms,
        maxAttempts: settings.retry_max_attempts, baseDelayMs: settings.retry_base_delay_ms,
      }, (model, options) => runConsentedAudit(
        createCloudModel(model, systemPrompt, { kind: "structured", schema }), prompt, release, codebookFields, audit, options,
      ), { validate: text => review(text).structurallyValid ? "ok" : "invalid", beforeAttempt, featureEnabled }, circuit);
      if (!result.validOutput || result.inferenceSource !== InferenceSource.IN_CLOUD) {
        throw new Error("The cloud audit returned an invalid response.");
      }
      return { model: result.model, items: [...review(result.text).accepted.values()] };
    },
  };
}

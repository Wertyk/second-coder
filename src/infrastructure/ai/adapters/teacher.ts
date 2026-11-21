import { teacherModelChain, type ConfigPort } from "../../../application/ports/config";
import { TeacherRequestError, type TeacherPort } from "../../../application/ports/preflight";
import { isObject, reviewBatchResponse } from "../../../domain/compile/batchResponse";
import { parseSyntheticId, type SyntheticId } from "../../../domain/compile/identifiers";
import { parseRewrite } from "../../../domain/compile/prompting/rewrite";
import { markSynthetic } from "../../../domain/privacy/brands";
import type { InferenceAudit } from "../invoke";
import { createCloudCircuit } from "../cloudCircuit";
import { runTeacher, teacherProvenance } from "../teacher";
import { demoResponsesSchema, rewriteSchema } from "../teacherSchemas";

function reviewGeneration(text: string, ids: readonly SyntheticId[]) {
  return reviewBatchResponse(ids, text, (item, specId) => {
    if (!isObject(item)) return { violation: "invalid-item" };
    if (!Object.hasOwn(item, "text")) return { violation: "missing-required-field" };
    if (typeof item.text !== "string" || !item.text.trim()) return { violation: "invalid-field" };
    return {
      value: { specId: parseSyntheticId(specId), text: markSynthetic(item.text.trim()) },
      ...(Object.keys(item).length !== 2 && { violation: "unexpected-field" }),
    };
  });
}

export function preflightTeacher(config: ConfigPort, audit: InferenceAudit, circuit = createCloudCircuit(audit.clock)): TeacherPort {
  return {
    circuit: { openUntil: () => circuit.openUntil(config.get().teacher_model), subscribe: circuit.subscribe },
    async generate(request, options) {
      const settings = config.get();
      await options?.onConfigured?.(teacherModelChain(settings));
      const result = await runTeacher({
        ...request, response: { kind: "structured", schema: demoResponsesSchema(request.specIds) },
        temperature: 1, thinkingLevel: settings.teacher_thinking_level,
        validate: text => reviewGeneration(text, request.specIds).structurallyValid ? "ok" : "invalid",
      }, settings, {
        feature: request.repair ? "preflight/generate/retry" : "preflight/generate",
        instance: "teacher", dataClass: "CODEBOOK", items: request.specIds.length, projectId: options?.projectId,
      }, audit, (_, model) => options?.onAttempt?.(model, "in_cloud"), options, circuit);
      const reviewed = reviewGeneration(result.text, request.specIds);
      return { items: [...reviewed.accepted.values()], model: result.model, provenance: result.provenance };
    },
    async rewrite(request, options) {
      const settings = config.get();
      await options?.onConfigured?.(teacherModelChain(settings));
      const dispatchedModels = new Set<string>();
      const pool = new Map(request.fewShots.map(({ id, code }) => [id, code]));
      const parse = (text: string) => parseRewrite(text, pool, request.codes, new Set());
      const result = await runTeacher({
        ...request, response: { kind: "structured", schema: rewriteSchema(request.codes, [...pool.keys()]) },
        temperature: 0.3, thinkingLevel: settings.teacher_thinking_level,
        // Targeted rewrites cannot flag suspect labels.
        validate: text => { parse(text); return "ok"; },
      }, settings, {
        feature: request.budgetOverage === undefined ? "preflight/rewrite" : "preflight/rewrite/retry",
        instance: "teacher", dataClass: "SYNTHETIC", items: request.trainingItems, projectId: options?.projectId,
      }, audit, (_, model) => options?.onAttempt?.(model, "in_cloud"), { ...options, dispatchedModels }, circuit).catch(cause => {
        if (!dispatchedModels.size) throw cause;
        throw new TeacherRequestError("The teacher rewrite failed.", teacherProvenance(dispatchedModels, settings.teacher_model), { cause });
      });
      if (!result.validOutput) throw new TeacherRequestError("The teacher returned an invalid rewrite.", result.provenance);
      return { spec: parse(result.text), model: result.model, provenance: result.provenance };
    },
  };
}

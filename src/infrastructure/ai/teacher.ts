import { ThinkingLevel } from "firebase/ai";
import { teacherModelChain } from "../../application/ports/config";
import { runResilientCloud } from "./cloudResilience";
import { createCloudModel } from "./instances";
import { runInference, type CloudInferenceCall, type InferenceAudit, type InferenceOptions, type InferenceResult, type OutputValidator } from "./invoke";
import { createCloudCircuit } from "./cloudCircuit";
import type { StructuredResponse } from "./responseFormat";
import type { TeacherRequestProvenance } from "../../domain/compile/report";

export interface TeacherConfig {
  teacher_model: string;
  teacher_fallback_model: string;
  cloud_last_resort_model?: string;
  teacher_timeout_ms: number;
  teacher_circuit_open_ms: number;
  retry_max_attempts: number;
  retry_base_delay_ms: number;
}

interface TeacherRequest {
  systemInstruction: string;
  userPrompt: string;
  response: StructuredResponse;
  temperature: number;
  thinkingLevel: "low" | "medium" | "high";
  validate?: OutputValidator;
}

export interface TeacherMetrics {
  model: string;
  attempts: number;
  latencyMs: number;
  totalLatencyMs: number;
}

export type TeacherResult = InferenceResult & TeacherMetrics & { provenance: TeacherRequestProvenance };
export type TeacherCall = Omit<TeacherResult, "text">;

export function teacherProvenance(dispatchedModels: ReadonlySet<string>, primary: string): TeacherRequestProvenance {
  const models = [...dispatchedModels];
  return { models, usedFallback: models.some(model => model !== primary) };
}

export function teacherResilience(config: TeacherConfig) {
  return {
    models: teacherModelChain(config),
    timeoutMs: config.teacher_timeout_ms,
    openMs: config.teacher_circuit_open_ms, maxAttempts: config.retry_max_attempts, baseDelayMs: config.retry_base_delay_ms,
  };
}

export async function runTeacher(
  request: TeacherRequest, config: TeacherConfig, call: CloudInferenceCall, audit: InferenceAudit,
  onAttempt?: (attempts: number, model: string) => void,
  control?: Pick<InferenceOptions, "signal" | "beforeAttempt" | "dispatchedModels">,
  circuit = createCloudCircuit(audit.clock),
): Promise<TeacherResult> {
  const { systemInstruction, userPrompt, response, temperature, thinkingLevel, validate } = request;
  const levels = { low: ThinkingLevel.LOW, medium: ThinkingLevel.MEDIUM, high: ThinkingLevel.HIGH };
  const settings = teacherResilience(config);
  const { dispatchedModels = new Set<string>(), ...requestControl } = control ?? {};
  const result = await runResilientCloud(settings, (model, options) =>
    runInference(createCloudModel(model, systemInstruction, response, temperature, levels[thinkingLevel]),
      userPrompt, call, audit, { ...options, dispatchedModels }), { ...requestControl, validate, onAttempt }, circuit);
  return { ...result, provenance: teacherProvenance(dispatchedModels, settings.models[0]) };
}

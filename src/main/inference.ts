import type { ConfigPort } from "../application/ports/config";
import { cloudAuditor } from "../infrastructure/ai/adapters/auditor";
import { codingRunModels, preflightCoders } from "../infrastructure/ai/adapters/coders";
import { preflightTeacher } from "../infrastructure/ai/adapters/teacher";
import { methodsWriter } from "../infrastructure/ai/adapters/writer";
import type { createCloudCircuit } from "../infrastructure/ai/cloudCircuit";
import type { InferenceAudit } from "../infrastructure/ai/invoke";

export function createInferenceAdapters(config: ConfigPort, audit: InferenceAudit, circuit: ReturnType<typeof createCloudCircuit>) {
  return {
    ...preflightCoders(config, audit, circuit),
    coding: codingRunModels(audit, circuit, config),
    teacher: preflightTeacher(config, audit, circuit),
    auditor: cloudAuditor(audit, circuit),
    writer: methodsWriter(audit, circuit),
  };
}

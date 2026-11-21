import type { CloudInferenceCall } from "../../infrastructure/ai/invoke";

export { inferenceAudit as spikeAudit } from "../../main/container";

export function spikeCall(feature: string, instance: CloudInferenceCall["instance"], items = 0, dataClass: CloudInferenceCall["dataClass"] = "SYNTHETIC"): CloudInferenceCall {
  return { feature: `spike/${feature}`, instance, items, dataClass };
}

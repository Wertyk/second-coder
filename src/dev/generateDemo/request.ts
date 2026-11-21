import { reviewDemoResponses } from "../../domain/demo/quality";
import type { ConfigPort } from "../../application/ports/config";
import { runTeacher } from "../../infrastructure/ai/teacher";
import { demoResponsesSchema } from "../../infrastructure/ai/teacherSchemas";
import type { InferenceAudit } from "../../infrastructure/ai/invoke";
import { demoCodebook } from "../demo/codebook";
import { demoPrompt, generatorSystemPrompt } from "./prompt";
import type { DemoRequest } from "./runner";

const modelId = /^gemini-[a-z0-9.-]+$/;

// DEV-only escape hatch for a slow or overloaded model: /dev/generate-demo?model=…&fallback=…
// The models actually used are recorded per chunk in generation.json.
function modelOverride(name: "model" | "fallback"): string | undefined {
  const value = new URLSearchParams(globalThis.location?.search ?? "").get(name) ?? undefined;
  return value !== undefined && modelId.test(value) ? value : undefined;
}

export function createDemoRequest(config: ConfigPort, audit: InferenceAudit): DemoRequest {
  return async (specs, phase, previous) => {
    const settings = config.get();
    const generator = modelOverride("model") ?? settings.demo_generator_model;
    const fallback = modelOverride("fallback") ?? settings.demo_generator_fallback_model;
    if ([generator, fallback].includes(settings.teacher_model)) {
      throw new Error("The demo generator and its fallback must differ from the teacher model.");
    }
    const models = new Set<string>();
    const result = await runTeacher({
      systemInstruction: generatorSystemPrompt,
      userPrompt: demoPrompt(demoCodebook, specs, phase),
      response: { kind: "structured", schema: demoResponsesSchema(specs.map(spec => spec.specId)) },
      temperature: 1,
      thinkingLevel: "low",
      validate: text => {
        const reviewed = reviewDemoResponses(specs, text, previous);
        return reviewed.structurallyValid && !reviewed.unresolved.length ? "ok" : "invalid";
      },
    }, {
      ...settings,
      teacher_model: generator,
      teacher_fallback_model: fallback,
      cloud_last_resort_model: undefined,
    }, { feature: phase === "repair" ? "demo-generator/initial/retry" : "demo-generator/initial", instance: "teacher", dataClass: "SYNTHETIC", items: specs.length },
    audit, (_, model) => { models.add(model); });

    const { model, attempts, totalLatencyMs, text } = result;
    return { reviewed: reviewDemoResponses(specs, text, previous),
      metrics: { model, models: [...models], attempts, latencyMs: totalLatencyMs } };
  };
}

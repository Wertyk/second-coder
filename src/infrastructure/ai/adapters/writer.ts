import { InferenceSource, Schema } from "firebase/ai";
import type { MethodsWriter } from "../../../application/ports/writer";
import { createCloudCircuit } from "../cloudCircuit";
import { runResilientCloud } from "../cloudResilience";
import { createDemoCoder } from "../instances";
import { runStream, type InferenceAudit } from "../invoke";

export function methodsWriter(audit: InferenceAudit, circuit = createCloudCircuit(audit.clock)): MethodsWriter {
  return {
    async polish({ projectId, template, style, retry, settings, preserves, signal, featureEnabled }) {
      const system = [
        `Rewrite the Methods paragraph in ${style === "APA" ? "APA style" : "plain English"}.`,
        "Plain text only. No LaTeX, Markdown or HTML. Keep the Greek letter κ and the symbols %, ±, – exactly.",
        "Keep every number and number word exactly. Keep each distinct code ID, model name, citation name, hash, and app version at least once. Rewrite only the supplied text. Add no claims or disclosures. Output the paragraph only.",
      ].join(" ");
      const prompt = retry
        ? `The previous draft failed the content checks. Start from the original paragraph. Keep every number and symbol, and mention every distinct protected term at least once.\n\n${template}`
        : template;
      const schema = Schema.object({ properties: { paragraph: Schema.string() } });
      function paragraph(text: string): string {
        return (JSON.parse(text) as { paragraph: string }).paragraph.trim();
      }
      const result = await runResilientCloud({
        models: [settings.writer_cloud_model, settings.teacher_fallback_model, settings.cloud_last_resort_model],
        timeoutMs: settings.teacher_timeout_ms,
        openMs: settings.teacher_circuit_open_ms, maxAttempts: settings.retry_max_attempts, baseDelayMs: settings.retry_base_delay_ms,
      }, (model, options) => runStream(createDemoCoder(system, { kind: "structured", schema }, model), prompt, {
        projectId, feature: retry ? "methods/polish/retry" : "methods/polish", instance: "writer", dataClass: "AGGREGATE", items: 1,
      }, audit, options), { signal, featureEnabled, validate: value => preserves(paragraph(value)) ? "ok" : "invalid" }, circuit);
      const sources = [result.inferenceSource, ...result.chunkSources];
      const source = sources.includes(InferenceSource.IN_CLOUD) ? "in_cloud"
        : sources.includes(InferenceSource.ON_DEVICE) ? "on_device" : null;
      return { text: result.validOutput ? paragraph(result.text) : "", source, valid: result.validOutput };
    },
  };
}

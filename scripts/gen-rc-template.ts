import { writeFileSync } from "node:fs";
import { defaults } from "../src/application/config/defaults.ts";

const descriptions: Record<keyof typeof defaults, string> = {
  teacher_model: "Primary cloud teacher for prompt compilation.",
  teacher_fallback_model: "Cloud teacher used when the primary fails.",
  teacher_thinking_level: "Thinking level for the cloud teacher.",
  teacher_timeout_ms: "Deadline for a teacher request in milliseconds.",
  teacher_circuit_open_ms: "Minimum cooldown before probing a cloud model again, in milliseconds.",
  retry_max_attempts: "Maximum attempts per model for retryable cloud calls, capped at four.",
  retry_base_delay_ms: "Initial backoff in milliseconds for cloud retries.",
  auditor_model: "Cloud model for consented reliability audits.",
  auditor_fallback_model: "Fallback cloud model for consented reliability audits.",
  cloud_last_resort_model: "Shared last model after the primary and fallback cloud targets.",
  demo_cloud_model: "Primary cloud model for coding demo rows when Nano is unavailable.",
  writer_cloud_model: "Primary cloud model for writing from aggregates when Nano is unavailable.",
  demo_generator_model: "Primary model for generating the fictional demo dataset.",
  demo_generator_fallback_model: "Fallback model for demo dataset generation.",
  compile_max_iterations: "Maximum iterations for the prompt compile loop.",
  compile_patience: "Unimproved iterations before stopping the compile loop.",
  compile_min_delta_items: "Additional correct items needed to accept a rewrite.",
  compile_target_val_acc: "Target accuracy on synthetic validation examples.",
  synth_per_class_per_split: "Synthetic examples to generate per code and split.",
  coder_batch_size: "Rows per on-device coding request.",
  nano_concurrency: "Maximum parallel on-device coding requests.",
  device_system_token_budget: "Token budget for the on-device system prompt.",
  nano_token_limit: "Token limit for an on-device request.",
  max_batch_input_tokens: "Token budget for row text in a coding batch.",
  token_safety: "Fraction of the token limit usable by the batcher.",
  chars_per_token: "Characters per token used for budget estimates.",
  gold_min_n: "Minimum gold label count for reliability reporting.",
  kappa_min_acceptable: "Minimum acceptable Cohen’s kappa.",
  audit_max_sample: "Maximum rows in a consented audit sample.",
  cloud_max_rpm: "Maximum cloud requests per minute.",
  feature_auditor_enabled: "Enable the consented audit feature.",
  feature_cloud_requires_sign_in: "Require a non-anonymous judge account for cloud features. Unconfirmed settings keep the requirement on.",
  feature_writer_enabled: "Enable the methods writing feature.",
  preflight_min_recall: "Minimum per-code recall in the pre-flight stress test.",
  route_min_accuracy: "Minimum pooled accuracy for auto-accepting a confidence band.",
};

export function generateRemoteConfigTemplate() {
  const parameters = Object.fromEntries((Object.keys(defaults) as (keyof typeof defaults)[]).map(key => {
    const value = defaults[key];
    return [key, {
      defaultValue: { value: String(value) },
      valueType: typeof value === "number" ? "NUMBER" : typeof value === "boolean" ? "BOOLEAN" : "STRING",
      description: descriptions[key],
    }];
  }));
  return { parameters };
}

if (import.meta.main) {
  const path = new URL("../firebase/remoteconfig.template.json", import.meta.url);
  writeFileSync(path, `${JSON.stringify(generateRemoteConfigTemplate(), null, 2)}\n`);
}

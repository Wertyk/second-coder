import { describe, expect, expectTypeOf, it } from "vitest";
import { defaults } from "../../src/application/config/defaults";
import { parseConfig, type AppConfig } from "../../src/application/config/schema";

const types = {
  teacher_model: "string",
  teacher_fallback_model: "string",
  teacher_thinking_level: "string",
  teacher_timeout_ms: "number",
  teacher_circuit_open_ms: "number",
  auditor_model: "string",
  auditor_fallback_model: "string",
  cloud_last_resort_model: "string",
  demo_cloud_model: "string",
  writer_cloud_model: "string",
  demo_generator_model: "string",
  demo_generator_fallback_model: "string",
  compile_max_iterations: "number",
  compile_patience: "number",
  compile_min_delta_items: "number",
  compile_target_val_acc: "number",
  synth_per_class_per_split: "number",
  coder_batch_size: "number",
  nano_concurrency: "number",
  device_system_token_budget: "number",
  nano_token_limit: "number",
  max_batch_input_tokens: "number",
  token_safety: "number",
  chars_per_token: "number",
  gold_min_n: "number",
  kappa_min_acceptable: "number",
  audit_max_sample: "number",
  cloud_max_rpm: "number",
  retry_max_attempts: "number",
  retry_base_delay_ms: "number",
  feature_auditor_enabled: "boolean",
  feature_cloud_requires_sign_in: "boolean",
  feature_writer_enabled: "boolean",
  preflight_min_recall: "number",
  route_min_accuracy: "number",
} as const;

type ValueFor<T> = T extends "number" ? number : T extends "boolean" ? boolean : string;
type ExpectedConfig = { readonly [K in keyof typeof types]: ValueFor<(typeof types)[K]> };

describe("app config", () => {
  it("has a typed value and valid default for every key", () => {
    expectTypeOf<AppConfig>().toExtend<ExpectedConfig>();
    expectTypeOf<keyof AppConfig>().toEqualTypeOf<keyof ExpectedConfig>();
    expectTypeOf<AppConfig["teacher_thinking_level"]>().toEqualTypeOf<"low" | "medium" | "high">();
    const { config, warnings } = parseConfig(defaults);

    expect(warnings).toEqual([]);
    expect(config).toEqual(defaults);
    expect(Object.fromEntries(Object.entries(config).map(([key, value]) => [key, typeof value]))).toEqual(types);
    expect(config).toMatchObject({
      teacher_model: "gemini-3.5-flash-lite",
      teacher_fallback_model: "gemini-4-hydrogen",
      auditor_model: "gemini-3.5-flash-lite",
      auditor_fallback_model: "gemini-4-hydrogen",
      cloud_last_resort_model: "gemini-3.8-flash",
      teacher_timeout_ms: 120_000,
      teacher_circuit_open_ms: 600_000,
      compile_min_delta_items: 3,
      coder_batch_size: 5,
      nano_concurrency: 1,
      demo_generator_model: "gemini-3.8-flash",
      demo_generator_fallback_model: "gemini-4-hydrogen",
      preflight_min_recall: 0.8,
      route_min_accuracy: 0.9,
    });
    expect(config.demo_generator_model).not.toBe(config.teacher_model);
  });

  it.each([
    ["teacher_circuit_open_ms", 60_000, 3_600_000],
    ["compile_max_iterations", 1, 6],
    ["compile_patience", 1, 4],
    ["compile_min_delta_items", 0, 10],
    ["compile_target_val_acc", 0.5, 1],
    ["synth_per_class_per_split", 2, 12],
    ["coder_batch_size", 1, 8],
    ["nano_concurrency", 1, 1],
    ["device_system_token_budget", 600, 5000],
    ["token_safety", 0.5, 0.95],
    ["preflight_min_recall", 0.5, 1],
    ["route_min_accuracy", 0.5, 1],
  ] as const)("clamps %s at both bounds", (key, min, max) => {
    const low = parseConfig({ [key]: min - 1 });
    const high = parseConfig({ [key]: String(max + 1) });
    expect(low.config[key]).toBe(min);
    expect(high.config[key]).toBe(max);
  });

  it("parses Firebase strings without treating malformed values as zero or false", () => {
    const { config, warnings } = parseConfig({
      teacher_model: "gemini-2.5-flash",
      auditor_model: "not-a-gemini-model",
      teacher_thinking_level: "extreme",
      nano_concurrency: false,
      compile_max_iterations: "3.25",
      coder_batch_size: "",
      device_system_token_budget: Infinity,
      token_safety: "0x1",
      feature_auditor_enabled: "maybe",
      feature_writer_enabled: "false",
      route_min_accuracy: "0.95",
      retry_max_attempts: "3",
    });

    expect(config).toEqual({
      ...defaults,
      feature_writer_enabled: false,
      route_min_accuracy: 0.95,
      retry_max_attempts: 3,
    });
    expect(warnings.map(warning => warning.split(" ")[0])).toEqual(expect.arrayContaining([
      "teacher_model", "auditor_model", "teacher_thinking_level", "nano_concurrency",
      "compile_max_iterations", "coder_batch_size", "device_system_token_budget",
      "token_safety", "feature_auditor_enabled",
    ]));
    expect(warnings).toHaveLength(9);
    expect(parseConfig({})).toEqual({ config: defaults, warnings: [] });
  });

  it("allows promoting the last resort to primary, leaving model deduplication to routing", () => {
    const { config, warnings } = parseConfig({
      teacher_model: defaults.cloud_last_resort_model,
    });
    expect(config.teacher_model).toBe(defaults.cloud_last_resort_model);
    expect(warnings).toEqual([]);
  });
});

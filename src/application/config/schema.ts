import { defaults } from "./defaults";

type ConfigKey = keyof typeof defaults;
type Primitive<T> = T extends string ? string : T extends number ? number : boolean;
type ConfigValues = {
  -readonly [K in ConfigKey]: K extends "teacher_thinking_level"
    ? "low" | "medium" | "high"
    : Primitive<(typeof defaults)[K]>;
};

export type AppConfig = Readonly<ConfigValues>;
export type ConfigInput = Partial<Record<ConfigKey, unknown>>;

function model(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !/^gemini-[\w.-]+$/.test(raw) || /^gemini-2\.5(?:-|$)/.test(raw)) return;
  return raw;
}

function thinkingLevel(raw: unknown): AppConfig["teacher_thinking_level"] | undefined {
  if (raw === "low" || raw === "medium" || raw === "high") return raw;
}

function boolean(raw: unknown): boolean | undefined {
  if (raw === true || raw === "true") return true;
  if (raw === false || raw === "false") return false;
}

function number(raw: unknown): number | undefined {
  const value = typeof raw === "string" && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw.trim())
    ? Number(raw)
    : raw;
  if (typeof value === "number" && Number.isFinite(value)) return value;
}

function integer(raw: unknown): number | undefined {
  const value = number(raw);
  if (value !== undefined && Number.isSafeInteger(value)) return value;
}

function positiveInteger(raw: unknown): number | undefined {
  const value = integer(raw);
  if (value !== undefined && value > 0) return value;
}

function nonnegativeInteger(raw: unknown): number | undefined {
  const value = integer(raw);
  if (value !== undefined && value >= 0) return value;
}

function positiveNumber(raw: unknown): number | undefined {
  const value = number(raw);
  if (value !== undefined && value > 0) return value;
}

function kappa(raw: unknown): number | undefined {
  const value = number(raw);
  if (value !== undefined && value >= -1 && value <= 1) return value;
}

function clamp(parse: (raw: unknown) => number | undefined, min: number, max: number) {
  return (raw: unknown): number | undefined => {
    const value = parse(raw);
    if (value !== undefined) return Math.min(max, Math.max(min, value));
  };
}

const parsers: { [K in ConfigKey]: (raw: unknown) => AppConfig[K] | undefined } = {
  teacher_model: model,
  teacher_fallback_model: model,
  teacher_thinking_level: thinkingLevel,
  teacher_timeout_ms: positiveInteger,
  teacher_circuit_open_ms: clamp(integer, 60_000, 3_600_000),
  retry_max_attempts: positiveInteger,
  retry_base_delay_ms: nonnegativeInteger,
  auditor_model: model,
  auditor_fallback_model: model,
  cloud_last_resort_model: model,
  demo_cloud_model: model,
  writer_cloud_model: model,
  demo_generator_model: model,
  demo_generator_fallback_model: model,
  compile_max_iterations: clamp(integer, 1, 6),
  compile_patience: clamp(integer, 1, 4),
  compile_min_delta_items: clamp(integer, 0, 10),
  compile_target_val_acc: clamp(number, 0.5, 1),
  synth_per_class_per_split: clamp(integer, 2, 12),
  coder_batch_size: clamp(integer, 1, 8),
  nano_concurrency: clamp(integer, 1, 1),
  device_system_token_budget: clamp(integer, 600, 5000),
  nano_token_limit: positiveInteger,
  max_batch_input_tokens: positiveInteger,
  token_safety: clamp(number, 0.5, 0.95),
  chars_per_token: positiveNumber,
  gold_min_n: positiveInteger,
  kappa_min_acceptable: kappa,
  audit_max_sample: positiveInteger,
  cloud_max_rpm: positiveInteger,
  feature_auditor_enabled: boolean,
  feature_writer_enabled: boolean,
  feature_cloud_requires_sign_in: boolean,
  preflight_min_recall: clamp(number, 0.5, 1),
  route_min_accuracy: clamp(number, 0.5, 1),
};

export function parseConfig(input: ConfigInput, previous?: AppConfig): { config: AppConfig; warnings: string[] } {
  const config: ConfigValues = { ...defaults };
  const warnings: string[] = [];

  function apply<K extends ConfigKey>(key: K): void {
    if (!Object.hasOwn(input, key)) return;

    const value = parsers[key](input[key]);
    if (value === undefined) {
      if (previous) config[key] = previous[key];
      warnings.push(`${key} is invalid. ${previous ? "Keeping the previous value." : "Using the default."}`);
      return;
    }
    config[key] = value;
  }

  (Object.keys(defaults) as ConfigKey[]).forEach(apply);

  return { config, warnings };
}

import type { AppConfig } from "../config/schema";

export { defaults } from "../config/defaults";
export { parseConfig, type AppConfig, type ConfigInput } from "../config/schema";

export function teacherModelChain(settings: Pick<AppConfig, "teacher_model" | "teacher_fallback_model"> &
  Partial<Pick<AppConfig, "cloud_last_resort_model">>) {
  const { teacher_model: primary, teacher_fallback_model: fallback, cloud_last_resort_model: last } = settings;
  return [primary, ...new Set([fallback, ...(last ? [last] : [])].filter(model => model !== primary))] as const;
}

export interface ConfigInitialization {
  source: "remote" | "cached" | "default";
  warnings: string[];
  cacheErrorCode?: "remote-config/cache-unavailable";
  realtime?: { status: "connecting" | "connected" | "fallback-polling"; lastUpdateAt?: number };
  fetch?: { status: "ok" | "failed" | "timeout"; at?: number; errorCode?: string; usingDefaults: boolean };
}

export interface ConfigPort {
  init(): Promise<ConfigInitialization>;
  get(): AppConfig;
  subscribe?(listener: (status: ConfigInitialization) => void): () => void;
}

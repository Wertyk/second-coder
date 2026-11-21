import type { AggregateText } from "../../domain/privacy/brands";
import type { AppConfig } from "./config";

export type MethodsStyle = "APA" | "plain";

export interface MethodsWriter {
  polish(request: {
    projectId: string;
    template: AggregateText;
    style: MethodsStyle;
    retry?: boolean;
    settings: Pick<AppConfig, "writer_cloud_model" | "teacher_fallback_model" | "cloud_last_resort_model" | "teacher_timeout_ms" | "teacher_circuit_open_ms" |
      "retry_max_attempts" | "retry_base_delay_ms">;
    preserves(text: string): boolean;
    signal?: AbortSignal;
    /** Live `feature_writer_enabled`, checked again at the SDK boundary. */
    featureEnabled?(): boolean;
  }): Promise<{ text: string; source: "on_device" | "in_cloud" | null; valid: boolean }>;
}

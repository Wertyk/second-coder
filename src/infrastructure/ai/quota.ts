import { AIError } from "firebase/ai";
import type { QuotaType } from "../../application/ports/diagnostics";

function field(value: unknown, key: string): unknown {
  return value !== null && typeof value === "object" && Object.hasOwn(value, key)
    ? (value as Record<string, unknown>)[key] : undefined;
}

export function quotaType(error: unknown, model?: string): QuotaType | undefined {
  if (!(error instanceof AIError) || error.customErrorData?.status !== 429) return;
  const details = error.customErrorData.errorDetails;
  if (!Array.isArray(details)) return "other";
  const classes = new Set<QuotaType>();
  for (const detail of details) {
    if (field(detail, "@type") !== "type.googleapis.com/google.rpc.QuotaFailure") continue;
    const violations = field(detail, "violations");
    if (!Array.isArray(violations)) continue;
    for (const violation of violations) {
      const dimension = field(field(violation, "quotaDimensions"), "model");
      if (dimension !== undefined && (typeof dimension !== "string" ||
          (model && dimension.replace(/^models\//, "") !== model))) continue;
      const label = [field(violation, "quotaMetric"), field(violation, "quotaId")]
        .filter((value): value is string => typeof value === "string").join(" ").toLowerCase().replace(/[_-]/g, "");
      if (/perday|daily/.test(label)) classes.add("per day");
      else if (/perminute/.test(label)) classes.add(label.includes("token") ? "tokens per minute" : "per minute");
    }
  }
  if (classes.has("per day")) return "per day";
  if (classes.has("tokens per minute")) return "tokens per minute";
  return classes.has("per minute") ? "per minute" : "other";
}

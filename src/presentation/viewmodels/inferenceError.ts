import { AppCheckAttestationError, CloudChainExhaustedError, QuotaRetryAfterError } from "../../application/ports/inferenceErrors";
import { CloudAccessRequiredError } from "../../application/ports/cloudAccess";

function field(value: unknown, key: string): unknown {
  return value && typeof value === "object" ? Reflect.get(value, key) : undefined;
}

export function inferenceError(cause: unknown, fallback: string): string {
  if (cause instanceof CloudAccessRequiredError) return cause.message;
  if (cause instanceof CloudChainExhaustedError || cause instanceof QuotaRetryAfterError) {
    const message = cause instanceof CloudChainExhaustedError && !cause.allQuota
      ? "The cloud models are temporarily unavailable or out of quota."
      : "The cloud model’s quota is exhausted for now.";
    const { retryAfterMs } = cause;
    if (retryAfterMs < 1000) return `${message} Try again shortly.`;
    const wait = retryAfterMs >= 3_600_000 ? `${Math.round(retryAfterMs / 3_600_000)} h`
      : retryAfterMs >= 60_000 ? `${Math.round(retryAfterMs / 60_000)} min`
        : `${Math.ceil(retryAfterMs / 1_000)} s`;
    return `${message} Try again after ~${wait}.`;
  }
  const code = field(cause, "code");
  const data = field(cause, "customErrorData");
  const status = field(data, "status");
  if (code === "api-not-enabled") return "The cloud model is disabled for this project (api-not-enabled). Ask the workspace operator to enable Firebase AI Logic.";
  if (cause instanceof AppCheckAttestationError) {
    return `App Check could not verify this browser (${cause.attestationCode}). Reload and retry, or ask the workspace operator to check App Check.`;
  }
  if (status === 403) return "Model access denied (403). Ask the workspace operator to check access to the cloud model.";
  if (status === 429 || code === "RESOURCE_EXHAUSTED" || code === "resource-exhausted") {
    const details = field(data, "errorDetails");
    const hint = Array.isArray(details)
      ? details.find(value => field(value, "@type") === "type.googleapis.com/google.rpc.RetryInfo") : undefined;
    const retry = field(hint, "retryDelay");
    const wait = typeof retry === "string" && /^\d+(?:\.\d{1,9})?s$/.test(retry) ? ` after ${retry.slice(0, -1)} seconds` : " in a moment";
    return `The model reached its request limit (429). Try again${wait}.`;
  }
  const name = field(cause, "name");
  if (name === "TimeoutError" || name === "QueuedDeviceTimeoutError" || name === "DeviceRecoveryTimeoutError" ||
    (name === "AbortError" && field(cause, "message") === "Timeout has expired.") ||
    code === "unsupported" || code === "model-not-found" || status === 404 || status === 503) {
    return "The model timed out or is unavailable (model-unavailable). Retry after checking Nano and your connection. The fictional demo can use a cloud fallback.";
  }
  return fallback;
}

import { AIError, InferenceSource } from "firebase/ai";
import { CloudChainExhaustedError, QuotaRetryAfterError } from "../../application/ports/inferenceErrors";
import type { createCloudCircuit } from "./cloudCircuit";
import { isRequestTimeout } from "./errors";
import type { CloudDispatchPlan, InferenceOptions } from "./invoke";
import { quotaType } from "./quota";
import { isRetryable, MAX_RETRY_ATTEMPTS, retryDelayMs, type RetryOptions } from "./retry";

const MAX_TRANSPORT_MS = 120_000;

export interface CloudResilienceSettings {
  models: readonly [string, ...string[]];
  openMs: number;
  timeoutMs: number;
  maxAttempts: number;
  baseDelayMs: number;
}

const timedOut = (error: unknown) => error instanceof Error && isRequestTimeout(error);

const cloudRetryable: typeof isRetryable = (error, isOnline) => {
  const status = error instanceof AIError ? error.customErrorData?.status : undefined;
  return status !== undefined && status >= 500 && status < 600 || isRetryable(error, isOnline);
};

export function runResilientCloud<T>(
  settings: CloudResilienceSettings, dispatch: (model: string, options: InferenceOptions) => Promise<T>,
  options: Pick<InferenceOptions, "signal" | "beforeAttempt" | "onAttempt" | "validate" | "featureEnabled">,
  circuit: ReturnType<typeof createCloudCircuit>,
): Promise<T> {
  const models = [...new Set(settings.models)];
  const timeoutMs = Math.min(settings.timeoutMs, MAX_TRANSPORT_MS);
  const retry: RetryOptions = {
    maxAttempts: Math.min(settings.maxAttempts, MAX_RETRY_ATTEMPTS), baseDelayMs: settings.baseDelayMs,
    waitForOnline: options.beforeAttempt, canRetry: (error, isOnline) => !timedOut(error) && cloudRetryable(error, isOnline),
  };
  const plan: CloudDispatchPlan = {
    models,
    select(model) {
      const selection = circuit.start(model, settings.openMs);
      if (!selection) return;
      return {
        retry: selection.route === "probe" ? { ...retry, maxAttempts: 1 } : retry,
        respond: result => selection.settle(result.inferenceSource === InferenceSource.IN_CLOUD ? "responded" : "inconclusive"),
        fail(error, dispatched) {
          const hint = error instanceof QuotaRetryAfterError ? error : undefined;
          const degraded = dispatched && !options.signal?.aborted && (hint !== undefined || cloudRetryable(error));
          if (degraded) selection.settle("degraded", hint?.retryAfterMs ?? retryDelayMs(error), hint?.quota ?? quotaType(error, model));
          else selection.settle("inconclusive");
          return degraded;
        },
      };
    },
    exhausted(lastError) {
      const now = circuit.now();
      const cooldowns = models.flatMap(model => {
        const state = circuit.state().get(model);
        return state?.openUntil ? [{ model, ...state }] : [];
      });
      if (cooldowns.length > 0) {
        const earliest = cooldowns.reduce((best, state) => state.openUntil < best.openUntil ? state : best);
        return new CloudChainExhaustedError(Math.max(0, earliest.openUntil - now), earliest.model,
          cooldowns.every(state => state.quota !== undefined), lastError);
      }
      return lastError ?? new DOMException("The configured cloud models are unavailable.", "TimeoutError");
    },
  };
  return dispatch(settings.models[0], { ...options, timeoutMs, retry, plan });
}

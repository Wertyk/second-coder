import { AIError, AIErrorCode } from "firebase/ai";
import { QuotaRetryAfterError } from "../../application/ports/inferenceErrors";
import { isRequestTimeout } from "./errors";
import { quotaType } from "./quota";
import { waitForDelay } from "./rateLimiter";

const RETRYABLE_STATUS = new Set([429, 500, 503, 504]);
export const MAX_BACKOFF_MS = 30_000;
export const MAX_RETRY_ATTEMPTS = 4;
const browserOnline = () => globalThis.navigator?.onLine === true;

export interface RetryOptions {
  maxAttempts: number;
  baseDelayMs: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  isOnline?: () => boolean;
  waitForOnline?: () => Promise<void>;
  canRetry?: typeof isRetryable;
  signal?: AbortSignal;
  model?: string;
  remainingMs?: () => number;
}

export function isRetryable(error: unknown, isOnline = browserOnline): boolean {
  if (error instanceof Error && isRequestTimeout(error)) return true;
  if (!(error instanceof AIError)) return false;
  const status = error.customErrorData?.status;
  return status === undefined
    ? error.code === AIErrorCode.FETCH_ERROR && isOnline()
    : RETRYABLE_STATUS.has(status);
}

export function retryDelayMs(error: unknown): number {
  const details = error instanceof AIError ? error.customErrorData?.errorDetails : undefined;
  const value = Array.isArray(details)
    ? details.find(detail => detail?.["@type"] === "type.googleapis.com/google.rpc.RetryInfo")?.retryDelay : undefined;
  if (typeof value !== "string" || !/^\d+(?:\.\d{1,9})?s$/.test(value)) return 0;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.ceil(Number(value.slice(0, -1)) * 1_000));
}

export async function withRetry<T>(fn: () => Promise<T>, options: RetryOptions): Promise<T> {
  const { maxAttempts, baseDelayMs, sleep, random = Math.random, isOnline = browserOnline,
    waitForOnline, canRetry = isRetryable, signal, model, remainingMs = () => Infinity } = options;
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || !Number.isFinite(baseDelayMs) || baseDelayMs < 0) {
    throw new RangeError("Retry requires a positive attempt count and a nonnegative base delay.");
  }

  const limit = Math.min(maxAttempts, MAX_RETRY_ATTEMPTS);
  for (let attempt = 0; ; attempt++) {
    try {
      signal?.throwIfAborted();
      return await fn();
    } catch (error) {
      signal?.throwIfAborted();
      const retryAfter = retryDelayMs(error);
      if (retryAfter > Math.min(MAX_BACKOFF_MS, remainingMs()) && canRetry(error, isOnline)) {
        throw new QuotaRetryAfterError(retryAfter, model, quotaType(error, model));
      }
      if (attempt + 1 >= limit) throw error;
      const waitForReconnect = async () => {
        if (waitForOnline && !isOnline() && error instanceof AIError && error.code === AIErrorCode.FETCH_ERROR) {
          await waitForOnline();
        }
      };
      await waitForReconnect();
      if (!canRetry(error, isOnline)) throw error;
      const ceiling = Math.min(MAX_BACKOFF_MS, baseDelayMs * 2 ** attempt);
      const delay = Math.max(Math.min(ceiling, Math.floor(random() * ceiling)), retryAfter);
      if (delay >= remainingMs()) throw error;
      await (sleep ? sleep(delay) : waitForDelay(delay, signal));
      await waitForReconnect();
      if (!canRetry(error, isOnline)) throw error;
    }
  }
}

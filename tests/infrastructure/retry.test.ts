import { AIError, AIErrorCode } from "firebase/ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withRetry } from "../../src/infrastructure/ai/retry";

const statusError = (status: number) => new AIError(AIErrorCode.FETCH_ERROR, `HTTP ${status}`, { status });
const retryAfter = (status: number, retryDelay: string) => new AIError(AIErrorCode.FETCH_ERROR, "Raw quota details", {
  status, errorDetails: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay }],
});
const options = {
  maxAttempts: 4,
  baseDelayMs: 1_000,
  random: () => 0.5,
  isOnline: () => true,
  sleep: (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("Firebase retry policy", () => {
  it.each([429, 500, 503, 504])("backs off after HTTP %i and returns the successful result", async status => {
    const request = vi.fn().mockRejectedValueOnce(statusError(status)).mockResolvedValueOnce("ok");
    const result = withRetry(request, options);
    await vi.advanceTimersByTimeAsync(499);
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBe("ok");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each([400, 403, 404])("preserves HTTP %i without a retry", async status => {
    const error = statusError(status);
    const request = vi.fn().mockRejectedValue(error);
    await expect(withRetry(request, options)).rejects.toBe(error);
    expect(request).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives up after four total attempts and throws the last error", async () => {
    const last = statusError(503);
    const request = vi.fn().mockRejectedValueOnce(statusError(500)).mockRejectedValue(last);
    const sleep = vi.fn(options.sleep);
    const outcome = expect(withRetry(request, { ...options, sleep })).rejects.toBe(last);
    await vi.runAllTimersAsync();
    await outcome;
    expect(request).toHaveBeenCalledTimes(4);
    expect(sleep.mock.calls).toEqual([[500], [1000], [2000]]);
  });

  it.each([429, 503])("rejects a long HTTP %s retry hint before scheduling any sleep", async status => {
    const request = vi.fn().mockRejectedValue(retryAfter(status, "57638s"));
    const sleep = vi.fn(options.sleep);
    const result = withRetry(request, { ...options, sleep, model: "fixture-primary" }).catch(error => error);
    await vi.advanceTimersByTimeAsync(0);
    expect(sleep).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    expect(await result).toMatchObject({ name: "QuotaRetryAfterError", model: "fixture-primary", retryAfterMs: 57_638_000 });
  });

  it("honors a five-second retry hint within the cap and available budget", async () => {
    const request = vi.fn().mockRejectedValueOnce(retryAfter(429, "5s")).mockResolvedValueOnce("ok");
    const result = withRetry(request, { ...options, remainingMs: () => 6_000 });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(request).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBe("ok");
  });

  it("rejects an otherwise short retry hint that exceeds the remaining budget", async () => {
    const sleep = vi.fn(options.sleep);
    const request = vi.fn().mockRejectedValue(retryAfter(429, "5s"));
    const result = withRetry(request, { ...options, sleep, remainingMs: () => 4_999 }).catch(error => error);
    await vi.advanceTimersByTimeAsync(0);
    expect(sleep).not.toHaveBeenCalled();
    expect(await result).toMatchObject({ name: "QuotaRetryAfterError", retryAfterMs: 5_000 });
  });

  it("allows at most three sleeps even with a larger configured attempt count", async () => {
    const error = statusError(503);
    const request = vi.fn().mockRejectedValue(error);
    const sleep = vi.fn(options.sleep);
    const result = withRetry(request, { ...options, sleep, maxAttempts: 100, baseDelayMs: 60_000, random: () => 1 })
      .catch(cause => cause);
    await vi.runAllTimersAsync();
    expect(await result).toBe(error);
    expect(request).toHaveBeenCalledTimes(4);
    expect(sleep.mock.calls).toEqual([[30_000], [30_000], [30_000]]);
  });

  it("caps the local exponential window before applying jitter", async () => {
    const request = vi.fn().mockRejectedValueOnce(statusError(500)).mockResolvedValueOnce("ok");
    const sleep = vi.fn(options.sleep);
    const result = withRetry(request, { ...options, sleep, baseDelayMs: 60_000 });
    await vi.runAllTimersAsync();
    await expect(result).resolves.toBe("ok");
    expect(sleep.mock.calls).toEqual([[15_000]]);
  });

  it("retries statusless fetch errors only when online", async () => {
    const error = new AIError(AIErrorCode.FETCH_ERROR, "No HTTP status");
    const request = vi.fn().mockRejectedValueOnce(error).mockResolvedValueOnce("ok");
    const online = withRetry(request, options);
    await vi.runAllTimersAsync();
    await expect(online).resolves.toBe("ok");

    request.mockReset().mockRejectedValue(error);
    await expect(withRetry(request, { ...options, isOnline: () => false })).rejects.toBe(error);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("does not retry other statusless SDK errors", async () => {
    const error = new AIError(AIErrorCode.ERROR, "Network exception wrapped by the SDK");
    const request = vi.fn().mockRejectedValue(error);
    await expect(withRetry(request, options)).rejects.toBe(error);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([
    new DOMException("Timeout has expired.", "AbortError"),
    new DOMException("Teacher request timed out.", "TimeoutError"),
  ])("retries a request deadline", async error => {
    const request = vi.fn().mockRejectedValueOnce(error).mockResolvedValueOnce("ok");
    const result = withRetry(request, options).catch(cause => cause);
    await vi.runAllTimersAsync();
    expect(await result).toBe("ok");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("does not retry a cancellation without a timeout reason", async () => {
    const error = new DOMException("The operation was aborted.", "AbortError");
    const request = vi.fn().mockRejectedValue(error);
    await expect(withRetry(request, options)).rejects.toBe(error);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("stops if the browser goes offline during a statusless retry delay", async () => {
    let online = true;
    const error = new AIError(AIErrorCode.FETCH_ERROR, "No HTTP status");
    const request = vi.fn().mockRejectedValueOnce(error).mockResolvedValueOnce("ok");
    const outcome = expect(withRetry(request, { ...options, isOnline: () => online })).rejects.toBe(error);
    await vi.advanceTimersByTimeAsync(100);
    online = false;
    await vi.runAllTimersAsync();
    await outcome;
    expect(request).toHaveBeenCalledTimes(1);
  });
});

it("waits for reconnect before retrying the same cloud transport after a dropped connection", async () => {
  let online = false;
  let reconnect!: () => void;
  const waitForOnline = vi.fn(() => new Promise<void>(resolve => { reconnect = resolve; }));
  const request = vi.fn().mockRejectedValueOnce(new AIError(AIErrorCode.FETCH_ERROR, "Connection lost"))
    .mockResolvedValueOnce("ok");
  const result = withRetry(request, { ...options, isOnline: () => online, waitForOnline });
  await vi.advanceTimersByTimeAsync(0);
  expect(waitForOnline).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledOnce();
  online = true;
  reconnect();
  await vi.runAllTimersAsync();
  await expect(result).resolves.toBe("ok");
  expect(request).toHaveBeenCalledTimes(2);
});

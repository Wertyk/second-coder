import type { ClockPort } from "../../application/ports/runtime";

export function waitForDelay(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal?.reason); };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", abort, { once: true });
  });
}

export function cloudRateLimiter(requestsPerMinute: () => number, clock: ClockPort) {
  let tokens: number | undefined;
  let last = clock.now();
  return async (signal?: AbortSignal) => {
    signal?.throwIfAborted();
    while (true) {
      const rpm = requestsPerMinute();
      const now = Math.max(last, clock.now());
      tokens = Math.min(rpm, (tokens ?? rpm) + (now - last) * rpm / 60_000);
      last = now;
      if (tokens >= 1) {
        tokens--;
        return;
      }
      await waitForDelay(Math.ceil((1 - tokens) * 60_000 / rpm), signal);
    }
  };
}

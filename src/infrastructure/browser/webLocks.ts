import type { BrowserLockOptions, BrowserLockPort } from "../../application/ports/browser";

type Mode = BrowserLockOptions["mode"];
interface WaitingLock {
  mode: Mode;
  grant(): void;
}
interface LockState {
  mode?: Mode;
  holders: number;
  waiting: WaitingLock[];
}

export function inProcessLocks(): BrowserLockPort {
  const states = new Map<string, LockState>();

  function grantWaiting(name: string, state: LockState) {
    // A queued exclusive request stops later shared requests from jumping ahead.
    while (state.waiting.length) {
      const next = state.waiting[0];
      if (state.holders && (state.mode === "exclusive" || next.mode === "exclusive")) break;
      state.waiting.shift();
      state.mode = next.mode;
      state.holders++;
      next.grant();
    }
    if (!state.holders && !state.waiting.length) states.delete(name);
  }

  async function run<T>(name: string, { mode, signal }: BrowserLockOptions, operation: () => Promise<T>): Promise<T> {
    signal?.throwIfAborted();
    const state: LockState = states.get(name) ?? { holders: 0, waiting: [] };
    states.set(name, state);
    await new Promise<void>((resolve, reject) => {
      const request: WaitingLock = {
        mode,
        grant() {
          signal?.removeEventListener("abort", cancel);
          resolve();
        },
      };
      function cancel() {
        state.waiting.splice(state.waiting.indexOf(request), 1);
        reject(signal?.reason);
        grantWaiting(name, state);
      }
      state.waiting.push(request);
      signal?.addEventListener("abort", cancel, { once: true });
      grantWaiting(name, state);
    });
    try {
      return await operation();
    } finally {
      state.holders--;
      grantWaiting(name, state);
    }
  }

  return {
    run,
    async tryRun(name, operation) {
      if (states.has(name)) return { acquired: false };
      return { acquired: true, value: await run(name, { mode: "exclusive" }, operation) };
    },
  };
}

const fallback = inProcessLocks();

export const webLocks: BrowserLockPort = {
  run(name, options, operation) {
    const locks = globalThis.navigator?.locks;
    return locks ? locks.request(name, options, operation) : fallback.run(name, options, operation);
  },
  async tryRun(name, operation) {
    const locks = globalThis.navigator?.locks;
    // One coding run per browser needs origin-wide locks; a per-tab fallback would silently allow two runs.
    if (!locks) throw new Error("Web Locks are unavailable.");
    return locks.request(name, { ifAvailable: true }, async lock =>
      lock ? { acquired: true, value: await operation() } : { acquired: false });
  },
};

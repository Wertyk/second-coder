let tail: Promise<unknown> = Promise.resolve();

export function serializeDeviceInference<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const locks = globalThis.navigator?.locks;
  if (locks) return locks.request("second-coder-nano", { signal }, run);
  const result = tail.then(() => {
    signal?.throwIfAborted();
    return run();
  });
  tail = result.catch(() => {});
  return result;
}

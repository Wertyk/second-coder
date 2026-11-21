import { expect, it, vi } from "vitest";
import { defaults } from "../../src/application/config/defaults";
import type { ConfigInitialization } from "../../src/application/ports/config";
import { createAppRuntime } from "../../src/application/usecases/appRuntime";
import { fakeGuestAuth } from "../fakes/auth";

it("renders from defaults, starts both services once, and retries failed auth on reconnect", async () => {
  let finishConfig!: (value: ConfigInitialization) => void;
  const init = vi.fn(() => new Promise<ConfigInitialization>(resolve => { finishConfig = resolve; }));
  const ensureSignedIn = vi.fn()
    .mockRejectedValueOnce({ code: "auth/network-request-failed" })
    .mockResolvedValueOnce({ uid: "abcd5678" });
  let online = true;
  const listeners = new Set<() => void>();
  const runtime = createAppRuntime({
    config: { init, get: () => defaults },
    auth: fakeGuestAuth(ensureSignedIn),
    connectivity: {
      isOnline: () => online,
      subscribe: next => { listeners.add(next); return () => { listeners.delete(next); }; },
    },
  });
  expect(runtime.state()).toMatchObject({ config: { source: "default", warnings: [] }, auth: { kind: "pending" } });
  expect(init).not.toHaveBeenCalled();
  expect(ensureSignedIn).not.toHaveBeenCalled();
  const stop = runtime.start();
  stop();
  const stopAgain = runtime.start();
  await vi.waitFor(() => expect(runtime.state().auth).toEqual({ kind: "error", code: "auth/network-request-failed" }));
  expect(init).toHaveBeenCalledOnce();
  expect(ensureSignedIn).toHaveBeenCalledOnce();
  finishConfig({ source: "cached", warnings: ["Some settings used defaults."] });
  await vi.waitFor(() => expect(runtime.state().config).toEqual({ source: "cached", warnings: ["Some settings used defaults."] }));
  online = false;
  for (const listener of listeners) listener();
  expect(ensureSignedIn).toHaveBeenCalledOnce();
  online = true;
  for (const listener of listeners) listener();
  await vi.waitFor(() => expect(runtime.state().auth).toEqual({ kind: "signed-in", uid: "abcd5678", account: "anonymous" }));
  expect(ensureSignedIn).toHaveBeenCalledTimes(2);
  stopAgain();
  expect(listeners.size).toBe(0);
});

it("keeps a config update published before the startup snapshot resolves", async () => {
  let finishConfig!: (value: ConfigInitialization) => void;
  let publish!: (value: ConfigInitialization) => void;
  const init = new Promise<ConfigInitialization>(resolve => { finishConfig = resolve; });
  const runtime = createAppRuntime({
    config: {
      init: () => init, get: () => defaults,
      subscribe(listener) { publish = listener; return () => {}; },
    },
    auth: fakeGuestAuth(),
    connectivity: { isOnline: () => true, subscribe: () => () => {} },
  });
  const stop = runtime.start();
  const connected: ConfigInitialization = { source: "remote", warnings: [], realtime: { status: "connected", lastUpdateAt: 123 } };
  publish(connected);
  finishConfig({ source: "default", warnings: [], realtime: { status: "connecting" } });
  await init;
  expect(runtime.state().config).toEqual(connected);
  stop();
});

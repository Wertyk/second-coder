import { afterEach, beforeEach, expect, it, vi } from "vitest";

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
});

afterEach(() => vi.useRealTimers());

it.each([
  ["standard", "limited-use", false],
  ["standard", "limited-use", true],
  ["limited-use", "standard", false],
] as const)("keeps %s failure and %s success independently (success first: %s)", async (failed, succeeded, successFirst) => {
  const { appCheckDiagnostics, noteAppCheckFailure, noteAppCheckSuccess } = await import("../../src/infrastructure/firebase/appCheckDiagnostics");
  const failureAt = successFirst ? 2_000 : 1_000;
  const successAt = successFirst ? 1_000 : 2_000;
  const fail = () => {
    vi.setSystemTime(failureAt);
    noteAppCheckFailure(failed, { code: "appCheck/initial-throttle", message: "Raw fixture error" });
  };
  const succeed = () => {
    vi.setSystemTime(successAt);
    noteAppCheckSuccess(succeeded);
  };
  if (successFirst) {
    succeed();
    fail();
  } else {
    fail();
    succeed();
  }

  expect(appCheckDiagnostics.state()).toMatchObject({
    exchanges: {
      [failed]: { kind: "failed", at: failureAt, code: "appCheck/initial-throttle" },
      [succeeded]: { kind: "ok", at: successAt },
    },
    lastFailure: { exchange: failed, at: failureAt, code: "appCheck/initial-throttle" },
  });
});

it("keeps the most recent sanitized failure after both exchanges recover", async () => {
  const { appCheckDiagnostics, noteAppCheckFailure, noteAppCheckSuccess } = await import("../../src/infrastructure/firebase/appCheckDiagnostics");
  vi.setSystemTime(1_000);
  noteAppCheckFailure("limited-use", { code: "appCheck/initial-throttle" });
  vi.setSystemTime(2_000);
  noteAppCheckFailure("standard", { code: "raw fixture error" });
  vi.setSystemTime(3_000);
  noteAppCheckSuccess("standard");
  vi.setSystemTime(4_000);
  noteAppCheckSuccess("limited-use");

  const state = appCheckDiagnostics.state();
  expect(state).toMatchObject({
    exchanges: { standard: { kind: "ok", at: 3_000 }, "limited-use": { kind: "ok", at: 4_000 } },
    lastFailure: { exchange: "standard", at: 2_000, code: "appCheck/attestation-failed" },
  });
  expect(JSON.stringify(state)).not.toContain("raw fixture error");
});

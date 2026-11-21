// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { deleteApp, getApps } from "firebase/app";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SyntheticExample } from "../../src/domain/codebook/types";
import { fakeAudit } from "../fakes/ai";

const fixtures = vi.hoisted(() => ({ audit: undefined as unknown as ReturnType<typeof fakeAudit> }));
vi.mock("../../src/dev/spike/audit", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/dev/spike/audit")>(),
  get spikeAudit() { return fixtures.audit; },
}));

beforeEach(() => {
  fixtures.audit = fakeAudit();
  for (const key of ["API_KEY", "AUTH_DOMAIN", "PROJECT_ID", "MESSAGING_SENDER_ID", "APP_ID"]) {
    vi.stubEnv(`VITE_FIREBASE_${key}`, "fixture");
  }
  vi.stubEnv("VITE_RECAPTCHA_ENTERPRISE_SITE_KEY", "fixture");
  vi.stubEnv("VITE_APPCHECK_DEBUG_TOKEN", "fixture");
  vi.stubGlobal("grecaptcha", { enterprise: { ready: (callback: () => void) => callback(), render: vi.fn() } });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (String(url).endsWith(":exchangeDebugToken")) return Response.json({ token: "fixture", ttl: "3600s" });
    throw new Error("No cloud inference in this fixture");
  }));
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function row(id: string): SyntheticExample {
  return { id, text: `Fictional feedback ${id}.`, kind: "typical", code: "WORKLOAD",
    split: "train", origin: "gen", codebookHash: "fixture", rationale: "" };
}

it.each(["ok", "invalid"] as const)("audits an invalid batch and a separate %s single-row re-ask", async finalStatus => {
  const valid = { code: "WORKLOAD", confidence: "high", evidence: "Fictional" };
  const prompt = vi.fn().mockResolvedValueOnce(JSON.stringify({ a1: valid, a2: { code: "WRONG" } }))
    .mockResolvedValueOnce(finalStatus === "ok" ? JSON.stringify({ a1: valid }) : "malformed");
  vi.stubGlobal("LanguageModel", {
    availability: async () => "available",
    create: async () => ({ prompt, destroy: () => {} }),
  });
  const { evaluate } = await import("../../src/dev/spike/evaluate");
  const evaluation = await evaluate([row("t001"), row("t002")], {
    systemPrompt: "Assign one code.", batchSize: 2, mode: "batch",
  }, () => {});
  expect(evaluation.calls.map(item => item.phase)).toEqual(["initial", "retry"]);
  expect(await fixtures.audit.ledger.list()).toMatchObject([
    { id: 1, feature: "spike/evaluate", status: "invalid", errorCode: "invalid-output", items: 2, attempts: 1 },
    { id: 2, feature: "spike/evaluate/retry", status: finalStatus, items: 1, attempts: 1,
      ...(finalStatus === "invalid" && { errorCode: "invalid-output" }) },
  ]);
  expect(prompt.mock.calls[0][0]).not.toEqual(prompt.mock.calls[1][0]);
});

afterAll(async () => {
  await Promise.all(getApps().map(app => deleteApp(app)));
  delete self.FIREBASE_APPCHECK_DEBUG_TOKEN;
});

it.each(["unknown key", "duplicate key", "too many keys", "missing key", "clean"] as const)(
  "audits %s in Nano output and re-asks only for unresolved ids", async scenario => {
    const answer = { code: "WORKLOAD", confidence: "high", evidence: "Fictional" };
    const serialized = JSON.stringify(answer);
    const first = `"a1":${serialized}`;
    const second = `"a2":${serialized}`;
    const values = [first, second];
    const missing = scenario === "missing key";
    if (scenario === "unknown key") values.push(`"outside-enum":${serialized}`);
    // The later occurrence is unusable. A JSON.parse-only decoder would lose the usable first answer.
    if (scenario === "duplicate key") values.push('"a1":{"code":"WRONG"}');
    if (scenario === "too many keys") values.push(first, second);
    if (missing) values.pop();
    const prompt = vi.fn().mockResolvedValueOnce(`{${values.join(",")}}`).mockResolvedValueOnce(`{${first}}`);
    vi.stubGlobal("LanguageModel", {
      availability: async () => "available",
      create: async () => ({ prompt, destroy: () => {} }),
    });
    const { evaluate } = await import("../../src/dev/spike/evaluate");
    const evaluation = await evaluate([row("t001"), row("t002")], {
      systemPrompt: "Assign one code.", batchSize: 2, mode: "batch",
    }, () => {});

    expect(evaluation.calls.map(item => item.phase)).toEqual(missing ? ["initial", "retry"] : ["initial"]);
    expect(evaluation.calls[0].validOutput).toBe(scenario === "clean");
    expect(evaluation.predictions.map(({ rowId, code }) => [rowId, code]))
      .toEqual([["t001", "WORKLOAD"], ["t002", "WORKLOAD"]]);
    if (missing) expect(evaluation.calls[1].answers.map(item => item.rowId)).toEqual(["t002"]);
    expect(await fixtures.audit.ledger.list()).toMatchObject([
      { feature: "spike/evaluate", status: scenario === "clean" ? "ok" : "invalid", items: 2,
        ...(scenario !== "clean" && { errorCode: "invalid-output" }) },
      ...(missing ? [{ feature: "spike/evaluate/retry", status: "ok", items: 1 }] : []),
    ]);
  },
);

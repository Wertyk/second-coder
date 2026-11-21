import { expect } from "@playwright/test";
import config from "../../firebase.json" with { type: "json" };
import { assertNetworkIsolated, mockFirebase } from "./firebaseFixtures";
import { test } from "./browserTest";
import { installLanguageModel } from "./model";

const origin = "http://127.0.0.1:4180";
const globalHeaders = config.hosting.headers.find(rule => rule.source === "**");

test("production Hosting serves security, cache, and demo MIME headers", async ({ request }) => {
  expect(globalHeaders?.headers.map(({ key }) => key)).toEqual(expect.arrayContaining([
    "Content-Security-Policy", "X-Content-Type-Options", "Referrer-Policy", "Permissions-Policy", "Cross-Origin-Opener-Policy",
  ]));
  const csp = globalHeaders?.headers.find(({ key }) => key === "Content-Security-Policy")?.value ?? "";
  const scriptPolicy = csp.split("; ").find(directive => directive.startsWith("script-src "));
  expect(scriptPolicy).toBeDefined();
  expect(scriptPolicy).not.toMatch(/unsafe-inline|unsafe-eval|(?<=\s)\*(?:\s|$)/);

  for (const path of ["/", "/index.html", "/coding", "/coding-offline.js"]) {
    const response = await request.get(origin + path);
    expect(response.ok()).toBe(true);
    expect(response.headers()["cache-control"]).toBe("no-cache");
    for (const { key, value } of globalHeaders?.headers ?? []) {
      expect(response.headers()[key.toLowerCase()]).toBe(value);
    }
  }
  const index = await request.get(origin);
  const asset = (await index.text()).match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
  expect(asset).toBeTruthy();
  const script = await request.get(origin + asset);
  expect(script.headers()["cache-control"]).toContain("immutable");
  const demo = origin + "/demo/remote-work-wellbeing/";
  expect((await request.get(demo + "compile_report.json")).headers()["content-type"]).toMatch(/^application\/json\b/);
  expect((await request.get(demo + "responses.csv")).headers()["content-type"]).toMatch(/^text\/csv\b/);
});

test("production CSP allows the no-Nano demo through consented audit and export", async ({ page }) => {
  await page.addInitScript(() => {
    const violations: string[] = [];
    Reflect.set(window, "hostingCspViolations", violations);
    document.addEventListener("securitypolicyviolation", event => violations.push(`${event.effectiveDirective}: ${event.blockedURI}`));
  });
  const fixture = await mockFirebase(page, {}, origin);
  await page.addInitScript(installLanguageModel, { mode: "absent", latencyMs: 0 } as const);
  await page.goto(origin);
  await page.getByRole("button", { name: "Try the demo" }).click();
  await page.getByRole("link", { name: "Continue to Pre-flight" }).click();
  await page.getByRole("button", { name: "Use recorded calibration" }).click();
  await page.getByRole("link", { name: "Continue to Coding" }).click();
  await page.getByRole("button", { name: "Start coding" }).click();
  await expect(page.getByText("240 / 240 rows coded", { exact: true })).toBeVisible({ timeout: 24_000 });
  await page.getByRole("link", { name: "Continue to Reliability" }).click();
  await page.getByRole("button", { name: "Draw gold sample" }).click();
  await page.getByRole("button", { name: "Submit independent round" }).click();
  await page.getByRole("button", { name: "Preview selected responses" }).click();
  await page.getByRole("checkbox", { name: /I consent to sending/ }).check();
  await page.getByRole("button", { name: "Confirm and run audit" }).click();
  await expect(page.getByRole("heading", { name: "Auditor vs. AI reference" })).toBeVisible();
  await page.getByRole("link", { name: "Continue to Export" }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "labels.csv", exact: true }).click();
  expect((await download).suggestedFilename()).toMatch(/_labels\.csv$/);
  await page.getByRole("button", { name: "Generate draft" }).click();
  await expect(page.getByText("AI draft (cloud) · numbers checked")).toBeVisible();
  expect(fixture.state.demoCalls).toBeGreaterThan(0);
  expect(fixture.state.auditCalls).toBe(1);
  expect(fixture.state.limitedExchanges).toBeGreaterThan(0);
  expect(await page.evaluate(() => Reflect.get(window, "hostingCspViolations"))).toEqual([]);
  assertNetworkIsolated(fixture.unexpected);
});

for (const allExhausted of [false, true]) {
  test(`production pre-flight ${allExhausted ? "reports quota on all models and offers recorded calibration" : "completes through fallback after a long primary quota hint"}`, async ({ page }) => {
    test.setTimeout(15_000);
    const primary = "gemini-3.5-flash-lite";
    const fallback = "gemini-4-hydrogen";
    const quotaModels = allExhausted ? [primary, fallback, "gemini-3.8-flash"] : [primary];
    const fixture = await mockFirebase(page, { quotaModels, holdSync: true }, origin);
    await page.addInitScript(installLanguageModel, { mode: "absent", latencyMs: 0 } as const);
    await page.goto(origin);
    await page.getByRole("button", { name: "Try the demo" }).click();
    await page.getByRole("link", { name: "Continue to Pre-flight" }).click();
    await page.getByRole("button", { name: "Run pre-flight", exact: true }).click();

    if (allExhausted) {
      const alert = page.getByRole("alert").filter({ hasText: /cloud model’s quota/ });
      await expect(alert).toContainText("Try again after ~16 h.");
      await expect(alert).toContainText("Use recorded calibration");
      await expect(page.getByRole("button", { name: "Cancel pre-flight" })).toHaveCount(0);
      await page.getByRole("button", { name: "Discard pre-flight" }).click();
      await page.getByRole("button", { name: "Use recorded calibration" }).click();
      await expect(page.getByRole("button", { name: "Recorded calibration active" })).toBeVisible();
    } else {
      await expect(page.getByRole("button", { name: "Use this prompt version" })).toBeVisible();
      expect(fixture.state.teacherCalls).toBeGreaterThanOrEqual(2);
    }
    expect(fixture.quotaRequests).toEqual(quotaModels);
    await page.getByRole("link", { name: "Ledger" }).click();
    const row = page.getByRole("row").filter({ has: page.getByRole("rowheader", { name: primary, exact: true }) });
    const open = row.getByRole("cell").filter({ hasText: "Quota exhausted (per day) until" });
    await expect(open).toBeVisible();
    await expect(row).toContainText("Quota (per day)");
    const until = await open.locator("time").getAttribute("datetime");
    expect(Date.parse(until ?? "") - Date.now()).toBeGreaterThan(15 * 60 * 60_000);
    await expect(page.getByText("57638 seconds ·", { exact: false })).toBeVisible();
    await expect(page.getByText(/raw-fixture-sdk-error/)).toHaveCount(0);
    assertNetworkIsolated(fixture.unexpected);
  });
}

test("production Hosting connects to the Remote Config realtime endpoint and activates the next template", async ({ page }) => {
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", event => Reflect.set(window, "realtimeCspViolation", event.blockedURI));
  });
  const fixture = await mockFirebase(page, { realtimeConfig: { teacher_model: "gemini-fixture-live" } }, origin);
  await page.goto(origin);
  await page.getByRole("button", { name: "Close guide" }).click();
  await page.getByRole("link", { name: "Ledger" }).click();
  const section = page.getByRole("region", { name: "Remote Config" });
  await expect(section.getByText("Connected", { exact: true })).toBeVisible();
  await expect(section.getByText("Last config update", { exact: true }).locator("..").locator("time")).toBeVisible();
  await section.getByText("Active model settings", { exact: true }).click();
  await expect(section.getByText("gemini-fixture-live", { exact: true })).toBeVisible();
  expect(fixture.state.realtimeRequests).toBeGreaterThan(0);
  expect(await page.evaluate(() => Reflect.get(window, "realtimeCspViolation"))).toBeUndefined();
  assertNetworkIsolated(fixture.unexpected);
});

for (const failedReplacement of [false, true]) {
  test(`production Hosting ${failedReplacement ? "discards a stale Remote Config copy after a failed replacement" : "keeps unchanged Remote Config overrides after an active cache read fails"}`, async ({ page }) => {
    const model = "gemini-fixture-cache-recovery";
    const fixture = await mockFirebase(page, {
      realtimeConfig: { teacher_model: model, feature_writer_enabled: "false", feature_auditor_enabled: "false" },
    }, origin);
    await page.addInitScript(({ model, failedReplacement }) => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (failedReplacement && this === localStorage && key.startsWith("second-coder:remote-config:") &&
            value.includes(model) && sessionStorage.getItem("fixture-backup-write-failed") === null && this.getItem(key) !== null) {
          sessionStorage.setItem("fixture-backup-write-failed", "yes");
          throw new DOMException("Fixture backup write failed.", "QuotaExceededError");
        }
        return setItem.call(this, key, value);
      };
      const get = IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get = function (key) {
        if (this.name === "app_namespace_store" && typeof key === "string" && key.endsWith(",active_config") &&
            sessionStorage.getItem("fixture-fail-active-config-read") === "yes") {
          sessionStorage.removeItem("fixture-fail-active-config-read");
          sessionStorage.setItem("fixture-active-config-read-failed", "yes");
          throw new DOMException("Fixture active config read failed.", "UnknownError");
        }
        return get.call(this, key);
      };
    }, { model, failedReplacement });
    await page.goto(origin);
    await page.getByRole("button", { name: "Try the demo" }).click();
    await page.getByRole("link", { name: "Ledger" }).click();
    const section = page.getByRole("region", { name: "Remote Config" });
    await expect(section.getByText("Connected", { exact: true })).toBeVisible();
    await section.getByText("Active model settings", { exact: true }).click();
    await expect(section.getByText(model, { exact: true })).toBeVisible();
    if (failedReplacement) expect(await page.evaluate(() => sessionStorage.getItem("fixture-backup-write-failed"))).toBe("yes");

    await page.evaluate(() => sessionStorage.setItem("fixture-fail-active-config-read", "yes"));
    await page.reload();
    await expect(section.getByText("Fetch status", { exact: true }).locator("..").locator("dd")).toHaveText("ok");
    await expect(section.getByText("Config source", { exact: true }).locator("..").locator("dd")).toHaveText(failedReplacement ? "default" : "cached");
    if (failedReplacement) {
      await expect(section.getByRole("alert")).toContainText("Using built-in defaults. Remote Config overrides could not be restored (remote-config/cache-unavailable).");
    } else {
      await expect(section.getByText(/remote-config\/cache-unavailable/)).toHaveCount(0);
    }
    expect(await page.evaluate(() => sessionStorage.getItem("fixture-active-config-read-failed"))).toBe("yes");
    await section.getByText("Active model settings", { exact: true }).click();
    await expect(section.getByText(model, { exact: true })).toHaveCount(failedReplacement ? 0 : 1);
    await page.getByRole("link", { name: "Export", exact: true }).click();
    await expect(page.getByRole("button", { name: "Copy Methods" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Generate draft" })).toHaveCount(0);
    // Both kill switches stay off after recovery, so neither the writer nor the auditor dispatches.
    expect(fixture.state.inferenceRequests).toBe(0);
    expect(fixture.state.auditCalls).toBe(0);
    assertNetworkIsolated(fixture.unexpected);
  });
}

test.describe("offline Hosting shell", () => {
  test.use({ serviceWorkers: "allow" });

  test("reloads Coding with all three self-hosted fonts", async ({ page, context }) => {
    const fixture = await mockFirebase(page, {}, origin);
    await page.addInitScript(installLanguageModel, { mode: "absent", latencyMs: 0 } as const);
    await page.goto(origin);
    await page.getByRole("button", { name: "Close guide" }).click();
    await page.getByRole("navigation", { name: "Workspace" }).getByRole("link", { name: "Coding" }).click();
    await expect(page.getByRole("heading", { name: "Coding", exact: true })).toBeVisible();
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    const fontUrls = await page.evaluate(async () => (await Promise.all((await caches.keys()).map(async name =>
      (await (await caches.open(name)).keys()).map(request => request.url)))).flat().filter(url => url.endsWith(".woff2")));
    for (const name of ["inter", "space-grotesk", "jetbrains-mono"]) {
      expect(fontUrls.some(url => url.startsWith(origin + "/assets/" + name))).toBe(true);
    }
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Coding", exact: true })).toBeVisible();
    await expect(page.getByText("Offline", { exact: true })).toBeVisible();
    const fonts = await page.evaluate(async () => {
      const families = ["Inter", "Space Grotesk", "JetBrains Mono"];
      return Promise.all(families.map(async family => {
        const faces = await document.fonts.load(`16px "${family} Variable"`, "Second Coder");
        return faces.some(face => face.status === "loaded");
      }));
    });
    expect(fonts).toEqual([true, true, true]);
    assertNetworkIsolated(fixture.unexpected);
  });
});

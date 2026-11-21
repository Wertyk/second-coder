import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, type Request } from "@playwright/test";
import { assertNetworkIsolated, isInferenceOrigin, mockFirebase, previewOrigin } from "./firebaseFixtures";
import { installLanguageModel } from "./model";

import { test } from "./browserTest";

const networkChecks = new WeakMap<Page, string[]>();
test.afterEach(({ page }) => {
  assertNetworkIsolated(networkChecks.get(page) ?? []);
});

const rowsFile = fileURLToPath(new URL("./fixtures/responses.csv", import.meta.url));
const codebookFile = fileURLToPath(new URL("../../public/demo/remote-work-wellbeing/codebook.json", import.meta.url));
const demoFile = new URL("../../public/demo/remote-work-wellbeing/responses.csv", import.meta.url);
const headings = [
  ["Data", "Data"], ["Codebook", "Codebook"], ["Pre-flight", "Pre-flight"], ["Coding", "Coding"],
  ["Reliability", "Reliability"], ["Ledger", "Privacy ledger"], ["Export", "Export"],
];

async function press(control: Locator, key = "Enter") {
  await expect(control).toBeEnabled();
  await control.press(key);
}

const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
const heading = (page: Page, name: string | RegExp) => page.getByRole("heading", { name, exact: typeof name === "string" });

async function open(page: Page, route: string, title = route) {
  await press(page.getByRole("navigation", { name: "Workspace" }).getByRole("link", { name: route, exact: true }));
  await expect(heading(page, title)).toBeVisible();
}

async function start(page: Page, mode: "available" | "downloadable" | "absent", options: Parameters<typeof mockFirebase>[1] = {}) {
  const fixture = await mockFirebase(page, options);
  networkChecks.set(page, fixture.unexpected);
  await page.addInitScript(installLanguageModel, { mode, latencyMs: 420 });
  await page.goto("/data");
  await expect(heading(page, "Data")).toBeAttached();
  return fixture;
}

const guide = (page: Page) => page.getByRole("dialog", { name: "How it works" });

async function importReal(page: Page) {
  await press(guide(page).getByRole("button", { name: "Import my data" }));
  const csv = page.getByLabel("CSV file");
  await expect(csv).toBeFocused();
  const fileChooser = page.waitForEvent("filechooser");
  await csv.press("Enter");
  await (await fileChooser).setFiles(rowsFile);
  const column = page.getByLabel("Response column");
  await expect(column).toBeVisible();
  await column.press("r");
  await expect(column).toHaveValue("response");
  await press(button(page, "Import responses"));
  await expect(page.getByText(/20 imported/)).toBeVisible();

  await press(page.getByRole("link", { name: "Continue to Codebook" }));
  const codebook = page.getByLabel("Import codebook (JSON)");
  const codebookChooser = page.waitForEvent("filechooser");
  await codebook.press("Enter");
  await (await codebookChooser).setFiles(codebookFile);
  await expect(page.getByText(/Imported version 1/)).toBeVisible();
  const name = page.getByLabel("Codebook name");
  await name.press("End");
  await page.keyboard.type(" E2E");
  await press(button(page, "Save codebook"));
  await expect(page.getByText(/Saved version 2/)).toBeVisible();
}

async function drawAndSubmitGold(page: Page) {
  await press(page.getByRole("link", { name: "Continue to Reliability" }));
  await press(button(page, "Draw gold sample"));
  const gold = page.getByRole("region", { name: "Gold labeling" });
  for (let index = 0; index < 20; index++) {
    await expect(gold.getByText(new RegExp(`^${index} / 20 labeled`))).toBeVisible();
    await gold.press(index % 2 ? "o" : "1");
  }
  await press(button(page, "Submit independent round"));
  await expect(heading(page, "Reliability certificate")).toBeVisible();
}

async function preflight(page: Page) {
  await press(page.getByRole("link", { name: "Continue to Pre-flight" }));
  await press(button(page, "Run pre-flight"));
  await press(button(page, "Use this prompt version"));
  await expect(page.getByText(/Prompt v\d+ is active for this project/)).toBeVisible();
  await press(page.getByRole("link", { name: "Continue to Coding" }));
  await expect(heading(page, "Coding")).toBeVisible();
}

function watchInference(page: Page) {
  const requests: string[] = [];
  const listen = (request: Request) => {
    if (isInferenceOrigin(new URL(request.url()))) requests.push(request.url());
  };
  page.on("request", listen);
  return () => {
    page.off("request", listen);
    expect(requests).toEqual([]);
  };
}

async function expectPhoneLayout(page: Page) {
  const { scrollWidth, clientWidth, overflow } = await page.evaluate(() => {
    const { scrollWidth, clientWidth } = document.documentElement;
    const overflow = scrollWidth > clientWidth ? [...document.querySelectorAll("body *")]
      .filter(element => element.getBoundingClientRect().right > clientWidth && !element.closest(".table-wrap"))
      .slice(0, 6).map(element => `${element.tagName} ${element.getAttribute("class") ?? ""}`) : [];
    return { scrollWidth, clientWidth, overflow };
  });
  expect(scrollWidth, overflow.join("\n")).toBeLessThanOrEqual(clientWidth);
}

async function axe(page: Page, name: string) {
  await page.evaluate(() => Promise.allSettled(document.getAnimations().map(animation => animation.finished)));
  const results = await new AxeBuilder({ page }).analyze();
  const violations = results.violations;
  expect(violations.map(({ id, impact, nodes }) => ({ id, impact, nodes: nodes.map(node => ({ target: node.target, html: node.html, detail: node.failureSummary })) })), name).toEqual([]);
}

async function download(page: Page, name: string) {
  const promise = page.waitForEvent("download");
  await press(button(page, name));
  const result = await promise;
  expect(result.suggestedFilename()).toMatch(new RegExp(name.replace(".", "\\.") + "$"));
  return readFile((await result.path())!, "utf8");
}

test("available Nano codes REAL responses without cloud inference and supports keyboard review and gold", async ({ page }) => {
  const fixture = await start(page, "available");
  await importReal(page);
  await preflight(page);
  expect(fixture.state.teacherCalls).toBe(2);
  expect(fixture.state.demoCalls).toBe(0);
  expect(fixture.state.limitedExchanges).toBeGreaterThanOrEqual(2);
  const assertPrivate = watchInference(page);
  await press(button(page, "Start coding"));
  await press(button(page, "Pause after current batch"));
  await expect(page.getByText("Paused", { exact: true })).toBeVisible();
  await press(button(page, "Resume"));
  await expect(page.getByText("20 / 20 rows coded")).toBeVisible();
  await expect(page.getByText("Coded on this device. Even with the Wi-Fi off.", { exact: true })).toBeVisible();
  const queue = page.getByRole("region", { name: "Review queue" });
  await expect(queue.getByText(/1 remaining/)).toBeVisible();
  await queue.press("Enter");
  await expect(queue.getByText("1 reviewed · 0 remaining")).toBeVisible();
  await expect(page.getByRole("table", { name: "Coding results" }).getByText("Human", { exact: true })).toBeVisible();
  assertPrivate();
  await expect(page.getByText("Real rows that left this device: 0")).toBeVisible();
  const visualCounter = page.getByRole("banner").getByText("real rows have left this device", { exact: true }).locator("..");
  await expect(visualCounter).toBeVisible();
  await expect(visualCounter).toHaveAttribute("aria-hidden", "true");
  await expect(visualCounter.getByText("0", { exact: true })).toBeVisible();
  await drawAndSubmitGold(page);
  await expect(page.getByRole("img", { name: /^Per-code κ forest plot\. The configured minimum acceptable κ is/ })).toBeVisible();
});

test("downloadable Nano requires a keyboard gesture, reports progress and reaches Ready", async ({ page }) => {
  await start(page, "downloadable");
  const close = guide(page).getByRole("button", { name: "Close guide" });
  await expect(close).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(guide(page).getByRole("button", { name: "Import my data" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Escape");
  const help = button(page, "How it works");
  await press(help);
  await page.keyboard.press("Escape");
  await expect(help).toBeFocused();
  await press(button(page, "Nano Download available"));
  const nano = page.getByRole("region", { name: "Nano setup" });
  await press(nano.getByRole("button", { name: "Download Nano" }));
  await expect(nano.getByRole("progressbar")).toBeVisible();
  await expect(nano.getByText(/Downloading Nano · (15|60)%/)).toBeVisible();
  await expect(nano.getByText("Nano is ready")).toBeVisible();
  await page.reload();
  await expect(button(page, "How it works")).toBeVisible();
  await expect(guide(page)).toHaveCount(0);
});

test("absent Nano blocks REAL coding and gold while allowing synthetic-only cloud pre-flight", async ({ page }) => {
  const fixture = await start(page, "absent");
  await importReal(page);
  await preflight(page);
  await expect(page.getByText("Real-data coding requires Nano to be ready.", { exact: false })).toBeVisible();
  await expect(button(page, "Start coding")).toBeDisabled();
  await expect(page.getByRole("list", { name: "Project steps" }).getByText(/Coding needs Nano/)).toBeVisible();
  await press(page.getByRole("link", { name: "Set up Nano" }));
  await expect(page.getByRole("region", { name: "Nano setup" })).toBeVisible();
  await page.keyboard.press("Escape");
  await open(page, "Reliability");
  await expect(heading(page, "Gold labeling needs Nano")).toBeVisible();
  await expect(button(page, "Draw gold sample")).toHaveCount(0);
  await open(page, "Pre-flight");
  await expect(page.getByText("Cloud stand-in", { exact: true }).first()).toBeVisible();
  expect(fixture.state.teacherCalls).toBe(2);
  expect(fixture.state.demoCalls).toBeGreaterThan(0);
});

const judgeGate = "Sign in as a judge to use cloud features (protects the shared free-tier quota during judging).";

test("a guest can use recorded calibration, Nano coding, the certificate and exports without cloud inference", async ({ page }) => {
  const fixture = await mockFirebase(page, { requireJudgeSignIn: true });
  networkChecks.set(page, fixture.unexpected);
  await page.addInitScript(installLanguageModel, { mode: "available", latencyMs: 0 } as const);
  const noInference = watchInference(page);
  await page.goto("/data");
  await press(guide(page).getByRole("button", { name: "Try the demo" }));
  await press(page.getByRole("link", { name: "Continue to Pre-flight" }));
  await expect(page.getByText(judgeGate, { exact: false })).toBeVisible();
  await expect(button(page, "Run pre-flight")).toHaveCount(0);
  const chart = page.getByRole("img", { name: /^Validation accuracy by prompt version is/ });
  const figure = chart.locator("..");
  await expect(figure.getByText("v1 · 90% · 45/50 · rejected", { exact: true })).toBeVisible();
  const topTick = chart.getByText("100%", { exact: true });
  await expect(topTick).toHaveCSS("font-size", "12px");
  await expect(topTick).toHaveCSS("white-space", "nowrap");
  await expect(chart.getByText("v1", { exact: true })).toHaveCSS("font-size", "14px");
  const bounds = await figure.boundingBox();
  expect(bounds!.height).toBeGreaterThanOrEqual(260);
  expect(bounds!.height).toBeLessThanOrEqual(300);
  await press(button(page, "Use recorded calibration"));
  await press(page.getByRole("link", { name: "Continue to Coding" }));
  await press(button(page, "Start coding"));
  await expect(page.getByText("240 / 240 rows coded", { exact: true })).toBeVisible({ timeout: 24_000 });
  await press(page.getByRole("link", { name: "Continue to Reliability" }));
  await press(button(page, "Draw gold sample"));
  await press(button(page, "Submit independent round"));
  await expect(heading(page, "Reliability certificate")).toBeVisible();
  const scale = page.getByRole("img", { name: /^Frozen agreement on the Landis and Koch scale/ });
  await expect(scale.getByText("< 0 Poor", { exact: true })).toBeVisible();
  const forest = page.getByRole("img", { name: /^Per-code κ forest plot/ });
  await expect(forest.getByText("1.00", { exact: true })).toBeVisible();
  await expect(forest.getByText("__INVALID__", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Per-code reliability" }).getByRole("rowheader", { name: "__INVALID__" })).toBeVisible();
  await expect(page.getByText("Sign in to run the consented cloud audit.", { exact: false })).toBeVisible();
  await expect(button(page, "Preview selected responses")).toHaveCount(0);
  await press(page.getByRole("link", { name: "Continue to Export" }));
  await expect(button(page, "Copy Methods")).toBeEnabled();
  await expect(page.getByText("Sign in to generate an optional Methods draft.", { exact: false })).toBeVisible();
  await expect(button(page, "Generate draft")).toHaveCount(0);
  expect(JSON.parse(await download(page, "certificate.json")).calibrationSource).toBe("recorded");
  expect((await download(page, "labels.csv")).split("\n")).toHaveLength(242);
  expect(fixture.state.inferenceRequests).toBe(0);
  noInference();
});

test("judge sign-in unlocks teacher, audit and draft, then sign-out restores guest access", async ({ page }) => {
  const judgeCredentials = { email: "judge-fixture@example.invalid", password: "judge-browser-fixture-only" };
  const fixture = await start(page, "absent", { requireJudgeSignIn: true, judgeCredentials });
  await press(guide(page).getByRole("button", { name: "Try the demo" }));
  await press(page.getByRole("link", { name: "Continue to Pre-flight" }));
  await expect(page.getByText(judgeGate, { exact: false })).toBeVisible();
  await press(page.getByRole("main").getByRole("button", { name: "Judge sign-in", exact: true }));
  const dialog = page.getByRole("dialog", { name: "Judge sign-in" });
  await dialog.getByLabel("Email").fill(judgeCredentials.email);
  await dialog.getByLabel("Password").fill("wrong-browser-fixture-only");
  await press(dialog.getByRole("button", { name: "Sign in", exact: true }));
  await expect(dialog.getByRole("alert")).toHaveText("Email or password is incorrect.");
  await expect(dialog.getByLabel("Password")).toHaveValue("");
  await expect(button(page, "Run pre-flight")).toHaveCount(0);

  await dialog.getByLabel("Email").fill(judgeCredentials.email);
  await dialog.getByLabel("Password").fill(judgeCredentials.password);
  await press(dialog.getByRole("button", { name: "Sign in", exact: true }));
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Judge signed in", { exact: true })).toBeVisible();
  await press(button(page, "Run pre-flight"));
  await press(button(page, "Use this prompt version"));
  expect(fixture.state.teacherCalls).toBeGreaterThanOrEqual(2);
  await press(page.getByRole("link", { name: "Continue to Coding" }));
  await press(button(page, "Start coding"));
  await expect(page.getByText("240 / 240 rows coded", { exact: true })).toBeVisible({ timeout: 24_000 });
  await press(page.getByRole("link", { name: "Continue to Reliability" }));
  await press(button(page, "Draw gold sample"));
  await press(button(page, "Submit independent round"));
  await press(button(page, "Preview selected responses"));
  await press(page.getByRole("checkbox", { name: /I consent to sending/ }), "Space");
  await press(button(page, "Confirm and run audit"));
  await expect(heading(page, "Auditor vs. AI reference")).toBeVisible();
  await press(page.getByRole("link", { name: "Continue to Export" }));
  await press(button(page, "Generate draft"));
  await expect(page.getByText("AI draft (cloud) · numbers checked")).toBeVisible();
  const ledger = await download(page, "ledger.json");
  expect(ledger.includes(judgeCredentials.password)).toBe(false);
  await open(page, "Ledger", "Privacy ledger");
  await expect(page.getByText("Signed in (judge) · j***@…", { exact: true })).toBeVisible();
  const diagnostics = await page.getByText("Diagnostics", { exact: true }).locator("..").locator("..").innerText();
  expect(diagnostics.includes(judgeCredentials.password) || diagnostics.includes(judgeCredentials.email)).toBe(false);
  const storageContainsPassword = await page.evaluate(async password => {
    const webStorage = JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } });
    if (webStorage.includes(password)) return true;
    for (const { name } of await indexedDB.databases()) {
      if (!name || name === "firebaseLocalStorageDb") continue;
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        for (const store of Array.from(db.objectStoreNames)) {
          const records = await new Promise<unknown[]>((resolve, reject) => {
            const request = db.transaction(store).objectStore(store).getAll();
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
          if (JSON.stringify(records).includes(password)) return true;
        }
      } finally {
        db.close();
      }
    }
    return false;
  }, judgeCredentials.password);
  expect(storageContainsPassword).toBe(false);
  await press(button(page, "Sign out"));
  await expect(page.getByText(/Signed in \(anonymous\)/)).toBeVisible();
  await open(page, "Export");
  await expect(page.getByText(judgeGate, { exact: false })).toBeVisible();
  await expect(button(page, "Generate draft")).toHaveCount(0);
  await open(page, "Reliability");
  await expect(page.getByText(judgeGate, { exact: false })).toBeVisible();
  await open(page, "Pre-flight");
  await expect(page.getByText(judgeGate, { exact: false })).toBeVisible();
  expect(fixture.state.auditCalls).toBe(1);
});

test("a guest without Nano can open judge sign-in from the blocked demo coding step", async ({ page }) => {
  const fixture = await start(page, "absent", { requireJudgeSignIn: true });
  await press(guide(page).getByRole("button", { name: "Try the demo" }));
  // The demo banner tells a guest without Nano up front how the cloud stand-in becomes available.
  const banner = page.getByRole("status").filter({ hasText: "SYNTHETIC — fictional data" });
  await expect(banner).toContainText("No Nano on this device: sign in as a judge to code the fictional demo with the cloud stand-in, or set up Nano.");
  await expect(banner.getByRole("button", { name: "Judge sign-in" })).toBeVisible();
  await axe(page, "Guest demo banner without Nano");
  await press(page.getByRole("link", { name: "Continue to Pre-flight" }));
  await press(button(page, "Use recorded calibration"));
  await press(page.getByRole("link", { name: "Continue to Coding" }));
  await expect(button(page, "Start coding")).toBeDisabled();
  await expect(page.getByRole("main").getByText("Sign in as a judge to code the fictional demo with the cloud stand-in, or set up Nano.", { exact: false })).toBeVisible();
  await press(page.getByRole("main").getByRole("button", { name: "Judge sign-in", exact: true }));
  await expect(page.getByRole("dialog", { name: "Judge sign-in" })).toBeVisible();
  expect(fixture.state.inferenceRequests).toBe(0);
});

test("absent Nano completes the demo with recorded calibration, cloud badges, audit, exports and route axe scans", async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fixture = await start(page, "absent");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await press(guide(page).getByRole("button", { name: "Try the demo" }));
  await expect(heading(page, "Codebook")).toBeVisible();
  await axe(page, "Demo Codebook");
  await expectPhoneLayout(page);
  await expect(page.getByText(/Demo running without Nano/)).toBeVisible();
  await press(page.getByRole("link", { name: "Continue to Pre-flight" }));
  await expect(heading(page, "Recorded pre-flight")).toBeVisible();
  await expect(page.getByRole("img", { name: /^Validation accuracy by prompt version is .*correct.*current configured target/i })).toBeVisible();
  await expect(page.getByText("Cloud stand-in", { exact: true }).first()).toBeVisible();
  await press(button(page, "Use recorded calibration"));
  await axe(page, "Demo Pre-flight");
  await expectPhoneLayout(page);
  await press(page.getByRole("link", { name: "Continue to Coding" }));
  await expect(page.getByText(/Prompt v\d+ · Recorded calibration/)).toBeVisible();
  await expect(page.getByText("Demo answers go to the cloud stand-in. Real answers never do.", { exact: true })).toBeVisible();
  await press(button(page, "Start coding"));
  await expect(page.getByText(/^(\d+) \/ \1 rows coded$/)).toBeVisible({ timeout: 24_000 });
  await expect(page.getByRole("banner").getByText(/Demo rows dispatched to cloud coding: [1-9]/)).toBeVisible();
  await expect(page.getByText("Real rows that left this device: 0")).toBeVisible();
  await page.locator("summary").filter({ hasText: "Completed batches" }).press("Enter");
  await expect(page.getByRole("img", { name: /^Batch grid has .*in-cloud/ })).toBeVisible();
  const batches = page.getByRole("list", { name: "Completed batches" }).getByRole("listitem");
  expect(await batches.count()).toBeGreaterThan(1);
  for (const batch of await batches.all()) await expect(batch.getByText("In-cloud", { exact: true })).toBeVisible();
  const results = page.getByRole("table", { name: "Coding results" });
  const next = button(page, "Next page");
  const sources: string[] = [];
  for (let pageNumber = 1; pageNumber <= 10; pageNumber++) {
    await expect(page.getByText(`Page ${pageNumber} of 10`, { exact: true })).toBeVisible();
    sources.push(...(await results.locator("tbody td:nth-child(6)").allTextContents()).map(text => text.trim()));
    if (pageNumber < 10) await press(next);
  }
  expect(sources).toEqual(Array(240).fill("In-cloud"));
  await axe(page, "Demo Coding");
  await expectPhoneLayout(page);
  await press(page.getByRole("link", { name: "Continue to Reliability" }));
  await press(button(page, "Draw gold sample"));
  await press(button(page, "Submit independent round"));
  await expect(heading(page, "Reliability certificate")).toBeVisible();
  const disagreements = page.getByRole("region", { name: "Disagreement queue" });
  const article = disagreements.locator("article");
  await expect(article).toBeVisible();
  const modelCode = await article.getByText(/^Cloud coder /).locator("strong").textContent();
  await press(disagreements.getByRole("button", { name: /Other code/ }));
  await disagreements.getByLabel("Adjudicated code").selectOption(modelCode!);
  await press(button(page, "Save resolution"));
  await expect(disagreements.getByRole("status")).toHaveText(/^1 \/ \d+ resolved.*Revision rate 100%$/);
  await press(button(page, "Preview selected responses"));
  await expect(heading(page, /Exact-text preview/)).toBeVisible();
  const confirm = button(page, "Confirm and run audit");
  await expect(confirm).toBeDisabled();
  await press(page.getByRole("checkbox", { name: /I consent to sending/ }), "Space");
  await press(confirm);
  await expect.poll(() => fixture.state.auditCalls).toBe(1);
  await expect(heading(page, "Auditor vs. AI reference")).toBeVisible();
  const banner = page.getByRole("banner");
  await expect(banner.getByText("Consented audit rows: 30")).toBeVisible();
  await expect(banner.getByText("Demo rows dispatched to cloud coding: 240 (fictional)")).toBeVisible();
  await axe(page, "Demo Reliability audit preview");
  await expectPhoneLayout(page);
  await press(page.getByRole("link", { name: "Continue to Export" }));
  const labels = await download(page, "labels.csv");
  await expect(page.getByRole("list", { name: "Project steps" }).getByRole("listitem").last()).toHaveText(/ExportDone/);
  expect(labels.split(/\r?\n/, 1)[0]).toBe("row_id,ordinal,in_gold_sample,consented,gold_independent,gold_adjudicated,nano,nano_confidence,nano_source,nano_prompt_version,auditor,auditor_model,nano_routing,final_code,final_source");
  const certificate = JSON.parse(await download(page, "certificate.json"));
  expect(Object.keys(certificate.pairs)).toEqual(expect.arrayContaining([
    "nano~gold_independent", "nano~gold_adjudicated", "nano~gold_independent@auto", "nano~auditor", "auditor~gold_independent",
  ]));
  const ledger = await download(page, "ledger.json");
  expect(JSON.parse(ledger)).toMatchObject({
    summary: { realRowsLeftDevice: 0, consentedRowsSent: 30, demoCodingRowsSent: 240,
      byDataClass: { REAL_CONSENTED: 0 }, rowsSentByDataClass: { DEMO: 270 } },
    entries: expect.arrayContaining([expect.objectContaining({ instance: "auditor", dataClass: "DEMO", items: 30 })]),
  });
  const example = (await readFile(demoFile, "utf8")).split(/\r?\n/)[1].replace(/^r\d+,/, "").replace(/^"|"$/g, "");
  expect(labels).not.toContain(example.slice(0, 35));
  expect(ledger).not.toContain(example.slice(0, 35));
  expect(ledger).not.toMatch(/"\b(?:text|prompt|response|evidence|message)"\s*:/);
  await expect(button(page, "Copy Methods")).toBeEnabled();
  const exact = await page.getByRole("region", { name: "Methods paragraph" }).locator("p").first().textContent();
  expect(exact).toContain("The data are synthetic.");
  expect(exact).toMatch(/recorded/i);
  expect(exact).toContain("100.0% of resolved reference labels were changed to the model code");
  await press(button(page, "Copy Methods"));
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(exact);
  await press(button(page, "Generate draft"));
  await expect(page.getByText("AI draft (cloud) · numbers checked")).toBeVisible();
  await expect(page.locator("ins")).toContainText("included");
  await press(button(page, "Copy draft"));
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain("The dataset included");
  await press(button(page, "Copy Methods"));
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(exact);
  await axe(page, "Demo Export with draft");
  await expectPhoneLayout(page);
  await open(page, "Ledger", "Privacy ledger");
  await expect(page.getByRole("heading", { name: "App Check" })).toBeVisible();
  await expect(page.getByText("reCAPTCHA Enterprise", { exact: true })).toBeVisible();
  await expect(page.getByText("Real rows that left this device", { exact: true }).locator("..")).toContainText("0");
  await expect(page.getByText("Consented audit rows", { exact: true }).locator("..")).toContainText("30");
  await expect(page.getByText("Demo rows dispatched to cloud coding (fictional)", { exact: true }).locator("..")).toContainText("240");
  await expect(page.getByText("OK", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("fixture-attestation", { exact: false })).toHaveCount(0);
  await axe(page, "Demo Ledger");
  await expectPhoneLayout(page);
  await open(page, "Data");
  const matrix = page.getByRole("table", { name: "Where each kind of text may go" });
  await expect(matrix.getByRole("row", { name: /^REAL / })).toContainText("Blocked for coding and pre-flight");
  await expect(matrix.getByRole("row", { name: /^Consented audit / })).toContainText("after explicit consent");
  await axe(page, "Demo Data");
  await expectPhoneLayout(page);
});

test("offline mid-run REAL coding finishes locally and queued Firestore jobs drain after reconnect", async ({ page, context }) => {
  const options = { holdSync: true };
  const fixture = await start(page, "available", options);
  await importReal(page);
  await preflight(page);
  await expect.poll(() => fixture.state.syncAttempts).toBeGreaterThan(0);
  expect(fixture.state.commits).toBe(0);
  const assertPrivate = watchInference(page);
  await press(button(page, "Start coding"));
  await expect(page.getByText("5 / 20 rows coded")).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByText(/Offline — coding continues on this device/)).toBeVisible();
  await expect(page.getByText("20 / 20 rows coded")).toBeVisible();
  expect(fixture.state.commits).toBe(0);
  options.holdSync = false;
  await context.setOffline(false);
  await expect(page.getByText("Online", { exact: true })).toBeVisible();
  await open(page, "Ledger", "Privacy ledger");
  const jobs = page.getByRole("table", { name: "Cloud sync jobs" });
  await expect(jobs.getByText("Completed", { exact: true })).toHaveCount(2);
  expect(fixture.state.commits).toBe(3);
  assertPrivate();
});

test("onboarding and each empty workspace route pass axe and show their step eyebrow", async ({ page }) => {
  await start(page, "absent");
  await expect(guide(page)).toBeVisible();
  await axe(page, "Onboarding");
  await press(guide(page).getByRole("button", { name: "Close guide" }));
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
  for (const [index, [route, title]] of headings.entries()) {
    await open(page, route, title);
    await expect(page.getByText(`STEP ${index + 1} OF 7 · ${title.toUpperCase()}`, { exact: true })).toBeVisible();
    await axe(page, `Empty ${route}`);
  }
});

test("diagnostics show quota retry hints and an open teacher circuit without raw SDK text", async ({ page }) => {
  await start(page, "absent", { cloudStatus: { primary: 503, fallback: 429 } });
  await press(guide(page).getByRole("button", { name: "Try the demo" }));
  await press(page.getByRole("link", { name: "Continue to Pre-flight" }));
  await press(button(page, "Run pre-flight"));
  const failure = page.getByRole("alert").filter({ hasText: "The cloud models are temporarily unavailable or out of quota." });
  await expect(failure).toContainText("Try again after ~10 min.");
  await expect(failure).toContainText("Use recorded calibration");
  await open(page, "Ledger", "Privacy ledger");
  await expect(page.getByText(/Circuit open until/)).toBeVisible();
  await expect(page.getByText("0.025 seconds ·", { exact: false })).toBeVisible();
  await expect(page.getByText("1 HTTP 429 · 0 HTTP 5xx", { exact: true })).toHaveCount(2);
  await expect(page.getByText("0 HTTP 429 · 1 HTTP 5xx", { exact: true })).toBeVisible();
  await expect(page.getByText(/raw-fixture-sdk-error/)).toHaveCount(0);
});

test("diagnostics report failed attestation and Remote Config defaults", async ({ page }) => {
  await start(page, "absent", { appCheckFailure: true, remoteConfigFailure: true });
  await press(guide(page).getByRole("button", { name: "Close guide" }));
  await open(page, "Ledger", "Privacy ledger");
  await expect(page.getByRole("region", { name: "App Check" }).getByRole("alert")).toContainText("appCheck/");
  await expect(page.getByRole("alert").filter({ hasText: "Remote Config could not be fetched" })).toContainText("Using built-in defaults.");
  await expect(page.getByText("Fallback polling", { exact: true })).toBeVisible();
});

test("Firestore permission failures explain how to retry the queued job", async ({ page }) => {
  await start(page, "available", { denySync: true });
  await importReal(page);
  await preflight(page);
  await open(page, "Ledger", "Privacy ledger");
  await expect(page.getByRole("alert").filter({ hasText: "firestore/permission-denied" })).toContainText("then retry the job");
  await expect(button(page, "Retry").first()).toBeEnabled();
});

test("a rejected limited-use exchange stays visible alongside successful standard attestation", async ({ page }) => {
  const fixture = await start(page, "absent", { limitedUseFailure: true });
  await press(guide(page).getByRole("button", { name: "Try the demo" }));
  await expect(heading(page, "Codebook")).toBeVisible();
  await open(page, "Ledger", "Privacy ledger");
  const appCheck = page.getByRole("region", { name: "App Check" });
  await expect(appCheck.getByText("OK", { exact: true })).toBeVisible();
  await open(page, "Pre-flight");
  await press(button(page, "Run pre-flight"));
  await expect(page.getByRole("alert")).toContainText("App Check could not verify this browser");
  expect(fixture.state.limitedExchanges).toBe(1);
  expect(fixture.state.inferenceRequests).toBe(0);
  await open(page, "Ledger", "Privacy ledger");
  await expect(appCheck.getByText("Failed", { exact: true })).toBeVisible();
  await expect(appCheck.getByRole("alert")).toContainText(/appCheck\/[a-z-]+/);
  await expect(appCheck.getByText("Standard token", { exact: true }).locator("..")).toContainText("OK");
  await expect(appCheck.getByRole("alert")).toContainText("Limited-use token (AI Logic)");
  await expect(appCheck.getByRole("alert").locator("time")).toHaveAttribute("datetime", /^\d{4}-/);
  await expect(appCheck.getByText("fixture-attestation")).toHaveCount(0);
});

test("model permission denial preserves the successful limited-use App Check status", async ({ page }) => {
  const fixture = await start(page, "absent", { cloudStatus: { primary: 403, fallback: 403 } });
  await press(guide(page).getByRole("button", { name: "Try the demo" }));
  await press(page.getByRole("link", { name: "Continue to Pre-flight" }));
  await press(button(page, "Run pre-flight"));
  await expect(page.getByRole("alert")).toContainText("Model access denied (403)");
  expect(fixture.state.limitedExchanges).toBe(1);
  expect(fixture.state.inferenceRequests).toBe(1);
  await open(page, "Ledger", "Privacy ledger");
  const appCheck = page.getByRole("region", { name: "App Check" });
  await expect(appCheck.getByText("Limited-use token (AI Logic)", { exact: true }).locator("..")).toContainText("OK");
  await expect(appCheck.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Quota and resilience" }).getByRole("alert")).toContainText("Model access denied (403)");
});

test("a saved REAL certificate reopens without Nano and adjudication stays read-only", async ({ page }) => {
  await start(page, "available");
  await importReal(page);
  await preflight(page);
  await press(button(page, "Start coding"));
  await expect(page.getByText("20 / 20 rows coded")).toBeVisible();
  await drawAndSubmitGold(page);
  const queue = page.getByRole("region", { name: "Disagreement queue" });
  const before = await queue.getByRole("status").innerText();
  expect(before).toMatch(/^0 \/ [1-9]/);
  await expect(queue.getByRole("button", { name: /Use coding model/ })).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem("fixture-nano-absent", "1"));
  await page.reload();
  await expect(button(page, "Nano Unsupported")).toBeVisible();
  await expect(heading(page, "Reliability certificate")).toBeVisible();
  const setup = queue.getByRole("link", { name: "Set up Nano" });
  await expect(setup).toBeVisible();
  await expect(queue.getByRole("button", { name: /Use coding model/ })).toHaveCount(0);
  await setup.press("2");
  await press(setup);
  await expect(page.getByRole("region", { name: "Nano setup" })).toBeVisible();
  await page.reload();
  await expect(heading(page, "Reliability certificate")).toBeVisible();
  await expect(queue.getByRole("status")).toHaveText(before);
});

test("the network guard rejects undeclared HTTP origins and inference host lookalikes", async ({ page }) => {
  const fixture = await mockFirebase(page, {});
  await page.goto("/data");
  const origins = [
    "https://firebasevertexai.googleapis.com.evil.test",
    "http://firebasevertexai.googleapis.com",
    "https://firebasevertexai.googleapis.com:444",
    "http://127.0.0.2:4179",
  ];
  const urls = origins.map(origin => origin + "/v1beta/models/fixture:generateContent");
  await page.evaluate(async urls => {
    await Promise.allSettled(urls.map(url => fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Firebase-AppCheck": "fixture-attestation" },
      body: JSON.stringify({ contents: [{ parts: [{ text: "Answers:\na1: Fictional response" }] }] }),
    })));
  }, urls);
  expect(fixture.unexpected.toSorted()).toEqual(urls.toSorted());
  expect(() => assertNetworkIsolated(fixture.unexpected)).toThrow("Unmatched network requests");
});

test("the network guard rejects an undeclared WebSocket before it connects", async ({ page }) => {
  const fixture = await mockFirebase(page, {});
  await page.goto("/data");
  const socket = "ws://127.0.0.2:4179/undeclared";
  await page.evaluate(url => new Promise<void>(resolve => {
    const ws = new WebSocket(url);
    const timer = setTimeout(() => { ws.close(); resolve(); }, 1_500);
    ws.addEventListener("close", () => { clearTimeout(timer); resolve(); }, { once: true });
  }), socket);
  expect(fixture.unexpected).toEqual([socket]);
  expect(() => assertNetworkIsolated(fixture.unexpected)).toThrow("Unmatched network requests");
});

test("available Nano streams a Methods draft, preserves exact copy and sends no cloud inference", async ({ page, context }) => {
  await start(page, "available");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await importReal(page);
  await open(page, "Export");
  const exactPanel = page.getByRole("region", { name: "Methods paragraph" });
  await expect(button(page, "Copy Methods")).toBeEnabled();
  const exact = await exactPanel.locator("p").first().innerText();
  const copy = () => page.evaluate(() => navigator.clipboard.readText());
  await press(button(page, "Copy Methods"));
  await expect.poll(copy).toBe(exact);
  const assertPrivate = watchInference(page);
  await press(button(page, "Generate draft"));
  const draft = page.getByRole("region", { name: "On-device draft" });
  await expect(draft.getByText("AI draft · numbers checked", { exact: true })).toBeVisible();
  await expect(draft.locator("ins")).toContainText("included");
  await expect(draft.locator("del")).toContainText("contained");
  await press(button(page, "Copy draft"));
  await expect.poll(copy).toBe(exact.replace("The dataset contained", "The dataset included"));
  await press(button(page, "Copy Methods"));
  await expect.poll(copy).toBe(exact);
  assertPrivate();
});

test("a failed Coding chunk offers safe recovery and Reload opens Coding", async ({ page }) => {
  await start(page, "absent");
  await press(guide(page).getByRole("button", { name: "Close guide" }));
  await page.route(url => url.origin === previewOrigin && /^\/assets\/CodingPage-[\w-]+\.js$/.test(url.pathname),
    route => route.abort(), { times: 1 });
  await press(page.getByRole("navigation", { name: "Workspace" }).getByRole("link", { name: "Coding", exact: true }));
  await expect(page.getByRole("alert")).toContainText("This part of the app could not be loaded. Check your connection and try again.");
  await expect(page.getByRole("link", { name: "Go to Data" })).toHaveAttribute("href", "/data");
  await expect(page.locator("body")).not.toContainText(/CodingPage-.*\.js|TypeError:/);
  await press(button(page, "Reload"));
  await expect(heading(page, "Coding")).toBeVisible();
});

test("Export is current before coding and lists the certificate as pending", async ({ page }) => {
  await start(page, "absent");
  await importReal(page);
  const step = page.getByRole("list", { name: "Project steps" }).getByRole("listitem").filter({ hasText: "Export" });
  await expect(step).toHaveText(/Current.*Certificate pending/);
  await open(page, "Export");
  await expect(button(page, "labels.csv")).toBeEnabled();
  await expect(button(page, "ledger.json")).toBeEnabled();
  await expect(button(page, "certificate.json")).toBeDisabled();
});

for (const [timing, advance] of [["after expiry", "01:01:00"], ["while the previous token is valid", "00:36:00"]]) {
  test(`a failed standard App Check refresh remains visible after a successful pre-flight (${timing})`, async ({ page }) => {
    await page.clock.install();
    const options = { standardRefreshFailure: false };
    const fixture = await start(page, "available", options);
    await importReal(page);
    await preflight(page);
    expect(fixture.state.teacherCalls).toBe(2);
    expect(fixture.state.limitedExchanges).toBeGreaterThan(0);

    await open(page, "Ledger", "Privacy ledger");
    const appCheck = page.getByRole("region", { name: "App Check" });
    const standard = appCheck.getByText("Standard token", { exact: true }).locator("..");
    const limited = appCheck.getByText("Limited-use token (AI Logic)", { exact: true }).locator("..");
    await expect(standard).toContainText("OK");
    await expect(limited).toContainText("OK");
    const initialTime = await standard.locator("time").getAttribute("datetime");
    const limitedTime = await limited.locator("time").getAttribute("datetime");
    options.standardRefreshFailure = true;
    await page.clock.fastForward(advance);
    await expect.poll(() => fixture.state.rejectedStandardRefreshes).toBeGreaterThan(0);
    await expect(standard).toContainText("Failed");
    const failure = appCheck.getByRole("alert");
    await expect(failure).toContainText("Most recent failure · Standard token");
    await expect(failure).toContainText("appCheck/initial-throttle");
    const refreshTime = await standard.locator("time").getAttribute("datetime");
    expect(Date.parse(refreshTime!)).toBeGreaterThan(Date.parse(initialTime!));
    await expect(failure.locator("time")).toHaveAttribute("datetime", refreshTime!);
    await expect(limited).toContainText("OK");
    await expect(limited.locator("time")).toHaveAttribute("datetime", limitedTime!);
  });
}

test("the demo counter includes SDK dispatch when App Check blocks the network request", async ({ page }) => {
  const fixture = await start(page, "absent", { limitedUseFailure: true });
  await press(guide(page).getByRole("button", { name: "Try the demo" }));
  await press(page.getByRole("link", { name: "Continue to Pre-flight" }));
  await press(button(page, "Use recorded calibration"));
  await press(page.getByRole("link", { name: "Continue to Coding" }));
  await press(button(page, "Start coding"));
  await expect(page.getByRole("alert")).toContainText("App Check could not verify this browser");
  await expect(page.getByText("0 / 240 rows coded")).toBeVisible();
  expect(fixture.state.inferenceRequests).toBe(0);
  await expect(page.getByRole("banner").getByText("Demo rows dispatched to cloud coding: 5 (fictional)")).toBeVisible();
  await open(page, "Ledger", "Privacy ledger");
  const demoCounter = page.getByText("Demo rows dispatched to cloud coding (fictional)", { exact: true }).locator("..");
  await expect(demoCounter.locator("dd")).toHaveText("5");
});

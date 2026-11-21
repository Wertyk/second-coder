import { test as base } from "@playwright/test";

// Single-process Chromium exits when the last browser context closes.
export const test = process.env.SECOND_CODER_SINGLE_PROCESS === "1" ? base.extend({
  async context({ playwright, launchOptions, baseURL, serviceWorkers }, use) {
    const browser = await playwright.chromium.launch(launchOptions);
    try {
      await use(await browser.newContext({ baseURL, serviceWorkers }));
    } finally {
      await browser.close();
    }
  },
}) : base;

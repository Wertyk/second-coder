import { defineConfig } from "@playwright/test";

const origin = "http://127.0.0.1:4179";

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: "**/*.spec.ts",
  timeout: 55_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers: 3,
  reporter: "list",
  use: {
    browserName: "chromium",
    headless: true,
    launchOptions: process.env.SECOND_CODER_SINGLE_PROCESS === "1" ? { args: ["--single-process", "--no-zygote"] } : undefined,
    baseURL: origin,
    serviceWorkers: "block",
    trace: "retain-on-failure",
  },
  webServer: [{
    command: "pnpm exec vite preview --mode e2e --host 127.0.0.1 --port 4179 --strictPort",
    url: origin,
    reuseExistingServer: false,
  }, {
    command: "node scripts/serve-hosting-test.mjs",
    url: "http://127.0.0.1:4180",
    reuseExistingServer: false,
    gracefulShutdown: { signal: "SIGTERM", timeout: 2_000 },
  }],
});

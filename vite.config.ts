import { createRequire } from "node:module";
import tailwindcss from "@tailwindcss/vite";
import { dirname, resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { offlineShell } from "./scripts/offline-shell.ts";
import { saveDemoPlugin } from "./scripts/save-demo-plugin.ts";

const require = createRequire(import.meta.url);
const fromFirebase = createRequire(require.resolve("firebase/package.json"));
const aiPackage = fromFirebase.resolve("@firebase/ai/package.json");

const sandboxConfig = {
  VITE_FIREBASE_API_KEY: "fixture-api-key",
  VITE_FIREBASE_AUTH_DOMAIN: "demo-second-coder.firebaseapp.com",
  VITE_FIREBASE_PROJECT_ID: "demo-second-coder",
  VITE_FIREBASE_MESSAGING_SENDER_ID: "100000000000",
  VITE_FIREBASE_APP_ID: "1:100000000000:web:fixture",
  VITE_RECAPTCHA_ENTERPRISE_SITE_KEY: "fixture-site-key",
};
const fixtureEnv = Object.fromEntries(Object.entries(sandboxConfig)
  .map(([key, value]) => [`import.meta.env.${key}`, JSON.stringify(value)]));

export default defineConfig(({ mode }) => ({
  envDir: mode === "e2e" || mode === "hosting-test" || process.env.SECOND_CODER_SKIP_LOCAL_ENV === "1" ? false : undefined,
  ...((mode === "e2e" || mode === "hosting-test") && { define: fixtureEnv }),
  ...(mode === "e2e" && {
    build: { outDir: "dist-e2e" },
    resolve: { alias: { "firebase/firestore": resolve("tests/e2e/firestoreSdk.ts") } },
  }),
  plugins: [react(), tailwindcss(), saveDemoPlugin(), offlineShell()],
  test: {
    exclude: ["**/node_modules/**", "**/.git/**", "firebase/tests/**", "tests/e2e/**"],
    // Vitest's Node resolver otherwise loads the SDK build without the Chrome adapter.
    alias: { "firebase/ai": resolve(dirname(aiPackage), "dist/esm/index.esm.js") },
    server: { deps: { inline: [/firebase/] } },
  },
}));

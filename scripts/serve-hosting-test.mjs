import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";

const require = createRequire(import.meta.url);
const fromFirebaseTools = createRequire(require.resolve("firebase-tools/package.json"));
const { server } = fromFirebaseTools("superstatic");
const { hosting } = JSON.parse(await readFile(new URL("../firebase.json", import.meta.url), "utf8"));

const cwd = await mkdtemp(join(tmpdir(), "second-coder-hosting-"));
const outDir = join(cwd, hosting.public);
let listener;
try {
  await build({ mode: "hosting-test", build: { outDir, emptyOutDir: false } });
  // Use the same static server as the Firebase Hosting emulator.
  listener = server({ config: hosting, cwd, hostname: "127.0.0.1", port: 4180, stack: "strict" }).listen();
  const stop = () => listener.close();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  await new Promise((resolve, reject) => {
    listener.once("close", resolve);
    listener.once("error", reject);
  });
} finally {
  await rm(cwd, { recursive: true, force: true });
}

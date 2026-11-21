import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { parseEnv } from "node:util";

const debugKey = "VITE_APPCHECK_DEBUG_TOKEN";
// The Firebase App Check SDK itself *reads* self.FIREBASE_APPCHECK_DEBUG_TOKEN, so the bare name is
// expected in any bundle that ships App Check. What must never ship is the app's own DEV-only
// assignment of that global, the env variable name, or a debug token value.
const assignment = /FIREBASE_APPCHECK_DEBUG_TOKEN\s*=(?!=)/;
const localEnv = process.env.SECOND_CODER_SKIP_LOCAL_ENV === "1" ? "" : await readFile(".env.local", "utf8").catch(error => {
  if (error.code === "ENOENT") return "";
  throw error;
});
const tokens = [process.env[debugKey], parseEnv(localEnv)[debugKey]].filter(Boolean);
const needles = [debugKey, ...tokens.flatMap(token => [token, JSON.stringify(token).slice(1, -1)])];
const matches = [];

async function scan(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      await scan(path);
    } else if (entry.isFile()) {
      const bytes = await readFile(path);
      if (needles.some(needle => bytes.includes(needle)) || assignment.test(bytes.toString("utf8"))) matches.push(path);
    }
  }
}

await scan("dist");
if (matches.length) {
  console.error(`App Check debug material found in the production bundle: ${matches.join(", ")}`);
  process.exitCode = 1;
} else {
  console.log("Bundle check passed: no App Check debug material in dist/.");
}

const require = createRequire(import.meta.url);
for (const family of ["inter", "jetbrains-mono", "space-grotesk"]) {
  const path = join("dist", "licenses", "fonts", `${family}-OFL.txt`);
  const installed = await readFile(require.resolve(`@fontsource-variable/${family}/LICENSE`));
  const shipped = await readFile(path).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (!shipped || !shipped.equals(installed)) {
    console.error(`${shipped ? "Font license differs from the installed package" : "Missing font license"}: ${path}`);
    process.exitCode = 1;
  }
}

const budget = 200_000;
const index = await readFile("dist/index.html", "utf8");
const entries = [...index.matchAll(/<script\b(?=[^>]*\btype="module")[^>]*\bsrc="([^"]+\.js)"/g)]
  .map(([, path]) => path.replace(/^\/+/, ""));
if (!entries.length) throw new Error("Bundle check could not locate the JavaScript entry in dist/index.html.");
const gzipBytes = (await Promise.all(entries.map(async path => gzipSync(await readFile(join("dist", path))).length)))
  .reduce((sum, size) => sum + size, 0);
console.log(`Entry JavaScript: ${gzipBytes.toLocaleString("en-US")} bytes gzip (budget ${budget.toLocaleString("en-US")} bytes).`);
if (gzipBytes > budget) {
  console.error("JavaScript entry exceeds the gzip budget.");
  process.exitCode = 1;
}

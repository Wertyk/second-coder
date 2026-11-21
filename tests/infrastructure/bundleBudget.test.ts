import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const script = resolve("scripts/check-bundle.mjs");
let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "second-coder-bundle-"));
  mkdirSync(join(directory, "dist", "assets"), { recursive: true });
  mkdirSync(join(directory, "dist", "licenses", "fonts"), { recursive: true });
  for (const family of ["inter", "jetbrains-mono", "space-grotesk"]) {
    copyFileSync(`node_modules/@fontsource-variable/${family}/LICENSE`, join(directory, "dist", "licenses", "fonts", `${family}-OFL.txt`));
  }
  writeFileSync(join(directory, "dist", "index.html"), '<script type="module" src="/assets/entry.js"></script>');
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

function check() {
  return execFileSync(process.execPath, [script], {
    cwd: directory,
    encoding: "utf8",
    stdio: "pipe",
    env: { ...process.env, SECOND_CODER_SKIP_LOCAL_ENV: "1", VITE_APPCHECK_DEBUG_TOKEN: "fixture-only-debug-value" },
  });
}

it("applies the 200,000-byte gzip limit to the entry rather than its lazy chunks", () => {
  const large = Array.from({ length: 7_000 }, (_, index) =>
    createHash("sha256").update(String(index)).digest("hex")).join("");
  const entry = join(directory, "dist", "assets", "entry.js");
  writeFileSync(entry, "console.log('entry');");
  writeFileSync(join(directory, "dist", "assets", "lazy.js"), large);
  expect(check()).toContain("budget 200,000 bytes");
  writeFileSync(entry, large);
  expect(check).toThrow("JavaScript entry exceeds the gzip budget.");
});

it("continues to scan lazy assets for injected App Check debug values", () => {
  writeFileSync(join(directory, "dist", "assets", "entry.js"), "console.log('entry');");
  writeFileSync(join(directory, "dist", "assets", "lazy.js"), "fixture-only-debug-value");
  expect(check).toThrow(/App Check debug material found/);
});

it("requires the redistributed font license files to match the installed notices", () => {
  writeFileSync(join(directory, "dist", "assets", "entry.js"), "console.log('entry');");
  const license = join(directory, "dist", "licenses", "fonts", "inter-OFL.txt");
  rmSync(license);
  expect(check).toThrow(/Missing font license: .*inter-OFL\.txt/);
  writeFileSync(license, "SIL Open Font License 1.1");
  expect(check).toThrow(/Font license differs from the installed package: .*inter-OFL\.txt/);
});

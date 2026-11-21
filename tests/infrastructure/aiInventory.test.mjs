import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { defaultBase, findTouchPoints, inventory, renderTable, updateReadme } from "../../scripts/list-ai-calls.mjs";

describe("Firebase AI Logic inventory", () => {
  it("uses syntax, resolves named import aliases, and finds optional and bracketed calls", () => {
    const source = [
      'import { getAI as connect } from "firebase/ai";',
      "// getAI(app); model.generateContent(prompt);",
      'const note = "getGenerativeModel(app, config)";',
      "connect(app);",
      'model["generateContentStream"]?.(prompt);',
      "provider?.availability(options);",
      "createDeviceProbe().initializeDeviceModel(progress);",
    ].join("\n");
    expect(findTouchPoints("src/probe.ts", source)).toEqual([
      { name: "getAI", line: 4 },
      { name: "generateContentStream", line: 5 },
      { name: "availability", line: 6 },
      { name: "createDeviceProbe", line: 7 },
      { name: "initializeDeviceModel", line: 7 },
    ]);
  });

  it("fails on a new Firebase AI import call without an inventory description", async () => {
    expect(findTouchPoints("src/probe.ts", 'import { countTokens as count } from "firebase/ai";\ncount(model);'))
      .toEqual([{ name: "countTokens", line: 2 }]);
    expect(findTouchPoints("src/probe.ts", 'import * as sdk from "firebase/ai";\nsdk["countTokens"](model);'))
      .toEqual([{ name: "countTokens", line: 2 }]);
    expect(() => renderTable([{ name: "countTokens", file: "src/probe.ts", line: 2 }])).toThrow(/countTokens.*src\/probe\.ts:2/);
  });

  it("publishes the runtime roles and development calls with real source lines", async () => {
    expect(findTouchPoints("src/probe.ts", 'import * as sdk from "@firebase/ai";\nsdk.getGenerativeModel(app, { mode: sdk.InferenceMode.PREFER_ON_DEVICE });'))
      .toEqual([{ name: "getGenerativeModel", line: 2, mode: "PREFER_ON_DEVICE" }]);
    const points = await inventory();
    const table = renderTable(points, "https://example.com/ref/");
    for (const name of ["teacher", "localCoder", "demoCoder", "auditor", "writer", "deviceProbe", "DEV spike", "DEV demo generator"]) {
      expect(table).toContain(name);
    }
    for (const name of ["getAI", "getGenerativeModel", "generateContent", "generateContentStream", "availability", "initializeDeviceModel"]) {
      const calls = points.filter(point => point.name === name);
      expect(calls.length).toBeGreaterThan(0);
      for (const { file, line } of calls) {
        const source = (await readFile(file, "utf8")).split("\n")[line - 1];
        expect(source).toContain(name);
        expect(table).toContain(`https://example.com/ref/${file}#L${line}`);
      }
    }
    expect(renderTable(points)).toContain(defaultBase);
    expect(renderTable(points, "")).not.toContain(defaultBase);
  });

  it("updates only one ordered marker pair and normalizes line endings for checking", () => {
    const readme = "# Intro\r\n<!-- AI-CALLS:BEGIN -->\r\nold\r\n<!-- AI-CALLS:END -->\r\n## Next\r\n";
    const expected = readme.replace("old", "| new |");
    expect(updateReadme(readme, "| new |")).toBe(expected);
    expect(updateReadme(expected, "| new |")).toBe(expected);
    for (const invalid of ["no markers", readme + readme, "<!-- AI-CALLS:END -->\n<!-- AI-CALLS:BEGIN -->"]) {
      expect(() => updateReadme(invalid, "")).toThrow(/markers/);
    }
  });
});

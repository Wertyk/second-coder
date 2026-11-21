import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { generateRemoteConfigTemplate } from "../../scripts/gen-rc-template";
import { defaults } from "../../src/application/config/defaults";

it("keeps the checked-in Firebase template in sync with the app defaults", () => {
  const checkedIn = JSON.parse(readFileSync(new URL("../../firebase/remoteconfig.template.json", import.meta.url), "utf8"));
  const template = generateRemoteConfigTemplate();
  expect(checkedIn).toEqual(template);
  expect(Object.keys(template.parameters)).toEqual(Object.keys(defaults));
  expect(template.parameters).toMatchObject(
    Object.fromEntries(Object.entries(defaults).map(([key, value]) => [key, {
      defaultValue: { value: String(value) },
      valueType: typeof value === "boolean" ? "BOOLEAN" : typeof value === "number" ? "NUMBER" : "STRING",
      description: expect.stringMatching(/\S/),
    }])),
  );
});

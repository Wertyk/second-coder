import { describe, expect, it } from "vitest";
import { codebookHash } from "../../src/domain/codebook/hash";
import { applyCodebookEdit, validateCodebook } from "../../src/domain/codebook/editor";
import { collectRows, isOtherResponse } from "../../src/domain/dataset/importRows";
import { summarizeLedger } from "../../src/domain/ledger/ledger";
import { routingPolicy, routes } from "../../src/domain/privacy/routingPolicy";
import type { DataClass } from "../../src/domain/privacy/brands";
import { book, entry } from "../fakes/fixtures";

it("excludes stored hash and version from the fingerprint", async () => {
  expect(await codebookHash({ ...book, hash: "stored", version: 12 }, crypto.subtle))
    .toBe(await codebookHash(book, crypto.subtle));
});

it("edits immutably, repoints renamed codes and clears links to removed codes", () => {
  const renamed = applyCodebookEdit(book, { type: "rename", index: 1, id: "RENAMED" });
  expect(renamed.codes[0].exclude).toEqual([{ text: "Avoid", seeCode: "RENAMED" }]);
  const moved = applyCodebookEdit(renamed, { type: "move", index: 1, offset: -1 });
  const removed = applyCodebookEdit(moved, { type: "remove", index: 0 });
  expect(removed.codes[0].exclude).toEqual([{ text: "Avoid" }]);
  expect(book.codes[0].exclude[0].seeCode).toBe("BB");
  expect(validateCodebook(removed)).toContainEqual(expect.objectContaining({ code: "code-count" }));
});

it("reports typed validation issues for malformed IDs, links and required content", () => {
  const invalid = structuredClone(book);
  invalid.codes[0] = { ...invalid.codes[0], id: "OTHER", label: " ", definition: "", exclude: [{ text: "a", seeCode: "OTHER" }, { text: "b", seeCode: "MISSING" }] };
  invalid.codes[2].id = "B";
  invalid.codes[3].id = "BB";
  invalid.other.definition = "";
  expect(validateCodebook(invalid).map(issue => issue.code)).toEqual(expect.arrayContaining([
    "reserved-id", "duplicate-id", "invalid-id", "required", "invalid-link",
  ]));
});

it("collects row ordinals, skips blank responses and marks truncated values", () => {
  expect(collectRows([{ text: "first" }, { text: " " }, { text: "second" }], "text", 5)).toEqual({
    rows: [{ ordinal: 1, text: "first" }, { ordinal: 3, text: "secon", truncated: true }],
    counts: { imported: 2, skippedEmpty: 1, truncated: 1 },
  });
  expect(collectRows([{ text: "A😀B" }], "text", 3).rows[0]).toMatchObject({ text: "A😀", truncated: true });
});

it.each([["  N/A ", true], ["none", true], ["x?", true], ["--", true], ["too much work", false], ["éà", false]])(
  "applies the OTHER pre-filter to %j", (value, expected) => expect(isOtherResponse(value)).toBe(expected),
);

const allowed: Record<DataClass, (keyof typeof routes)[]> = {
  REAL: ["localCoder"],
  REAL_CONSENTED: ["auditor"],
  DEMO: ["localCoder", "demoCoder", "auditor"],
  SYNTHETIC: ["localCoder", "demoCoder", "teacher"],
  CODEBOOK: ["teacher"],
  AGGREGATE: ["writer"],
};
describe.each(Object.entries(allowed) as [DataClass, (keyof typeof routes)[]][])("%s inference routes", (dataClass, roles) => {
  it.each(Object.entries(routes) as [keyof typeof routes, (typeof routes)[keyof typeof routes]][])(
    "%s matches the policy", (instance, mode) => {
      const call = () => routingPolicy.assertRoute(dataClass, mode, instance);
      if (roles.includes(instance)) expect(call).not.toThrow();
      else expect(call).toThrow();
    },
  );
});

it("rejects an allowed role with a disallowed mode", () => {
  expect(() => routingPolicy.assertRoute("REAL", "prefer_on_device", "localCoder")).toThrow();
});

it("counts dispatched cloud targets by data class and preserves observed sources for diagnostics", () => {
  const summary = summarizeLedger([
    entry({ items: 8, inferenceSource: "in_cloud", status: "violation" }),
    entry({ items: 4, inferenceSource: null, status: "interrupted", mode: "only_in_cloud" }),
    entry({ items: 30, inferenceSource: null, status: "error", instance: "auditor", dataClass: "REAL_CONSENTED", mode: "only_in_cloud", attempts: 2 }),
    entry({ items: 9, inferenceSource: null, status: "blocked", instance: "auditor", dataClass: "REAL_CONSENTED", mode: "only_in_cloud", attempts: 0 }),
    entry({ items: 2, inferenceSource: "on_device" }),
    entry({ items: 5, inferenceSource: null, instance: "demoCoder", dataClass: "DEMO", mode: "prefer_on_device" }),
    entry({ items: 3, inferenceSource: "in_cloud", instance: "auditor", dataClass: "DEMO", mode: "only_in_cloud" }),
    entry({ items: 6, inferenceSource: null, dataClass: "SYNTHETIC", mode: "only_in_cloud" }),
    entry({ items: 7, inferenceSource: null, dataClass: "CODEBOOK", mode: "only_in_cloud" }),
  ]);
  expect(summary).toMatchObject({
    realRowsLeftDevice: 12, consentedRowsSent: 33, demoCodingRowsSent: 5, total: 9,
    rowsSentByDataClass: { REAL: 12, REAL_CONSENTED: 30, DEMO: 8, SYNTHETIC: 6, CODEBOOK: 7, AGGREGATE: 0 },
    bySource: { in_cloud: 2, on_device: 1, unknown: 6 },
  });
});

it("does not count a hybrid call that Nano answered on-device as sent to the cloud", () => {
  const summary = summarizeLedger([
    entry({ items: 5, inferenceSource: "on_device", dataClass: "DEMO", mode: "prefer_on_device", attempts: 1 }),
    entry({ items: 3, inferenceSource: "in_cloud", dataClass: "DEMO", mode: "prefer_on_device", attempts: 1 }),
    entry({ items: 4, inferenceSource: null, dataClass: "DEMO", mode: "prefer_on_device", attempts: 1, status: "error" }),
  ]);
  expect(summary.rowsSentByDataClass.DEMO).toBe(7);
});

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { agreementMetrics, landisKoch } from "../../src/domain/reliability/kappa";

const golden = JSON.parse(readFileSync("tests/fixtures/kappa-golden.json", "utf8")) as {
  sources: Record<string, string>;
  cases: (ReturnType<typeof agreementMetrics> & { name: string; a: string[]; b: string[] })[];
};

function compare(actual: number | null, expected: number | null) {
  if (expected === null) expect(actual).toBeNull();
  else expect(Math.abs(actual! - expected)).toBeLessThanOrEqual(1e-9);
  if (expected !== null) expect(typeof actual).toBe("number");
}

it("checks that the sklearn golden fixture matches its generator and locked toolchain", () => {
  expect(Object.keys(golden.sources)).toEqual(["make_kappa_golden.py", "pyproject.toml", ".python-version", "uv.lock"]);
  for (const [name, checksum] of Object.entries(golden.sources)) {
    expect(createHash("sha256").update(readFileSync(`analysis/${name}`)).digest("hex"), name).toBe(checksum);
  }
});

it.each(golden.cases)("matches sklearn and the Cohen interval for $name to 1e-9", expected => {
  const actual = agreementMetrics(expected.a, expected.b, expected.confusion.labels);
  expect(actual.n).toBe(expected.n);
  expect(actual.confusion).toEqual(expected.confusion);
  for (const metric of ["po", "pe", "kappa", "se", "ciLow", "ciHigh"] as const) {
    compare(actual.overall[metric], expected.overall[metric]);
  }
  for (const [code, metrics] of Object.entries(expected.perCode)) {
    const observed = actual.perCode[code];
    for (const field of ["n", "posA", "posB", "flag", "flags"] as const) expect(observed[field]).toEqual(metrics[field]);
    for (const field of ["po", "pe", "kappa", "se", "ciLow", "ciHigh"] as const) compare(observed[field], metrics[field]);
  }
  compare(actual.macroKappa, expected.macroKappa);
});

it("assigns Landis–Koch bands using κ rounded to two decimals", () => {
  expect([-0.005, -0.004, 0.204, 0.205, 0.404, 0.405, 0.604, 0.605, 0.804, 0.805, 1, null].map(landisKoch))
    .toEqual(["poor", "slight", "slight", "fair", "fair", "moderate", "moderate", "substantial",
      "substantial", "almost perfect", "almost perfect", "undefined"]);
});

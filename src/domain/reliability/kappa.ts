type Judgment = string | number;

function checkLengths(a: readonly Judgment[], b: readonly Judgment[]): void {
  if (a.length !== b.length) throw new RangeError("Judgment vectors must have equal lengths.");
}

export function accuracy(a: readonly Judgment[], b: readonly Judgment[]): number | null {
  checkLengths(a, b);
  return a.length === 0 ? null : a.filter((label, i) => label === b[i]).length / a.length;
}

export function confusionMatrix<T extends Judgment>(a: readonly T[], b: readonly T[], order?: readonly T[]) {
  checkLengths(a, b);
  const labels = order ? [...order] : [...new Set([...a, ...b])].sort();
  const indices = new Map(labels.map((label, index) => [label, index]));
  const matrix = labels.map(() => labels.map(() => 0));
  for (const [i, label] of a.entries()) {
    const row = indices.get(label);
    const col = indices.get(b[i]);
    if (row === undefined || col === undefined) throw new RangeError("Judgment is outside the supplied labels.");
    matrix[row][col]++;
  }
  return { labels, matrix };
}

export function cohenKappa(a: readonly Judgment[], b: readonly Judgment[]) {
  const { matrix } = confusionMatrix(a, b);
  if (!a.length) return { po: null, pe: null, kappa: null };

  let agreeing = 0;
  let expectedPairs = 0;
  for (const [i, row] of matrix.entries()) {
    const totalA = row.reduce((sum, count) => sum + count, 0);
    const totalB = matrix.reduce((sum, counts) => sum + counts[i], 0);
    agreeing += row[i];
    expectedPairs += totalA * totalB;
  }
  const po = agreeing / a.length;
  const pe = expectedPairs / a.length ** 2;
  return { po, pe, kappa: pe === 1 ? null : (po - pe) / (1 - pe) };
}

export function roundKappa(kappa: number) {
  return Math.sign(kappa) * Math.round(Math.abs(kappa) * 100) / 100;
}

export function landisKoch(kappa: number | null) {
  if (kappa === null) return "undefined";
  const rounded = roundKappa(kappa);
  if (rounded < 0) return "poor";
  if (rounded <= 0.2) return "slight";
  if (rounded <= 0.4) return "fair";
  if (rounded <= 0.6) return "moderate";
  if (rounded <= 0.8) return "substantial";
  return "almost perfect";
}

function withInterval(result: ReturnType<typeof cohenKappa>, n: number) {
  const { po, pe, kappa } = result;
  const se = kappa === null || po === null || pe === null ? null : Math.sqrt(po * (1 - po) / (n * (1 - pe) ** 2));
  return {
    ...result, se,
    ciLow: kappa === null || se === null ? null : Math.max(-1, kappa - 1.96 * se),
    ciHigh: kappa === null || se === null ? null : Math.min(1, kappa + 1.96 * se),
    band: landisKoch(kappa),
  };
}

type CodeFlag = "absent" | "no_gold_instances" | "never_predicted" | "unstable";

export function agreementMetrics(a: readonly string[], b: readonly string[], labels: readonly string[]) {
  const n = a.length;
  const confusion = confusionMatrix(a, b, labels);
  const overall = withInterval(cohenKappa(a, b), n);
  const perCode = Object.fromEntries(labels.map(code => {
    const binaryA = a.map(label => Number(label === code));
    const binaryB = b.map(label => Number(label === code));
    const posA = binaryA.filter(Boolean).length;
    const posB = binaryB.filter(Boolean).length;
    const flags: CodeFlag[] = [];
    if (!posA && !posB) flags.push("absent");
    else if (!posB) flags.push("no_gold_instances");
    else if (!posA) flags.push("never_predicted");
    if (posB < 5) flags.push("unstable");
    return [code, { n, posA, posB, ...withInterval(cohenKappa(binaryA, binaryB), n), flag: flags.at(0) ?? null, flags }] as const;
  }));
  const eligible = Object.values(perCode).flatMap(({ kappa, posB }) => posB >= 5 && kappa !== null ? [kappa] : []);
  const macroKappa = eligible.length ? eligible.reduce((sum, kappa) => sum + kappa, 0) / eligible.length : null;
  return { n, overall, perCode, macroKappa, confusion };
}

export function goldSampleSize(halfWidth: number, po: number, pe: number) {
  if (halfWidth <= 0 || pe === 1) return null;
  return Math.ceil(1.96 ** 2 * po * (1 - po) / (halfWidth ** 2 * (1 - pe) ** 2));
}

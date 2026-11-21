import { CONFIDENCES, INVALID_CODE, type Confidence, type SyntheticExample, type SyntheticKind } from "../codebook/types";
import { cohenKappa } from "../reliability/kappa";
import type { ParsedAnswer } from "./prompting/output";

interface Counts { n: number; correct: number }
interface AccuracyBlock extends Counts { acc: number | null }
export type Calibration = Record<Confidence, AccuracyBlock>;
export interface ConfusionPair { gold: string; pred: string; count: number }
export interface WeakCode { code: string; reasons: string[] }
export interface ValidationWatchlistEntry { code: string; support: number }
export interface RoutingThreshold { levels: Confidence[]; pooledAcc: number | null; coverage: number }

/** Minimum held-out examples required for a confidence level to qualify for auto-acceptance. */
export const MIN_LEVEL_SUPPORT = 3;

function withAccuracy({ n, correct }: Counts): AccuracyBlock {
  return { n, correct, acc: n ? correct / n : null };
}

export function preflightMetrics(rows: readonly SyntheticExample[], predictions: readonly ParsedAnswer[], codes: readonly string[]) {
  const byId = new Map(predictions.map(answer => [answer.rowId, answer]));
  const gold = rows.map(row => row.code);
  const labels = [...codes, INVALID_CODE];
  const predicted = rows.map(row => {
    const code = byId.get(row.id)?.code;
    return code && codes.includes(code) ? code : INVALID_CODE;
  });
  const indices = new Map(labels.map((label, i) => [label, i]));
  const matrix = labels.map(() => labels.map(() => 0));
  const calibration = { high: { n: 0, correct: 0 }, medium: { n: 0, correct: 0 }, low: { n: 0, correct: 0 } };
  const kinds = new Map<SyntheticKind, Counts>();
  let correct = 0;
  let invalid = 0;
  for (const [i, row] of rows.entries()) {
    const pred = predicted[i];
    matrix[indices.get(row.code)!][indices.get(pred)!]++;
    const match = Number(pred === row.code);
    correct += match;
    const kind = kinds.get(row.kind) ?? { n: 0, correct: 0 };
    kind.n++;
    kind.correct += match;
    kinds.set(row.kind, kind);
    const level = byId.get(row.id)?.confidence;
    if (pred === INVALID_CODE) invalid++;
    else if (level) {
      calibration[level].n++;
      calibration[level].correct += match;
    }
  }

  const perCode = Object.fromEntries(codes.map((code, index) => {
    const support = matrix[index].reduce((a, b) => a + b, 0);
    const positives = matrix.reduce((sum, line) => sum + line[index], 0);
    const tp = matrix[index][index];
    return [code, {
      p: positives ? tp / positives : 0,
      r: support ? tp / support : 0,
      f1: support + positives ? 2 * tp / (support + positives) : 0,
      support,
      kappa: cohenKappa(gold.map(label => Number(label === code)), predicted.map(label => Number(label === code))).kappa,
      flag: !support ? (positives ? "no_gold_instances" : "absent") : !positives ? "never_predicted" : null,
      unstable: support > 0 && support < 5,
    }];
  }));
  const confusions = matrix.flatMap((line, i) => line.flatMap((count, j) =>
    i !== j && count ? [{ gold: labels[i], pred: labels[j], count }] : []))
    .sort((a, b) => b.count - a.count);
  return {
    n: rows.length, correct, accuracy: withAccuracy({ n: rows.length, correct }).acc, invalid,
    kappa: cohenKappa(gold, predicted).kappa,
    macroF1: codes.length ? codes.reduce((sum, code) => sum + perCode[code].f1, 0) / codes.length : null,
    labels, matrix, confusions, perCode,
    byKind: Object.fromEntries([...kinds].map(([kind, counts]) => [kind, withAccuracy(counts)])) as Partial<Record<SyntheticKind, AccuracyBlock>>,
    calibration: { high: withAccuracy(calibration.high), medium: withAccuracy(calibration.medium), low: withAccuracy(calibration.low) },
  };
}

export type PreflightMetrics = ReturnType<typeof preflightMetrics>;

export function weakCodes(metrics: PreflightMetrics, minRecall: number): WeakCode[] {
  return metrics.labels.flatMap(code => {
    const result = metrics.perCode[code];
    if (!result) return [];
    const reasons = metrics.confusions.filter(pair => pair.gold === code && pair.count >= 2)
      .map(pair => `${pair.count} confused with ${pair.pred}`);
    if (result.support && result.r < minRecall) reasons.unshift(`Train recall ${(result.r * 100).toFixed(1)}% below ${minRecall * 100}%`);
    return reasons.length ? [{ code, reasons }] : [];
  });
}

export function validationWatchlist(metrics: PreflightMetrics, minRecall: number): ValidationWatchlistEntry[] {
  return Object.entries(metrics.perCode).flatMap(([code, { r, support }]) =>
    support > 0 && r < minRecall ? [{ code, support }] : []);
}

export function routingThreshold(calibration: Calibration, total: number, minAccuracy: number): RoutingThreshold {
  const levels: Confidence[] = [];
  let n = 0;
  let correct = 0;
  for (const level of CONFIDENCES) {
    const result = calibration[level];
    if (result.n < MIN_LEVEL_SUPPORT || result.acc === null || result.acc < minAccuracy) break;
    levels.push(level);
    n += result.n;
    correct += result.correct;
  }
  return { levels, pooledAcc: n ? correct / n : null, coverage: total ? n / total : 0 };
}

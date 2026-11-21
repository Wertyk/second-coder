import type { CompletedBatch } from "../../application/ports/codingRun";

export function scalePosition(value: number, min: number, max: number) {
  return 100 * Math.max(0, Math.min(1, (value - min) / (max - min)));
}

export const kappaPosition = (value: number) => scalePosition(value, -1, 1);

export const LANDIS_KOCH_BANDS = [
  { name: "Slight", end: 0.2 }, { name: "Fair", end: 0.4 },
  { name: "Moderate", end: 0.6 }, { name: "Substantial", end: 0.8 }, { name: "Almost perfect", end: 1 },
] as const;

type KappaBounds = { kappa: number | null; ciLow: number | null; ciHigh: number | null };

export function kappaForestScale(estimates: readonly Pick<KappaBounds, "kappa" | "ciLow">[], minimum: number) {
  const bounds = estimates.flatMap(({ kappa, ciLow }) => kappa === null || ciLow === null ? [] : [ciLow]);
  const lowest = Math.min(minimum, ...bounds);
  const min = Math.max(-1, Math.floor(lowest * 10 - 0.5) / 10);
  return { min, ticks: [min, (min + 1) / 2, 1] };
}

export function kappaTrack({ kappa, ciLow, ciHigh }: KappaBounds, min: number, max: number) {
  const position = (value: number) => scalePosition(value, min, max);
  return {
    point: kappa === null || kappa < min || kappa > max ? null : position(kappa),
    interval: ciLow === null || ciHigh === null || ciLow > max || ciHigh < min
      ? null : { low: position(ciLow), high: position(ciHigh) },
  };
}

export function accuracyScale(values: readonly { accuracy: number | null }[], target: number) {
  const measured = values.flatMap(({ accuracy }) => accuracy === null ? [] : [accuracy]);
  const lowest = measured.length ? Math.min(target, ...measured) : 0;
  const min = Math.max(0, Math.floor((lowest - 0.05) * 10) / 10);
  const step = (1 - min) / 4;
  return { min, ticks: Array.from({ length: 5 }, (_, index) => Number((min + index * step).toFixed(3))) };
}

export function accuracyGeometry(
  values: readonly { accuracy: number | null; accepted: boolean }[],
  target: number,
  { left, right, top, bottom, min = 0 }: { left: number; right: number; top: number; bottom: number; min?: number },
) {
  const x = (index: number) => values.length === 1 ? (left + right) / 2 : left + (right - left) * index / (values.length - 1);
  const y = (value: number) => bottom - (bottom - top) * scalePosition(value, min, 1) / 100;
  const points = values.flatMap(({ accuracy, accepted }, index) => accuracy === null ? [] : [{
    index, accepted, y: y(accuracy), x: x(index),
  }]);
  const segments: string[] = [];
  let best: (typeof points)[number] | undefined;
  for (const point of points) {
    if (!point.accepted || (best && point.y >= best.y)) continue;
    if (best) segments.push(`${point.x},${best.y}`);
    segments.push(`${point.x},${point.y}`);
    best = point;
  }
  if (best && best.index < values.length - 1) segments.push(`${x(values.length - 1)},${best.y}`);
  return { points, targetY: y(target), acceptedLine: segments.join(" ") };
}

export type BatchCell = "pending" | "device" | "cloud" | "mixed" | "rule" | "unknown";

function batchState(batch: Pick<CompletedBatch, "sources"> | undefined): BatchCell {
  if (!batch) return "pending";
  const device = batch.sources.includes("on_device");
  const cloud = batch.sources.includes("in_cloud");
  if (device && cloud) return "mixed";
  if (device) return "device";
  if (cloud) return "cloud";
  return batch.sources.includes("rule") ? "rule" : "unknown";
}

export function batchGrid(planned: number, completed: readonly Pick<CompletedBatch, "sources">[]) {
  return Array.from({ length: planned }, (_, index) => batchState(completed[index]));
}

export function codingTagline(cells: readonly BatchCell[], guardedRunning: boolean, standIn: boolean) {
  if (standIn || cells.includes("cloud") || cells.includes("mixed")) {
    return "Demo answers go to the cloud stand-in. Real answers never do.";
  }
  if (guardedRunning || (cells.includes("device") && !cells.includes("unknown") && !cells.includes("pending"))) {
    return "Coded on this device. Even with the Wi-Fi off.";
  }
  return "Track coding progress and review flagged answers.";
}

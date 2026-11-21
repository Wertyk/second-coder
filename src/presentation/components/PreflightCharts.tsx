import { Cloud, Cpu } from "lucide-react";
import type { PreflightIteration } from "../../domain/compile/report";
import { accuracyGeometry, accuracyScale, kappaPosition, scalePosition } from "../lib/fieldCharts";
import { Badge } from "./ui/badge";

const percentage = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 1 });
export const percent = (value: number | null | undefined) => value == null ? "—" : percentage.format(value);

export function AccuracyCurve({ iterations, target }: { iterations: readonly PreflightIteration[]; target: number }) {
  const values = iterations.map(({ val, accepted }) => ({ accuracy: val.accuracy, accepted }));
  const { min, ticks } = accuracyScale(values, target);
  const columns = Math.max(1, iterations.length);
  const halfColumn = 50 / columns;
  const plot = accuracyGeometry(values, target, { left: halfColumn, right: 100 - halfColumn, top: 0, bottom: 100, min });
  const versions = iterations.map(({ prompt, val, accepted }, index) => ({
    id: prompt.id, label: `v${prompt.version}`, accuracy: val.accuracy, correct: val.correct, total: val.n,
    status: accepted ? (index === 0 ? "baseline" : "accepted") : "rejected",
  }));
  const details = versions.map(({ label, status, accuracy, correct, total }) =>
    `${label} ${status} at ${accuracy === null ? "unavailable accuracy" : percent(accuracy)}, ${correct} of ${total} correct`);
  const grid = ticks.map(tick => ({ tick, y: 100 - scalePosition(tick, min, 1) }));
  return <figure className="grid gap-2 rounded-xl border border-border bg-surface p-3 sm:p-4">
    <figcaption className="font-display font-semibold">Validation accuracy by prompt version</figcaption>
    <div role="img" className="ml-15 space-y-2 pt-2"
      aria-label={`Validation accuracy by prompt version is ${details.join("; ")}. The solid line shows the best accepted accuracy so far. The current configured target is ${percent(target)}.`}>
      <div className="relative h-36">
        <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible">
          {grid.map(({ tick, y }) => <line key={tick} x1="0" x2="100" y1={y} y2={y} vectorEffect="non-scaling-stroke" className="stroke-border" />)}
          <line x1="0" x2="100" y1={plot.targetY} y2={plot.targetY} strokeDasharray="6 6" vectorEffect="non-scaling-stroke" className="stroke-device/45" />
          <polyline points={plot.acceptedLine} fill="none" strokeWidth="2.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" className="stroke-device" />
        </svg>
        {grid.map(({ tick, y }) => <span key={tick} aria-hidden="true"
          className="absolute right-full mr-2 -translate-y-1/2 font-mono text-xs whitespace-nowrap text-tertiary"
          style={{ top: `${y}%` }}>{percent(tick)}</span>)}
        {plot.points.map(({ index, x, y, accepted }) => <span key={index} aria-hidden="true"
          className={`absolute size-3 -translate-1/2 rounded-full border-2 ${accepted ? "border-device bg-device" : "border-synthetic bg-surface"}`}
          style={{ left: `${x}%`, top: `${y}%` }} />)}
      </div>
      <div aria-hidden="true" className="grid text-center font-display text-sm font-semibold text-muted-foreground"
        style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {versions.map(({ id, label }) => <span key={id}>{label}</span>)}
      </div>
    </div>
    <div className="space-y-1 text-xs">
      <ul className="flex flex-wrap gap-x-4 gap-y-1">
        {versions.map(({ id, label, accuracy, correct, total, status }) => <li key={id}
          className={status === "rejected" ? "text-synthetic-foreground" : "text-muted-foreground"}>
          <strong className="font-display text-sm">{label}</strong> · {percent(accuracy)} · {correct}/{total} · {status}
        </li>)}
      </ul>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-device">
        <span>● Best accepted accuracy</span>
        <span>┄ Current configured target {percent(target)}</span>
      </div>
    </div>
  </figure>;
}

export function KappaDumbbell({ before, after }: { before: number | null; after: number | null }) {
  const start = before === null ? null : 6 + 0.88 * kappaPosition(before);
  const end = after === null ? null : 6 + 0.88 * kappaPosition(after);
  return <div className="grid min-w-25 gap-1 font-mono text-xs">
    <span>{before?.toFixed(2) ?? "—"} → {after?.toFixed(2) ?? "—"}</span>
    <svg aria-hidden="true" viewBox="0 0 100 14" className="w-25">
      <line x1="6" x2="94" y1="7" y2="7" className="stroke-border" />
      {start !== null && end !== null && <line x1={start} x2={end} y1="7" y2="7" className="stroke-device" />}
      {end !== null && <circle cx={end} cy="7" r="4.5" className="fill-device" />}
      {start !== null && <circle cx={start} cy="7" r="2" className="fill-card stroke-muted-foreground" />}
    </svg>
  </div>;
}

const loop = [
  { title: "Teacher writes stress tests", detail: "Train and validation use separate requests.", cloud: true },
  { title: "Nano codes the stress answers", detail: "The cloud stand-in can code the synthetic set when Nano is unavailable.", cloud: false, standIn: true },
  { title: "Summarise training errors", detail: "Weak codes and examples are selected on this device from training only.", cloud: false },
  { title: "Teacher rewrites weak codes", detail: "The teacher sees training evidence and the previous-attempt rejection bit.", cloud: true },
];

export function PreflightLoop() {
  return <ol aria-label="The pre-flight loop" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
    {loop.map(({ title, detail, cloud, standIn }, index) => {
      const Icon = cloud ? Cloud : Cpu;
      return <li key={title} className={`grid content-start gap-2 rounded-xl border p-3 ${cloud ? "cloud-panel" : "device-panel"}`}>
        <div className="flex items-center justify-between gap-2">
          <Icon size={20} aria-hidden />
          <div className="flex flex-wrap justify-end gap-1">
            <Badge variant={cloud ? "cloud" : "device"}>{cloud ? "Cloud" : standIn ? "Nano" : "This device"}</Badge>
            {standIn && <Badge variant="cloud">Stand-in</Badge>}
          </div>
        </div>
        <p className="font-display font-semibold">{index + 1}. {title}</p>
        <p className="text-xs leading-relaxed text-foreground">{detail}</p>
      </li>;
    })}
  </ol>;
}

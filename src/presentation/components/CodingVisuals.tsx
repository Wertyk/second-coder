import type { CodingSnapshot } from "../../application/usecases/runCodingJob";
import type { BatchCell } from "../lib/fieldCharts";
import { scalePosition } from "../lib/fieldCharts";

const labels = {
  device: "On-device", cloud: "In-cloud", mixed: "Mixed sources", rule: "Local rule",
  unknown: "Unknown source", pending: "Pending",
} satisfies Record<BatchCell, string>;
const marks = { device: "✓", cloud: "◇", mixed: "◐", rule: "·", unknown: "?", pending: "" };
const styles: Record<BatchCell, string> = {
  device: "device-panel", cloud: "border-cloud bg-surface text-cloud", mixed: "cloud-panel",
  rule: "border-border bg-muted text-foreground", unknown: "synthetic-panel",
  pending: "border-dashed border-input bg-surface",
};

export function CodingVisuals({ snapshot, cells }: { snapshot: CodingSnapshot; cells: readonly BatchCell[] }) {
  const { coded, rows, rate, coverage, queue, reviewedCount, run } = snapshot;
  const value = rows.length ? scalePosition(coded, 0, rows.length) : 0;
  const counts = Object.keys(labels).map(key => {
    const state = key as BatchCell;
    return { state, count: cells.filter(cell => cell === state).length };
  });
  const summary = counts.map(({ state, count }) => `${count} ${labels[state].toLowerCase()}`).join(", ");
  const cloudCount = run?.batches.filter(batch => batch.sources.includes("in_cloud")).length ?? 0;
  const stats = [
    { name: "Coding rate", value: `${rate.toFixed(2)} rows/s`, color: "text-foreground" },
    { name: "Auto-accepted", value: `${(coverage * 100).toFixed(1)}%`, color: "text-device" },
    { name: "Routed to review", value: (queue.length + reviewedCount).toLocaleString(), color: "text-synthetic-foreground" },
    { name: "Cloud-coded batches", value: cloudCount.toLocaleString(), color: "text-cloud" },
  ];
  return <div className="grid items-start gap-4 xl:grid-cols-[11rem_minmax(0,1fr)]">
    <div className="relative mx-auto grid w-full max-w-44 place-items-center">
      <svg role="img" aria-label={`Coding progress is ${coded} of ${rows.length} rows.`} viewBox="0 0 120 120" className="w-full">
        <circle cx="60" cy="60" r="51" fill="none" strokeWidth="7" className="stroke-border" />
        {value > 0 && <circle cx="60" cy="60" r="51" fill="none" strokeWidth="7" pathLength="100"
          strokeDasharray={`${value} 100`} strokeLinecap="round" transform="rotate(-90 60 60)" className="stroke-device" />}
      </svg>
      <div aria-hidden="true" className="absolute inset-6 flex flex-col items-center justify-center text-center">
        <span className="font-display text-3xl font-bold text-device">{coded.toLocaleString()}</span>
        <span className="text-xs text-muted-foreground">of {rows.length.toLocaleString()} rows</span>
      </div>
    </div>
    <div className="min-w-0 space-y-4">
      <dl className="grid grid-cols-2 gap-2 xl:grid-cols-4">
        {stats.map(({ name, value, color }) => <div key={name} className="space-y-2 rounded-xl border border-border bg-surface p-3">
          <dt className="text-xs text-muted-foreground">{name}</dt>
          <dd className={`font-display text-xl font-semibold tabular-nums ${color}`}>{value}</dd>
        </div>)}
      </dl>
      {cells.length > 0 && <figure className="space-y-2 rounded-xl border border-border bg-surface p-3">
        <figcaption className="text-sm font-semibold">Batch grid · {run?.batches.length} / {cells.length} completed</figcaption>
        <div role="img" aria-label={`Batch grid has ${cells.length} planned batches: ${summary}.`}
          className="grid grid-cols-[repeat(auto-fill,minmax(1.25rem,1fr))] gap-1">
          {cells.map((state, index) => <span key={index} title={`Batch ${index + 1} · ${labels[state]}`} aria-hidden="true"
            className={`grid h-5 place-items-center rounded-sm border font-mono text-xs ${styles[state]}`}>{marks[state]}</span>)}
        </div>
        <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-tertiary">
          {counts.filter(item => item.count > 0).map(({ state, count }) => <li key={state}>{marks[state]} {labels[state]} · {count}</li>)}
        </ul>
      </figure>}
    </div>
  </div>;
}

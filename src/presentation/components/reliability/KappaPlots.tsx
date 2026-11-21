import { Award } from "lucide-react";
import type { ComponentProps } from "react";
import { kappaForestScale, kappaTrack, LANDIS_KOCH_BANDS, scalePosition } from "../../lib/fieldCharts";

type Estimate = { kappa: number | null; ciLow: number | null; ciHigh: number | null; band: string };

const show = (value: number) => value.toFixed(2);

function TrackEstimate({ estimate, min, max = 1, showPoint = true }: {
  estimate: Estimate; min: number; max?: number; showPoint?: boolean;
}) {
  const { point, interval } = kappaTrack(estimate, min, max);
  return <>
    {interval && <span className="absolute top-1/2 h-2 -translate-y-1/2 rounded-full border border-device bg-device/25"
      style={{ left: `${interval.low}%`, width: `${interval.high - interval.low}%` }} />}
    {showPoint && point !== null && <span className="absolute top-1/2 size-2.5 -translate-1/2 rounded-full border border-background bg-device"
      style={{ left: `${point}%` }} />}
  </>;
}

function description({ kappa, ciLow, ciHigh }: Estimate) {
  if (kappa === null) return "κ is undefined";
  return `κ is ${show(kappa)}${ciLow === null || ciHigh === null ? "" : ` with a 95% confidence interval from ${show(ciLow)} to ${show(ciHigh)}`}`;
}

const bandStyles = [
  "bg-device/10", "bg-device/15", "bg-device/20", "bg-device/25", "bg-device/35",
];

export function KappaScale({ estimate }: { estimate: Estimate }) {
  return <section className="grid gap-3 rounded-xl border border-border bg-surface p-3 sm:p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-display font-semibold">Landis &amp; Koch scale</h3>
      <span className="device-panel inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-semibold capitalize">
        <Award size={16} aria-hidden /> {estimate.kappa === null ? "Band undefined" : estimate.band}
      </span>
    </div>
    <div role="img" aria-label={`Frozen agreement on the Landis and Koch scale: ${description(estimate)}. The band is ${estimate.band}. The scale runs from 0 to 1 with a separate cap for negative κ.`}
      className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-1 gap-y-1 px-1.5">
      <div className="relative h-6 rounded-l-md bg-danger/20">
        <TrackEstimate estimate={estimate} min={-1} max={0} showPoint={estimate.kappa !== 0} />
      </div>
      <div className="relative grid h-6 grid-cols-5 gap-0.5 rounded-r-md">
        {LANDIS_KOCH_BANDS.map(({ name }, index) => <span key={name} className={bandStyles[index]} />)}
        <TrackEstimate estimate={estimate} min={0} />
      </div>
      <span className="px-1 font-mono text-xs text-danger">&lt; 0 Poor</span>
      <div className="flex justify-between font-mono text-xs text-tertiary">
        <span>0</span><span>1</span>
      </div>
    </div>
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {LANDIS_KOCH_BANDS.map(({ name, end }, index) => <li key={name} className="flex items-center gap-1.5">
        <span className={`size-2.5 rounded-sm border border-input ${bandStyles[index]}`} aria-hidden="true" />
        {name} <span className="font-mono">≤ {end.toFixed(1)}</span>
      </li>)}
    </ul>
  </section>;
}

export function KappaForest({ estimates, minimum, ...props }: {
  estimates: Readonly<Record<string, Estimate>>; minimum: number;
} & Pick<ComponentProps<"figure">, "className">) {
  const rows = Object.entries(estimates).filter(([, estimate]) => estimate.kappa !== null);
  const { min, ticks } = kappaForestScale(rows.map(([, estimate]) => estimate), minimum);
  const threshold = scalePosition(minimum, min, 1);
  const details = rows.length ? rows.map(([code, estimate]) => `For ${code}, ${description(estimate)}.`).join(" ")
    : "There are no defined per-code κ values to plot.";
  return <figure {...props}>
    <figcaption className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="font-display text-lg font-semibold">Per-code agreement</h3>
      <span className="text-xs text-danger">┆ Minimum acceptable κ {show(minimum)}</span>
    </figcaption>
    <div role="img" aria-label={`Per-code κ forest plot. The configured minimum acceptable κ is ${show(minimum)}. The axis runs from ${show(min)} to 1.00. ${details}`}
      className="grid grid-cols-[minmax(5rem,0.38fr)_minmax(0,1fr)] gap-x-3">
      {!rows.length && <p className="col-span-2 text-sm text-muted-foreground">{details}</p>}
      {rows.map(([code, estimate]) => <div key={code} className="contents">
        <span className="border-b border-hairline py-2 font-mono text-xs">{code}</span>
        <div className="relative mr-1.5 border-b border-hairline">
          <span className="absolute inset-y-0 border-l border-dashed border-danger/70" style={{ left: `${threshold}%` }} />
          <TrackEstimate estimate={estimate} min={min} />
        </div>
      </div>)}
      <div />
      <div aria-hidden="true" className="relative mr-1.5 grid grid-cols-3 border-t border-border pt-1 font-mono text-xs text-tertiary">
        <div className="absolute inset-x-0 top-0 flex justify-between">
          {ticks.map(tick => <span key={tick} className="h-1 border-l border-tertiary" />)}
        </div>
        {ticks.map((tick, index) => <span key={tick} className={["text-left", "text-center", "text-right"][index]}>{show(tick)}</span>)}
      </div>
    </div>
  </figure>;
}

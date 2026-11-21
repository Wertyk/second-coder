import { CheckCircle2 } from "lucide-react";
import type { ReactNode } from "react";
import { CONFIDENCES, type CompiledSpec, type SyntheticKind } from "../../domain/codebook/types";
import type { CompileReport } from "../../domain/compile/report";
import { AccuracyCurve, KappaDumbbell, percent } from "./PreflightCharts";
import { InferenceBadge } from "./InferenceBadge";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader } from "./ui/card";

const watchlistFlag = (support: number) => `Below target on the held-out check (n = ${support}). Rewrites use training results.`;
const kinds: Record<SyntheticKind, string> = {
  typical: "Typical", hard_positive: "Hard positive", boundary: "Boundary",
  vague: "Vague", off_topic: "Off-topic", no_factor: "No factor", multi_factor: "Multiple factors",
};

function ResultTable({ label, headers, children }: { label: string; headers: string[]; children: ReactNode }) {
  return <div className="table-wrap" tabIndex={0} role="region" aria-label={label}>
    <table className="data-table" aria-label={label}>
      <thead><tr>{headers.map(header => <th key={header} scope="col">{header}</th>)}</tr></thead>
      <tbody>{children}</tbody>
    </table>
  </div>;
}

const diffFields = [
  ["definition", "Definition"], ["includeCues", "Include cues"], ["excludeCues", "Exclude cues"],
] as const;

function CodeDiff({ before, after }: { before: CompiledSpec["codes"][number]; after: CompiledSpec["codes"][number] }) {
  return <details className="rounded-lg border p-3 text-sm">
    <summary className="cursor-pointer font-medium">Show changes to {before.id}</summary>
    <dl className="mt-3 grid gap-2">
      {diffFields.map(([key, title]) => {
        const oldText = [before[key]].flat().join("\n");
        const newText = [after[key]].flat().join("\n");
        if (oldText === newText) return null;
        return <div key={key}>
          <dt className="font-semibold">{title}</dt>
          <dd className="grid gap-1 whitespace-pre-wrap sm:grid-cols-2">
            <del className="rounded bg-danger-surface p-2 text-danger">{oldText || "Empty"}</del>
            <ins className="rounded bg-device-surface p-2 text-device">{newText || "Empty"}</ins>
          </dd>
        </div>;
      })}
    </dl>
  </details>;
}

const outcome: Record<CompileReport["stopReason"], string> = {
  PASSED_PREFLIGHT: "Passed pre-flight",
  TARGET: "Pre-flight target reached",
  PLATEAU: "Rewrites stopped improving",
  MAX_ITERS: "Pre-flight complete",
  CLOUD_ERROR: "Rewrite unavailable · best version kept",
};

export function PreflightResults({ report, target, activeId, activating, activate, next }: {
  report: CompileReport; target: number; activeId?: string | null; activating?: boolean; activate?(): void; next?: ReactNode;
}) {
  const before = report.iterations[0];
  const selected = report.iterations.find(item => item.prompt.version === report.selectedVersion) ?? before;
  const active = activeId === selected.prompt.id;
  const { levels, coverage, pooledAcc } = report.threshold;
  const threshold = ["None · all rows go to human review", "High confidence only", "High and medium confidence", "All confidence levels"][levels.length];
  const codeChanges = before.prompt.spec.codes.map(code => ({
    before: code, after: selected.prompt.spec.codes.find(item => item.id === code.id) ?? code,
  }));
  const changed = codeChanges.filter(({ before, after }) =>
    diffFields.some(([key]) => JSON.stringify(before[key]) !== JSON.stringify(after[key])));
  const isStandIn = report.deviceSource !== "on_device";
  const watchlist = new Map(report.validationWatchlist.map(({ code, support }) => [code, support]));
  const trainingPassed = selected.weak.length === 0;
  const passed = trainingPassed && watchlist.size === 0;
  const headline = report.budgetOverage !== undefined
    ? "Rewrite exceeded the prompt budget"
    : trainingPassed && !passed
    ? `No weak codes in training · ${watchlist.size} ${watchlist.size === 1 ? "code" : "codes"} below target on the held-out check`
    : outcome[passed ? "PASSED_PREFLIGHT" : report.stopReason];

  return <section className="grid gap-5" aria-label="Pre-flight report">
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <InferenceBadge source={isStandIn ? "in_cloud" : "on_device"} standIn={isStandIn} />
          {report.deviceSource === "mixed" && <InferenceBadge source="on_device" />}
        </div>
        <h2 className="flex items-center gap-2 text-xl font-semibold">
          {passed && <CheckCircle2 className="size-5 text-primary" aria-hidden />}
          {headline}
        </h2>
        <p className="text-sm text-muted-foreground">
          {report.syntheticCount} synthetic answers · {selected.val.n} held out for validation · Recommended prompt v{selected.prompt.version}
        </p>
        <div className="grid gap-2">
          <p className="text-sm text-muted-foreground">Validation accuracy · baseline → selected</p>
          <p className="metric-value text-device">{percent(before.val.accuracy)} → {percent(selected.val.accuracy)}</p>
        </div>
        {report.budgetOverage !== undefined && <p className="text-sm text-muted-foreground">
          The repaired rewrite was still over budget by {report.budgetOverage} estimated tokens. The best tested prompt was kept.
        </p>}
        {watchlist.size > 0 && <ul aria-label="Validation watchlist" className="list-disc space-y-1 pl-5 text-sm">
          {[...watchlist].map(([code, support]) =>
            <li key={code}><strong className="font-mono">{code}</strong> · {watchlistFlag(support)}</li>)}
        </ul>}
      </CardHeader>
      <CardContent className="grid gap-4">
        <AccuracyCurve iterations={report.iterations} target={target} />
        <h3 className="font-semibold">Per-code validation results</h3>
        <ResultTable label="Per-code validation results" headers={["Code", "Recall before → after", "κ before → after", "Initial training weakness", "Held-out check", "Code text"]}>
          {codeChanges.map(({ before: code }) => {
            const a = before.val.perCode[code.id];
            const b = selected.val.perCode[code.id];
            const reasons = before.weak.find(item => item.code === code.id)?.reasons;
            const support = watchlist.get(code.id);
            return <tr key={code.id}>
              <th scope="row" className="font-mono">{code.id}</th>
              <td>{percent(a.r)} → {percent(b.r)}</td>
              <td><KappaDumbbell before={a.kappa} after={b.kappa} /></td>
              <td>{reasons ? <><Badge variant="outline">Weak</Badge> {reasons.join(" · ")}</> : "—"}</td>
              <td>{support === undefined ? "—" : watchlistFlag(support)}</td>
              <td className="whitespace-nowrap">{changed.some(pair => pair.before.id === code.id) ? "Changed" : "Unchanged"}</td>
            </tr>;
          })}
        </ResultTable>
        {selected.val.invalid > 0 && <p className="text-sm text-muted-foreground">{selected.val.invalid} validation answers had invalid output and count as errors.</p>}
      </CardContent>
    </Card>

    <div className="grid gap-5 lg:grid-cols-[1fr_1.2fr]">
      <Card className="min-w-0">
        <CardHeader><h3 className="font-semibold">Accuracy by stress case</h3></CardHeader>
        <CardContent>
          <ResultTable label="Accuracy by stress case" headers={["Kind", "N", "Before", "After"]}>
            {(Object.keys(kinds) as SyntheticKind[]).map(kind => <tr key={kind}>
              <th scope="row">{kinds[kind]}</th>
              <td>{selected.val.byKind[kind]?.n ?? 0}</td>
              <td>{percent(before.val.byKind[kind]?.acc)}</td>
              <td>{percent(selected.val.byKind[kind]?.acc)}</td>
            </tr>)}
          </ResultTable>
        </CardContent>
      </Card>
      <Card className="min-w-0">
        <CardHeader>
          <h3 className="font-semibold">Auto-accept threshold</h3>
          <p className="text-lg font-semibold text-primary">{threshold}</p>
          <p className="text-sm text-muted-foreground">{percent(coverage)} coverage{pooledAcc === null ? "" : ` · ${percent(pooledAcc)} pooled accuracy`}</p>
        </CardHeader>
        <CardContent>
          <ResultTable label="Validation confidence calibration" headers={["Confidence", "Answers", "Correct", "Accuracy", "Routing"]}>
            {CONFIDENCES.map(level => {
              const { n, correct, acc } = selected.val.calibration[level];
              return <tr key={level}>
                <th scope="row" className="capitalize">{level}</th>
                <td>{n}</td><td>{correct}</td><td>{percent(acc)}</td>
                <td>{levels.includes(level) ? "Auto-accept" : "To human"}</td>
              </tr>;
            })}
          </ResultTable>
        </CardContent>
      </Card>
    </div>

    {report.iterations.length > 1 && <Card>
      <CardHeader><h3 className="font-semibold">Teacher change notes</h3></CardHeader>
      <CardContent className="grid gap-3">
        {report.iterations.slice(1).map(item => <div key={item.prompt.id} className="grid gap-1 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">Prompt v{item.prompt.version}</span>
            <Badge variant={item.accepted ? "secondary" : "outline"}>{item.accepted ? "Accepted" : "Rejected"}</Badge>
            <span className="text-muted-foreground">{item.val.correct}/{item.val.n} validation answers correct</span>
          </div>
          {item.prompt.spec.changeNotes && <p className="whitespace-pre-wrap break-words">{item.prompt.spec.changeNotes}</p>}
          {item.ignoredChanges.length > 0 && <p className="text-muted-foreground">Ignored edits · {item.ignoredChanges.join(", ")}</p>}
        </div>)}
        {changed.map(pair => <CodeDiff key={pair.before.id} {...pair} />)}
      </CardContent>
    </Card>}

    {activate && <div className="flex flex-wrap items-center gap-3">
      <Button onClick={activate} disabled={active || activating}>
        {active ? "Prompt version active" : activating ? "Activating…" : "Use this prompt version"}
      </Button>
      {active && <>
        <p className="text-sm text-muted-foreground" role="status">Prompt v{selected.prompt.version} is active for this project.</p>
        {next}
      </>}
    </div>}
  </section>;
}

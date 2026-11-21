import { Link } from "react-router";
import { useProjects } from "../viewmodels/projects";
import { Download, Fingerprint } from "lucide-react";
import type { LedgerSnapshot } from "../../application/usecases/getLedgerSummary";
import { PageHero } from "../components/PageHero";
import { PrivacyLocks } from "../components/PrivacyLocks";
import { Diagnostics } from "../components/Diagnostics";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card";
import { useLedger } from "../viewmodels/useLedger";

function LedgerDetails({ value: { entries, summary } }: { value: LedgerSnapshot }) {
  const { active } = useProjects();
  return <>
    <dl aria-label="Privacy counters" className="grid gap-3 sm:grid-cols-3">
      {[
        { label: "Real rows that left this device", count: summary.realRowsLeftDevice, tone: "device-panel" },
        { label: "Consented audit rows", count: summary.consentedRowsSent, tone: "cloud-panel" },
        { label: "Demo rows dispatched to cloud coding (fictional)", count: summary.demoCodingRowsSent, tone: "synthetic-panel" },
      ].map(({ label, count, tone }) => <div key={label} className={`grid gap-3 rounded-2xl border px-5 py-5 ${tone}`}>
        <dt className="text-sm font-medium text-foreground">{label}</dt>
        <dd className="metric-value">{count.toLocaleString()}</dd>
      </div>)}
    </dl>
    {summary.byStatus.violation > 0 && <p role="alert" className="rounded-lg border border-danger-border bg-danger-surface p-4 text-sm text-danger">
      <strong>Privacy warning.</strong> {summary.byStatus.violation.toLocaleString()} inference source {summary.byStatus.violation === 1 ? "violation" : "violations"} recorded.
    </p>}
    {summary.interruptedRealCloudCalls > 0 && <p role="alert" className="rounded-lg border border-synthetic-border bg-synthetic-surface p-4 text-sm text-synthetic-foreground">
      <strong>Privacy warning.</strong> At least one cloud-capable call involving real rows was interrupted.
      Its outcome is unknown.
    </p>}
    <PrivacyLocks />
    <div className="grid items-start gap-5 2xl:grid-cols-[minmax(0,1fr)_minmax(0,0.55fr)]">
      <Card className="gap-4 py-5">
        <CardHeader><CardTitle><h2 className="flex items-center gap-2 text-xl"><Fingerprint className="text-device" size={18} aria-hidden /> Inference records</h2></CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">{summary.total.toLocaleString()} recorded AI calls · {summary.byStatus.interrupted.toLocaleString()} interrupted</p>
          {entries.length ? <>
            <div className="flex flex-wrap gap-2">
              {Object.entries(summary.bySource).map(([source, count]) => <Badge key={source} variant="secondary">
                {source.replaceAll("_", " ")} · {count.toLocaleString()}
              </Badge>)}
            </div>
            <details className="rounded-md border border-border px-3 py-2 text-sm">
              <summary className="cursor-pointer font-medium">Counts by status and data class</summary>
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                {[
                  { label: "Status", values: summary.byStatus },
                  { label: "Data class", values: summary.byDataClass },
                  { label: "Items dispatched to cloud targets", values: summary.rowsSentByDataClass },
                ].map(({ label, values }) => (
                  <dl key={label} aria-label={label}>
                    {Object.entries(values).map(([name, count]) => <div key={name} className="flex justify-between gap-3 border-b border-border py-1">
                      <dt>{name}</dt><dd className="tabular-nums">{count}</dd>
                    </div>)}
                  </dl>
                ))}
              </div>
            </details>
            <div className="table-wrap" role="region" aria-label="Inference records table" tabIndex={0}>
              <table className="data-table font-mono" aria-label="Inference records">
                <thead><tr>
                  {["Time", "Feature", "Instance", "Mode", "Data class", "Source", "Items", "Chars", "Model", "Latency", "Attempts", "Status", "Error code"].map(label =>
                    <th key={label} scope="col">{label}</th>)}
                </tr></thead>
                <tbody>{entries.map(item => <tr key={item.id}>
                  <td className="whitespace-nowrap"><time dateTime={new Date(item.ts).toISOString()}>{new Date(item.ts).toLocaleString("en")}</time></td>
                  <td>{item.feature}</td><td>{item.instance}</td><td>{item.mode}</td><td>{item.dataClass}</td>
                  <td>
                    {item.inferenceSource ?? "Unknown"}
                    {item.lateSource !== undefined && <div className="text-xs text-muted-foreground">Late source {item.lateSource ?? "unknown"}</div>}
                    {item.awaitingSource && <div className="text-xs text-muted-foreground">Source reconciliation pending</div>}
                  </td>
                  <td>{item.items}</td><td>{item.chars}</td><td>{item.model ?? "—"}</td>
                  <td>{Math.round(item.latencyMs)} ms</td><td>{item.attempts}</td><td>{item.status === "interrupted" ? "interrupted (outcome unknown)" : item.status}</td><td>{item.errorCode ?? "—"}</td>
                </tr>)}</tbody>
              </table>
            </div>
          </> : <div className="space-y-3 rounded-lg bg-muted px-3 py-4 text-sm">
            <p>No AI calls have been recorded yet. {active ? "Run pre-flight to see its calls here." : "Create a project to start using AI."}</p>
            <Button asChild variant="outline"><Link to={active ? "/pre-flight" : "/data"}>{active ? "Go to Pre-flight" : "Go to Data"}</Link></Button>
          </div>}
        </CardContent>
      </Card>
      <Diagnostics />
    </div>
  </>;
}

export function LedgerPage() {
  const { state, download, exportError } = useLedger();
  return (
    <div className="space-y-6">
      <PageHero step={6} name="Privacy ledger" tagline="Every AI call, accounted for. No text inside."
        lead="Inspect the metadata recorded for AI calls in this browser.">
        <Button type="button" variant="outline" disabled={state.kind !== "ready"} onClick={() => void download()}>
          <Download aria-hidden /> Export ledger JSON
        </Button>
      </PageHero>
      {exportError && <p role="alert" className="text-destructive">The ledger could not be exported.</p>}
      {state.kind === "ready" && <LedgerDetails value={state.value} />}
      {state.kind === "loading" && <p role="status" className="text-muted-foreground">Reading the privacy ledger…</p>}
      {state.kind !== "ready" && <Diagnostics />}
      {state.kind === "error" && <p role="alert" className="text-destructive">The privacy ledger could not be read.</p>}
    </div>
  );
}

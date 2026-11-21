import type { ExportedPreflight } from "../../domain/compile/report";
import { PreflightResults } from "./PreflightResults";
import { Card, CardContent, CardHeader } from "./ui/card";

export function RecordedPreflightResults({ report, target }: { report: ExportedPreflight; target: number }) {
  const { recording, environment } = report;
  const date = new Date(report.createdAt).toISOString().slice(0, 10);
  const chrome = recording?.chromeVersion ?? environment.chromeMajor;
  const model = recording?.onDeviceModel ?? (report.deviceSource === "on_device" ? "Nano" : "Cloud stand-in");
  return <section className="grid gap-4" aria-label="Recorded pre-flight">
    <Card>
      <CardHeader>
        <h2 className="font-display text-xl font-semibold">Recorded pre-flight</h2>
        <p className="font-mono text-sm text-muted-foreground">{chrome ? `Recorded on Chrome ${chrome}` : "Recorded run"} · {model} · {date}</p>
      </CardHeader>
      <CardContent>
        <div className="table-wrap" tabIndex={0} role="region" aria-label="Recorded validation table">
          <table className="data-table" aria-label="Recorded validation curve">
            <thead><tr><th scope="col">Prompt</th><th scope="col">Held-out accuracy</th><th scope="col">Decision</th></tr></thead>
            <tbody>{report.iterations.map(({ prompt, val, accepted }) => <tr key={prompt.id}>
              <th scope="row">v{prompt.version}</th>
              <td><div className="flex flex-wrap items-center gap-2">
                {val.accuracy !== null && <meter aria-label={`Validation accuracy for prompt v${prompt.version}`} min={0} max={1} value={val.accuracy} />}
                {val.accuracy === null ? "—" : `${(val.accuracy * 100).toFixed(1)}%`}
              </div></td>
              <td>{prompt.version === report.selectedVersion ? "Selected" : accepted ? "Accepted" : "Rejected"}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </CardContent>
    </Card>
    <PreflightResults report={report} target={target} />
  </section>;
}

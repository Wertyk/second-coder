import { Link } from "react-router";
import { demoTarget } from "../../domain/demo/specGrid";
import { Button } from "../../presentation/components/ui/button";
import type { DemoCall } from "./runner";
import { useDemoGenerator } from "./useDemoGenerator";

function CallDetails({ call }: { call: DemoCall }) {
  return <>{call.model} · {Math.round(call.latencyMs).toLocaleString()} ms · {call.attempts} attempts</>;
}

export function GenerateDemoPage() {
  const vm = useDemoGenerator();
  return (
    <main className="workspace-content space-y-5">
      <div className="page-heading">
        <div>
          <p className="mb-2 font-semibold text-amber-900">SYNTHETIC — fictional</p>
          <h1>Demo dataset generator</h1>
          <p>Generate fictional answers about remote-work wellbeing through Firebase AI Logic.</p>
        </div>
        <Link className="text-sm font-medium underline" to="/ledger">Privacy ledger</Link>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={!vm.ready || vm.complete || !!vm.working} onClick={() => void vm.run()}>
          {vm.working === "generate" ? "Generating…" : vm.chunks.length ? "Resume generation" : "Generate dataset"}
        </Button>
        <Button type="button" variant="outline" disabled={!vm.complete || !!vm.working} onClick={() => void vm.save()}>
          Save to public/demo
        </Button>
        <Button type="button" variant="outline" disabled={!vm.ready || !!vm.working} onClick={vm.reset}>Reset cache</Button>
      </div>
      {vm.error && <p role="alert" className="text-destructive">{vm.error}</p>}
      <div role="status" className="text-sm text-muted-foreground">
        {!vm.ready && !vm.error && <p>Reading the generation cache…</p>}
        {vm.ready && <p>{vm.chunks.length} of {vm.chunkCount} chunks finished · {vm.summary.answers.length} valid rows
          {vm.complete && <> · {vm.summary.missingRows} missing of 240 target rows</>}</p>}
        {vm.message && <p>{vm.message}</p>}
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[1fr_3fr]">
        <section className="space-y-2 rounded-xl border border-border bg-card p-4">
          <h2 className="font-semibold">Rows by code</h2>
          <dl className="text-sm">
            {Object.entries(demoTarget).map(([code, count]) => <div key={code} className="flex justify-between gap-3 py-1">
              <dt>{code}</dt><dd className="tabular-nums">{vm.summary.countsPerCode[code]} / {count}</dd>
            </div>)}
          </dl>
        </section>
        <section className="min-w-0 space-y-2 rounded-xl border border-border bg-card p-4">
          <h2 className="font-semibold">Chunk progress</h2>
          <div className="table-wrap">
            <table className="data-table" aria-label="Chunk progress">
              <thead><tr><th>Chunk</th><th>Initial call</th><th>Repair</th><th>Valid</th><th>Excluded</th></tr></thead>
              <tbody>{Array.from({ length: vm.chunkCount ?? 0 }, (_, index) => {
                const chunk = vm.chunks[index];
                return <tr key={index}>
                  <th scope="row">{index + 1}</th>
                  <td>{chunk ? <CallDetails call={chunk.initial} /> : vm.working === "generate" && index === vm.chunks.length ? "In progress" : "Waiting"}</td>
                  <td>{chunk?.repair ? <CallDetails call={chunk.repair} /> : "—"}</td>
                  <td>{chunk?.answers.length ?? "—"}</td><td>{chunk?.exclusions.length ?? "—"}</td>
                </tr>;
              })}</tbody>
            </table>
          </div>
        </section>
      </div>
      {!!vm.summary.answers.length && <section className="space-y-2 rounded-xl border border-border bg-card p-4">
        <h2 className="font-semibold">Response preview</h2>
        <div className="table-wrap">
          <table className="data-table" aria-label="Response preview">
            <thead><tr><th>Spec</th><th>Fictional response</th></tr></thead>
            <tbody>{vm.summary.answers.slice(0, 5).map(answer => <tr key={answer.specId}>
              <th scope="row">{answer.specId}</th><td className="whitespace-pre-wrap">{answer.text}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </section>}
    </main>
  );
}

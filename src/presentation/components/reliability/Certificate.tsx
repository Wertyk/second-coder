import { defaults } from "../../../application/ports/config";
import type { Certificate } from "../../../application/usecases/reliability";
import { roundKappa } from "../../../domain/reliability/kappa";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { KappaForest, KappaScale } from "./KappaPlots";
import { AiReferenceDisclosure } from "./AiReferenceDisclosure";

const percent = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 1 });
export const formatPercent = (value: number | null) => value === null ? "—" : percent.format(value);
export const formatKappa = (value: number | null) => value === null ? "Undefined" : roundKappa(value).toFixed(2);

type Pair = Certificate["pairs"][keyof Certificate["pairs"]];
const flags: Record<string, string> = {
  absent: "Absent in both", no_gold_instances: "No gold instances", never_predicted: "Never predicted", unstable: "Unstable",
};

function Interval({ pair }: { pair: Pair }) {
  const { overall, n } = pair;
  if (overall.kappa === null) return <span>{n ? `Undefined (no variation), ${formatPercent(overall.po)} observed agreement` : "No paired labels"}</span>;
  return <span>95% CI {formatKappa(overall.ciLow)} to {formatKappa(overall.ciHigh)} · {overall.band}</span>;
}

function ConfusionMatrix({ pair, aiReference }: { pair: Pair; aiReference: boolean }) {
  const { labels, matrix } = pair.confusion;
  const max = Math.max(1, ...matrix.flat());
  const reference = aiReference ? "reference" : "gold";
  return <div className="table-wrap" tabIndex={0} role="region" aria-label="Independent confusion matrix">
    <table className="data-table">
      <caption className="pb-2 text-left text-sm text-muted-foreground">Confusion matrix · Coding model rows × {reference} columns</caption>
      <thead><tr><th scope="col">Coding model / {reference}</th>{labels.map(code => <th key={code} scope="col" className="font-mono">{code}</th>)}</tr></thead>
      <tbody>{labels.map((code, row) => <tr key={code}>
        <th scope="row" className="font-mono">{code}</th>
        {matrix[row].map((count, column) =>
          <td key={labels[column]} className="text-center tabular-nums" style={{
            backgroundColor: `color-mix(in srgb, ${row === column ? "var(--color-device)" : "var(--color-synthetic)"} ${count / max * 45}%, transparent)`,
          }}>{count}</td>)}
      </tr>)}</tbody>
    </table>
  </div>;
}

export function ReliabilityCertificate({ certificate, minimum = defaults.kappa_min_acceptable }: { certificate: Certificate; minimum?: number }) {
  const { pairs, coverage, preflight, referenceSource } = certificate;
  const aiReference = referenceSource === "ai_reviewed";
  const independent = pairs["nano~gold_independent"];
  const panels = [
    { title: aiReference ? "Reference agreement · frozen" : "Independent gold · frozen", pair: independent },
    { title: aiReference ? "Adjudicated reference · live" : "Adjudicated gold · live", pair: pairs["nano~gold_adjudicated"] },
    { title: aiReference ? "Auto-accepted reference" : "Auto-accepted gold", pair: pairs["nano~gold_independent@auto"] },
  ];
  const audits = [
    { title: "Coding model vs. auditor", pair: pairs["nano~auditor"] },
    { title: aiReference ? "Auditor vs. AI reference" : "Auditor vs. independent gold", pair: pairs["auditor~gold_independent"] },
  ];
  return <Card>
    <CardHeader>
      <CardTitle><h2 className="text-2xl">Reliability certificate</h2></CardTitle>
      {aiReference && <AiReferenceDisclosure />}
      <p className="text-sm text-muted-foreground">
        {referenceSource === "author" ? "Author’s gold · " : ""}Codebook v{certificate.codebookVersion} · Prompt v{certificate.promptVersion}
        {" · "}{certificate.n} {aiReference ? "reference" : "gold"} responses · Seed {certificate.seed}
      </p>
      {!!certificate.models.nano.length && <p className="text-sm text-muted-foreground">Cloud coding models · <span className="font-mono">{certificate.models.nano.join(", ")}</span></p>}
    </CardHeader>
    <CardContent className="space-y-6">
      <div className="grid gap-3 lg:grid-cols-3">
        {panels.map(({ title, pair }) => <section className="rounded-xl border border-border bg-surface p-4" key={title}>
          <h3 className="text-sm font-semibold">{title}</h3>
          <p className="metric-value my-3 text-device">κ {formatKappa(pair.overall.kappa)}</p>
          <p className="text-sm text-muted-foreground"><Interval pair={pair} /></p>
          <p className="text-sm text-muted-foreground">{pair.n} paired responses</p>
        </section>)}
      </div>
      <KappaScale estimate={independent.overall} />
      <div className="space-y-1 text-sm">
        <p><strong>{formatPercent(coverage)} coverage</strong> · {certificate.autoAccepted} of {certificate.coded} coded responses auto-accepted
          {certificate.threshold.levels.length ? ` (${certificate.threshold.levels.join(", ")} confidence)` : ""}.</p>
        {certificate.calibrationSource === "recorded" && <p>{certificate.recordingLabel}</p>}
      </div>
      <section className="space-y-2 text-sm" aria-label="Pre-flight summary">
        <h3 className="text-base font-semibold">Pre-flight summary</h3>
        {preflight ? <>
          <p>Flagged at baseline · {preflight.flaggedAtBaseline.join(", ") || "None"}</p>
          <p>Baseline flags resolved · {preflight.fixedFromBaseline.join(", ") || "None"}</p>
          <p>Flagged in the selected version · {preflight.flaggedInSelectedVersion.join(", ") || "None"}</p>
          <p>Rewritten in accepted versions · {preflight.rewritten.join(", ") || "None"}</p>
          {preflight.attempts.map(({ version, accepted, codesRewritten }) => <p key={version}>
            Rewrite v{version} · {accepted ? "Accepted" : "Rejected"} · {codesRewritten.join(", ") || "No code text changes"}
          </p>)}
          <p>Held-out watchlist · {preflight.validationWatchlist.map(item => `${item.code} (n=${item.support})`).join(", ") || "None"}</p>
        </> : <p className="text-muted-foreground">No pre-flight report is available for this prompt.</p>}
      </section>
      <KappaForest estimates={independent.perCode} minimum={minimum} className="space-y-3 rounded-xl border border-border bg-surface p-3 sm:p-4" />
      <div className="table-wrap" tabIndex={0} role="region" aria-label="Per-code reliability">
        <table className="data-table">
          <caption className="pb-2 text-left text-sm text-muted-foreground">
            {aiReference ? "Per-code reference agreement" : "Independent per-code agreement"} · Macro κ {formatKappa(independent.macroKappa)}
            {" "}for codes with at least five {aiReference ? "reference" : "gold"} instances
          </caption>
          <thead><tr>{["Code", "κ", "95% CI and band", aiReference ? "Reference n" : "Gold n", "Flags"].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody>{Object.entries(independent.perCode).map(([code, metrics]) => <tr key={code} className={metrics.flags.includes("unstable") ? "text-muted-foreground" : undefined}>
            <th scope="row" className="font-mono">{code}</th><td>{formatKappa(metrics.kappa)}</td>
            <td>{metrics.ciLow === null ? "—" : `${formatKappa(metrics.ciLow)} to ${formatKappa(metrics.ciHigh)} · ${metrics.band}`}</td>
            <td>{metrics.posB}</td><td>{metrics.flags.map(flag =>
              aiReference && flag === "no_gold_instances" ? "No reference instances" : flags[flag]).join(", ") || "—"}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <ConfusionMatrix pair={independent} aiReference={aiReference} />
      {audits.some(item => item.pair.n) && <section className="space-y-2 text-sm" aria-label="Audit comparisons">
        <h3 className="text-base font-semibold">Audit comparisons</h3>
        {certificate.models.auditor.length > 0 && <p className="font-mono text-muted-foreground">{certificate.models.auditor.join(", ")}</p>}
        {audits.map(({ title, pair }) => <div key={title}>
          <h4 className="font-semibold">{title}</h4>
          <p>κ {formatKappa(pair.overall.kappa)} · {pair.n} paired responses · <Interval pair={pair} /></p>
        </div>)}
      </section>}
    </CardContent>
  </Card>;
}

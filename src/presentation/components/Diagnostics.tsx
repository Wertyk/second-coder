import { useEffect, useState, useSyncExternalStore } from "react";
import { teacherModelChain } from "../../application/ports/config";
import type { AppCheckExchange, AppCheckOutcome, AppCheckStatus, CloudFailure, CloudFailures, ModelCooldown } from "../../application/ports/diagnostics";
import { useServices } from "../viewmodels/context";
import { nanoLabels, useNano } from "../viewmodels/useNano";
import { CloudSyncPanel } from "./CloudSyncPanel";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";

const noSubscription = () => () => {};
const noCircuits: ReadonlyMap<string, ModelCooldown> = new Map();
const emptyCircuits = () => noCircuits;
const noFailures: CloudFailures = { recent: [], lastByModel: new Map() };
const emptyFailures = () => noFailures;
const noAppCheck = () => undefined;
const recentWindow = 15 * 60_000;
const modelKeys = [
  "teacher_model", "teacher_fallback_model", "auditor_model", "auditor_fallback_model", "demo_cloud_model", "writer_cloud_model", "cloud_last_resort_model",
] as const;

function Time({ at }: { at?: number }) {
  if (!at) return "—";
  const date = new Date(at);
  return <time dateTime={date.toISOString()}>{date.toLocaleString("en")}</time>;
}

const exchangeLabels = {
  standard: "Standard token",
  "limited-use": "Limited-use token (AI Logic)",
} satisfies Record<AppCheckExchange, string>;

function AppCheckToken({ exchange, outcome }: { exchange: AppCheckExchange; outcome?: AppCheckOutcome }) {
  return <div>
    <dt>{exchangeLabels[exchange]}</dt>
    <dd>
      <span>{outcome?.kind === "ok" ? "OK" : outcome?.kind === "failed" ? "Failed" : "Waiting for exchange"}</span>
      {outcome && outcome.kind !== "pending" && <>{" · "}<Time at={outcome.at} /></>}
      {outcome?.kind === "failed" && <>{" · "}{outcome.code}</>}
    </dd>
  </div>;
}

function AppCheck({ status }: { status?: AppCheckStatus }) {
  const failure = status?.lastFailure;
  const hasFailedExchange = status?.exchanges.standard.kind === "failed" || status?.exchanges["limited-use"].kind === "failed";
  return <section aria-labelledby="app-check-diagnostics" className="space-y-2">
    <h3 id="app-check-diagnostics" className="font-semibold">App Check</h3>
    <dl className="grid gap-2 sm:grid-cols-2" aria-live="polite">
      <div><dt>Provider</dt><dd>{status?.provider ?? "—"}</dd></div>
      <AppCheckToken exchange="standard" outcome={status?.exchanges.standard} />
      <AppCheckToken exchange="limited-use" outcome={status?.exchanges["limited-use"]} />
    </dl>
    <p role={hasFailedExchange ? "alert" : "status"} className={hasFailedExchange ? "text-destructive" : "text-muted-foreground"}>
      Most recent failure · {failure ? <>{exchangeLabels[failure.exchange]}{" · "}<Time at={failure.at} />{" · "}{failure.code}</> : "None observed"}
      {hasFailedExchange && ". Reload and retry, or ask the workspace operator to check App Check."}
    </p>
  </section>;
}

function failureClass(failure: CloudFailure) {
  if (failure.timeout) return "Timeout";
  if (failure.accessDenial === "app-check") return "App Check rejected (403)";
  if (failure.accessDenial === "model") return "Model access denied (403)";
  if (failure.status === 429) return `Quota (${failure.quota ?? "other"})`;
  return failure.status === undefined ? "Network error" : `HTTP ${failure.status}`;
}

function Resilience({ failures, models, circuits }: {
  failures: CloudFailures; models: readonly string[]; circuits: ReadonlyMap<string, ModelCooldown>;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  const byModel = new Map<string, { quota: number; server: number }>();
  for (const { model, status, at } of failures.recent) {
    const counts = byModel.get(model) ?? { quota: 0, server: 0 };
    if (now - at < recentWindow) {
      if (status === 429) counts.quota++;
      else if (status !== undefined && status >= 500 && status < 600) counts.server++;
    }
    byModel.set(model, counts);
  }
  const denied = failures.recent.findLast(item => now - item.at < recentWindow && item.accessDenial);
  const retryAfter = failures.recent.findLast(item => item.retryAfterMs !== undefined);
  return <section aria-labelledby="resilience-diagnostics" className="space-y-2">
    <h3 id="resilience-diagnostics" className="font-semibold">Quota and resilience</h3>
    <dl aria-live="polite">
      <div><dt>Last retry-after</dt><dd>{retryAfter?.retryAfterMs === undefined ? "—"
        : <>{retryAfter.retryAfterMs / 1000} seconds · {retryAfter.model} · <Time at={retryAfter.at} /></>}</dd></div>
    </dl>
    {denied && <p role="alert" className="text-destructive">
      {denied.accessDenial === "app-check" ? "AI Logic rejected the App Check attestation (403)" : "Model access denied (403)"}
      {" · "}{denied.model}{" · "}<Time at={denied.at} />
    </p>}
    <div className="table-wrap" tabIndex={0} role="region" aria-label="Cloud model resilience table">
      <table className="data-table" aria-label="Cloud model quota and circuit status">
        <thead><tr><th scope="col">Model</th><th scope="col">State</th><th scope="col">Last error</th><th scope="col">Last 15 minutes</th></tr></thead>
        <tbody>{models.map(model => {
          const circuit = circuits.get(model);
          const history = byModel.get(model);
          const failure = failures.lastByModel.get(model);
          return <tr key={model} className="border-t">
            <th scope="row" className="py-1 font-mono font-medium">{model}</th>
            <td>{circuit && circuit.openUntil > now ? <>
              {circuit.quota ? `Quota exhausted (${circuit.quota}) until ` : "Circuit open until "}<Time at={circuit.openUntil} />
            </> : "Available"}</td>
            <td>{failure ? <>{failureClass(failure)} · <Time at={failure.at} /></> : "—"}</td>
            <td>{history ? `${history.quota} HTTP 429 · ${history.server} HTTP 5xx` : "—"}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
  </section>;
}

export function Diagnostics() {
  const { runtime, config, diagnostics, nano } = useServices();
  const { config: initialization, auth } = useSyncExternalStore(runtime.subscribe, runtime.state);
  const check = useSyncExternalStore(diagnostics?.appCheck.subscribe ?? noSubscription, diagnostics?.appCheck.state ?? noAppCheck);
  const failures = useSyncExternalStore(diagnostics?.cloudFailures.subscribe ?? noSubscription, diagnostics?.cloudFailures.state ?? emptyFailures);
  const circuits = useSyncExternalStore(diagnostics?.modelCircuits.subscribe ?? noSubscription, diagnostics?.modelCircuits.state ?? emptyCircuits);
  const settings = config.get();
  const teacherChain = teacherModelChain(settings);
  const activeModels = [...new Set(modelKeys.map(key => settings[key]))];
  const device = useNano().state;
  const model = nano.diagnostics?.();
  const fetch = initialization.fetch;
  const configInUse = initialization.source === "default" ? "built-in defaults"
    : initialization.source === "cached" ? "cached settings and defaults where needed" : "previously active settings";
  const live = initialization.realtime;
  const liveStatus = live?.status === "connected" ? "Connected" :
    live?.status === "fallback-polling" ? "Fallback polling" : "Connecting";
  const authStatus = auth.kind === "signed-in"
    ? auth.account === "judge" ? `Signed in (judge)${auth.emailHint ? ` · ${auth.emailHint}` : ""}`
      : `Signed in (anonymous) · uid ${auth.uid.slice(0, 4)}…`
    : auth.kind === "error" ? `Sign-in failed (${auth.code}). Reconnect to retry.` : "Signing in…";
  return <Card className="gap-3 py-5">
    <CardHeader><CardTitle><h2 className="text-xl">Diagnostics</h2></CardTitle></CardHeader>
    <CardContent className="space-y-5 text-sm">
      <p role={auth.kind === "error" ? "alert" : "status"}>Account · <span>{authStatus}</span></p>
      <AppCheck status={check} />
      <section className="cloud-panel space-y-2 rounded-xl border p-3">
        <h3 className="font-display font-semibold">Cloud teacher model chain</h3>
        <ol aria-label="Cloud teacher model chain" className="list-decimal space-y-1 ps-6 font-mono text-xs">
          {teacherChain.map(model => <li key={model}>{model}</li>)}
        </ol>
      </section>
      <Resilience failures={failures} models={activeModels} circuits={circuits} />
      <section aria-labelledby="config-diagnostics" className="space-y-2">
        <h3 id="config-diagnostics" className="font-semibold">Remote Config</h3>
        <dl className="grid gap-2 sm:grid-cols-2" aria-live="polite">
          <div><dt>Config source</dt><dd>{initialization.source}</dd></div>
          <div><dt>Fetch status</dt><dd>{fetch?.status ?? "Waiting for fetch"}</dd></div>
          <div><dt>Realtime status</dt><dd>{liveStatus}</dd></div>
          <div><dt>Last config update</dt><dd><Time at={live?.lastUpdateAt} /></dd></div>
          <div><dt>Last fetch time</dt><dd><Time at={fetch?.at} /></dd></div>
          <div><dt>Built-in defaults in use</dt><dd>{(fetch?.usingDefaults ?? initialization.source === "default") ? "Yes" : "No"}</dd></div>
        </dl>
        {fetch && fetch.status !== "ok" && <p role="alert" className="text-destructive">
          Remote Config could not be fetched ({fetch.errorCode ?? `remote-config/${fetch.status}`}). Using {configInUse}. The app will retry automatically.
        </p>}
        {initialization.cacheErrorCode && <p role="alert" className="text-destructive">
          Using built-in defaults. Remote Config overrides could not be restored ({initialization.cacheErrorCode}).
        </p>}
        <details>
          <summary className="cursor-pointer font-medium">Active model settings</summary>
          <dl className="grid gap-2 sm:grid-cols-2">{modelKeys.map(key => <div key={key}><dt>{key}</dt><dd className="font-mono">{settings[key]}</dd></div>)}</dl>
        </details>
        {initialization.warnings.length > 0 && <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
          {initialization.warnings.map(warning => <li key={warning}>{warning}</li>)}
        </ul>}
      </section>
      <section aria-labelledby="nano-diagnostics" className="space-y-2">
        <h3 id="nano-diagnostics" className="font-semibold">Nano</h3>
        <dl className="grid gap-2 sm:grid-cols-2" aria-live="polite">
          <div><dt>Setup state</dt><dd>{nanoLabels[device.kind]}</dd></div>
          <div><dt>Prompt API availability</dt><dd>{model?.availability ?? "Checking"}</dd></div>
          <div><dt>Last Nano error</dt><dd>{model?.lastError ? `${model.lastError.message} (${model.lastError.code})` : "—"}</dd></div>
        </dl>
      </section>
      <CloudSyncPanel />
    </CardContent>
  </Card>;
}

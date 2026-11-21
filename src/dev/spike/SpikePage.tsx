import { nanoMachine } from "../../infrastructure/ai/device/nanoMachine";
import { spikeAudit, spikeCall } from "./audit";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { defaults } from "../../application/config/defaults";
import { codeIds } from "../../domain/codebook/types";
import { buildUserPrompt, parseBatchOutput } from "../../domain/compile/prompting/output";
import { buildSystemPrompt } from "../../domain/compile/prompting/system";
import { firebaseStatus } from "../../infrastructure/firebase/app";
import { describeError, type InferenceError } from "../../infrastructure/ai/errors";
import { createCloudModel, createDemoCoder } from "../../infrastructure/ai/instances";
import {
  prepareLocalCoder, runGuardedLocal, runGuardedLocalStream, runInference, runStream, type InferenceResult,
} from "../../infrastructure/ai/invoke";
import { mapOutputSchema } from "../../infrastructure/ai/schemaMapper";
import type { TeacherMetrics } from "../../infrastructure/ai/teacher";
import { demoCodebook } from "../demo/codebook";
import type { MeasuredCall } from "./evaluate";
import { experiments, runExperiment, type ExperimentId, type ExperimentResult } from "./experiments";
import {
  cachedSynthetic, cacheSynthetic, clearSyntheticCache, generateSynthetic, isSyntheticUsable,
  parseSyntheticSet, syntheticSplits, type SyntheticSet,
} from "./synthetic";
import { readTeacherModel, saveTeacherModel, teacherModels } from "./teacherModels";
import { probeTeachers, type TeacherProbeResult } from "./teacherProbe";
import "./spike.css";

const helloPrompt = "Say hello in one short sentence.";
const helloSystem = "Use English and be concise.";
const exactChromeVersion = navigator.userAgent.match(/\bChrome\/([\d.]+)/)?.[1] ?? "";
const debugTokenProvided = Boolean(import.meta.env.VITE_APPCHECK_DEBUG_TOKEN);

type Diagnostic = InferenceResult & Partial<TeacherMetrics> & { chunkSources?: InferenceResult["inferenceSource"][] };

function downloadJson(filename: string, value: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

function percent(value: number | null) {
  return value === null ? "—" : `${(value * 100).toFixed(1)}%`;
}

function TeacherProbeTable({ results, running }: { results: readonly TeacherProbeResult[]; running: boolean }) {
  return (
    <div className="table-scroll">
      <table>
        <caption>Teacher probe</caption>
        <thead><tr><th>Model</th><th>Status</th><th>Latency</th><th>Attempts</th></tr></thead>
        <tbody>{teacherModels.map((model, index) => {
          const result = results.find(row => row.model === model);
          const status = result?.status ?? (running ? (index === results.length ? "Running…" : "Waiting") : "—");
          return <tr key={model}>
            <th scope="row">{model}</th>
            <td title={result?.error?.message}>{status}{result?.error?.status && ` · HTTP ${result.error.status}`}</td>
            <td>{result ? `${Math.round(result.latencyMs).toLocaleString()} ms` : "—"}</td>
            <td>{result?.attempts ?? "—"}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
  );
}

function ResultTable({ results }: { results: readonly ExperimentResult[] }) {
  return results.map((experiment, index) => (
    <article key={index} className="result">
      <h3>{experiment.id} · {experiments[experiment.id]}{experiment.details?.attempt === 2 ? " (attempt 2)" : ""}</h3>
      {Object.entries(experiment.evaluations).map(([label, measured]) => (
        <div key={label}>
          <div className="table-scroll">
            <table>
              <caption>{label} · B={measured.batchSize} · {measured.systemTokens.toLocaleString()} estimated system tokens</caption>
              <thead><tr><th>Correct</th><th>First pass</th><th>Valid JSON</th><th>Valid output</th><th>κ</th><th>Rows/s</th><th>Inference sources</th></tr></thead>
              <tbody><tr>
                <td>{measured.correct}/{measured.predictions.length}</td>
                <td>{percent(measured.firstPassAccuracy)}</td>
                <td>{percent(measured.validJsonRate)}</td>
                <td>{percent(measured.validOutputRate)}</td>
                <td>{measured.kappa?.toFixed(2) ?? "—"}</td>
                <td>{measured.rowsPerSecond.toFixed(2)}</td>
                <td>{Object.entries(measured.sourceCounts).map(([source, n]) => `${source}: ${n}`).join(", ")}</td>
              </tr></tbody>
            </table>
          </div>
          {measured.batchSize > 1 && <p>Accuracy by position · {measured.position.map(item =>
            `a${item.position} ${percent(item.accuracy)} (n=${item.n})`).join(" · ")}</p>}
          <details>
            <summary>{measured.calls.length} call records</summary>
            <div className="table-scroll">
              <table>
                <thead><tr><th>Rows</th><th>Phase</th><th>ms</th><th>Source</th><th>Valid JSON</th><th>Accuracy</th><th>Error</th></tr></thead>
                <tbody>{measured.calls.map((call, i) => <tr key={i}>
                  <td>{call.answers.map(answer => answer.rowId).join(", ")}</td><td>{call.phase}</td>
                  <td>{Math.round(call.latencyMs)}</td><td>{call.inferenceSource ?? "—"}</td>
                  <td>{call.validJson ? "Yes" : "No"}</td><td>{percent(call.accuracy)}</td>
                  <td>{[call.error?.code, call.error?.status, call.error?.message].filter(Boolean).join(" · ") || "—"}</td>
                </tr>)}</tbody>
              </table>
            </div>
          </details>
        </div>
      ))}
      {experiment.details && <pre>{JSON.stringify(experiment.details, null, 2)}</pre>}
    </article>
  ));
}

export function Component() {
  const device = nanoMachine();
  const nano = useSyncExternalStore(device.subscribe, device.state);
  const availability = nano.kind === "ready" ? "available" : nano.kind;
  const [job, setJob] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState<InferenceError>();
  const [data, setData] = useState<SyntheticSet>();
  const [results, setResults] = useState<ExperimentResult[]>([]);
  const [diagnostics, setDiagnostics] = useState<Record<string, Diagnostic>>({});
  const [callCount, setCallCount] = useState(0);
  const [lastCall, setLastCall] = useState<MeasuredCall>();
  const [chromeVersion, setChromeVersion] = useState(exactChromeVersion);
  const [modelVersion, setModelVersion] = useState("");
  const [teacherModel, setTeacherModel] = useState(readTeacherModel);
  const [teacherProbe, setTeacherProbe] = useState<TeacherProbeResult[]>([]);
  const active = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void device.check();
    void (async () => {
      try {
        const restored = await cachedSynthetic();
        if (restored && !cancelled && !active.current) setData(current => current ?? restored);
      } catch (cause) {
        if (!cancelled && !active.current) setError(describeError(cause));
      }
    })();
    return () => { cancelled = true; };
  }, [device]);

  function start(label: string) {
    if (active.current) return false;
    active.current = true;
    setJob(label);
    setError(undefined);
    setNotice("");
    return true;
  }

  function finish() {
    active.current = false;
    setJob("");
  }

  function launch(label: string, run: () => Promise<void>) {
    if (!start(label)) return;
    void Promise.resolve().then(run).catch(cause => setError(describeError(cause))).finally(finish);
  }

  function downloadNano() {
    if (!start("Nano download")) return;
    void device.requestDownload().then(() => {
      const state = device.state();
      if (state.kind === "error") throw new Error(state.message);
      if (state.kind === "ready") setNotice("Nano is available.");
    }).catch(cause => setError(describeError(cause))).finally(finish);
  }

  function probe(label: string, run: () => Promise<Diagnostic>) {
    launch(label, async () => {
      setDiagnostics(current => Object.fromEntries(Object.entries(current).filter(([key]) => key !== label)));
      const result = await run();
      setDiagnostics(current => ({ ...current, [label]: result }));
    });
  }

  function updateData(next?: SyntheticSet) {
    setData(next);
    setResults([]);
    setLastCall(undefined);
    setCallCount(0);
    setDiagnostics(({ "T2 rewrite": _rewrite, ...current }) => current);
  }

  function measure(id: ExperimentId) {
    if (!data || !isSyntheticUsable(data)) return;
    launch(id, async () => {
      setCallCount(0);
      setLastCall(undefined);
      const result = await runExperiment(id, data, results, call => {
        setCallCount(count => count + 1);
        setLastCall(call);
      }, teacher => {
        setDiagnostics(previous => ({ ...previous, "T2 rewrite": { ...teacher, text: "" } }));
      }, teacherModel);
      setResults(current => [...current, result]);
    });
  }

  function exportResults() {
    downloadJson("second-coder-results.json", {
      schema: "second-coder.measurements/v1",
      timestamp: new Date().toISOString(),
      userAgent: navigator.userAgent,
      chromeVersion: chromeVersion || null,
      modelVersion: modelVersion || null,
      languageModelPresent: "LanguageModel" in globalThis,
      availability,
      config: { firebase: firebaseStatus, debugTokenProvided, defaults, teacherModel },
      synthetic: data && {
        codebookHash: data.codebookHash, seed: data.seed, teacherCalls: data.teacherCalls, splitStatus: data.splitStatus,
      },
      diagnostics,
      teacherProbe,
      experiments: results,
    });
  }

  const disabled = Boolean(job) || !firebaseStatus.configured;
  const usableData = data && isSyntheticUsable(data);
  const canMeasure = !disabled && availability === "available" && usableData;
  const isProbingTeacher = job === "Teacher probe";
  const completed = (id: ExperimentId) => results.some(result => result.id === id);
  const rewriteAttempts = results.filter(result => result.id === "S7").length;

  return (
    <main className="spike">
      <header>
        <p className="eyebrow">Second Coder · Development</p>
        <h1>Hybrid inference spike</h1>
        <p>Measure Gemini Nano and Firebase AI Logic with fictional remote-work survey answers.</p>
      </header>
      <section>
        <h2>Environment</h2>
        <dl className="status">
          <dt>Firebase</dt><dd>{firebaseStatus.configured ? "Configured" : "Firebase config missing"}</dd>
          <dt>App Check debug token</dt><dd>{debugTokenProvided ? "Provided" : "SDK-generated when Firebase initializes"}</dd>
          <dt>LanguageModel global</dt><dd>{"LanguageModel" in globalThis ? "Present" : "Absent"}</dd>
          <dt>English text availability</dt><dd>{availability}</dd>
          <dt>User agent</dt><dd>{navigator.userAgent}</dd>
        </dl>
        {!firebaseStatus.configured && <p>Set {firebaseStatus.missingKeys.join(", ")} in <code>.env.local</code>.</p>}
        <div className="controls">
          <label>Chrome version <input value={chromeVersion} onChange={event => setChromeVersion(event.target.value)} /></label>
          <label>Nano model version <input value={modelVersion} onChange={event => setModelVersion(event.target.value)} placeholder="chrome://on-device-internals" /></label>
        </div>
        <div className="controls">
          <button disabled={Boolean(job)} onClick={() => launch("Availability check", async () => { await device.check(); })}>Refresh status</button>
          <button disabled={disabled || nano.kind !== "downloadable"} onClick={downloadNano}>Download Nano</button>
          {nano.kind === "downloading" && <label>Download {Math.round(nano.progress * 100)}% <progress value={nano.progress} max={1} /></label>}
        </div>
      </section>

      <section>
        <h2>Hello and stream probes</h2>
        <div className="controls">
          <button disabled={disabled} onClick={() => probe("On-device hello",
            () => runGuardedLocal(prepareLocalCoder(helloSystem, { kind: "text" }), helloPrompt, spikeCall("device-hello", "localCoder"), spikeAudit))}>On-device hello</button>
          <button disabled={disabled} onClick={() => probe("Cloud hello",
            () => runInference(createCloudModel(defaults.demo_cloud_model, helloSystem, { kind: "text" }), helloPrompt, spikeCall("cloud-hello", "teacher"), spikeAudit))}>Cloud hello</button>
          <button disabled={disabled} onClick={() => probe("Structured hybrid", () => {
            const spec = { mode: "batch", codes: codeIds(demoCodebook), n: 1, evidence: true } as const;
            const model = createDemoCoder(
              buildSystemPrompt(demoCodebook), { kind: "structured", schema: mapOutputSchema(spec) }, defaults.demo_cloud_model,
            );
            const rows = [{ id: "hello", text: "Back-to-back video calls left me exhausted." }];
            return runInference(model, buildUserPrompt(rows), spikeCall("hybrid", "demoCoder", 1), spikeAudit, {
              validate: text => parseBatchOutput(text, rows, spec).validOutput ? "ok" : "invalid",
            });
          })}>Structured hybrid</button>
          <button disabled={disabled} onClick={() => probe("On-device stream",
            () => runGuardedLocalStream(prepareLocalCoder(helloSystem, { kind: "text" }), helloPrompt, spikeCall("device-stream", "localCoder"), spikeAudit))}>On-device stream</button>
          <button disabled={disabled} onClick={() => probe("Cloud stream",
            () => runStream(createCloudModel(defaults.demo_cloud_model, helloSystem, { kind: "text" }), helloPrompt, spikeCall("cloud-stream", "teacher"), spikeAudit))}>Cloud stream</button>
        </div>
        {Object.entries(diagnostics).map(([label, result]) => (
          <div className="diagnostic" key={label}>
            <strong>{label}</strong> · {result.inferenceSource ?? "source missing"} · {Math.round(result.latencyMs)} ms
            {result.model && <span> · {result.model} · {result.attempts} request(s) · {Math.round(result.totalLatencyMs ?? 0)} ms total</span>}
            {result.text && <pre>{result.text}</pre>}
            {result.chunkSources && <pre>Chunk sources: {JSON.stringify(result.chunkSources)}</pre>}
          </div>
        ))}
      </section>

      <section>
        <h2>Synthetic dataset</h2>
        <p>{usableData ? "Both splits are ready for experiments." : "Each split needs at least three valid answers per class."}</p>
        <div className="table-scroll">
          <table>
            <thead><tr><th>Split</th><th>Status</th><th>Valid / total</th><th>Excluded</th><th>Repair attempted</th><th>Models</th><th>Attempts</th><th>Total latency</th></tr></thead>
            <tbody>{syntheticSplits.map(split => {
              const metrics = data?.teacherCalls?.[split];
              const status = data?.splitStatus[split];
              const started = status && (status.missing < status.total || status.repairAttempted || metrics);
              const exclusions = Object.entries(status?.excludedByReason ?? {}).flatMap(([reason, count]) =>
                count ? [`${reason.replaceAll("_", " ")} (${count})`] : [],
              );
              return <tr key={split}>
                <th scope="row">{split === "train" ? "Train" : "Validation"}</th>
                <td>{status?.usable ? "Ready" : started ? "Incomplete" : "Missing"}</td>
                <td>{status?.valid ?? 0} / {status?.total ?? 32}</td>
                <td>{exclusions.join(", ") || "—"}</td>
                <td>{status?.repairAttempted ? "Yes" : "No"}</td>
                <td>{metrics?.models.join(", ") ?? "—"}</td>
                <td>{metrics?.attempts ?? "—"}</td>
                <td>{metrics ? `${Math.round(metrics.totalLatencyMs).toLocaleString()} ms` : "—"}</td>
              </tr>;
            })}</tbody>
          </table>
        </div>
        <div className="controls">
          <label>Teacher model
            <select value={teacherModel} disabled={Boolean(job)} onChange={event => {
              try {
                setTeacherModel(saveTeacherModel(event.currentTarget.value));
              } catch (cause) {
                setError(describeError(cause));
              }
            }}>
              {teacherModels.map(model => <option key={model} value={model}>{model}</option>)}
            </select>
          </label>
          <button disabled={disabled || usableData} onClick={() => launch("Synthetic generation", async () => {
            await generateSynthetic(updateData, teacherModel);
          })}>Generate synthetic</button>
          <button disabled={disabled} onClick={() => launch("Teacher probe", async () => {
            setTeacherProbe([]);
            await probeTeachers(result => setTeacherProbe(current => [...current, result]));
          })}>Teacher probe</button>
          <button disabled={!data?.items.length || Boolean(job)} onClick={() => downloadJson("second-coder-synthetic.json", data)}>Download synthetic JSON</button>
          <label className="file-input">Load synthetic JSON
            <input type="file" accept=".json,application/json" disabled={Boolean(job)} onChange={event => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) launch("Synthetic import", async () => {
                const next = await parseSyntheticSet(await file.text());
                cacheSynthetic(next);
                updateData(next);
              });
            }} />
          </label>
          <button disabled={Boolean(job)} onClick={() => launch("Clear synthetic cache", async () => {
            clearSyntheticCache();
            updateData();
            setNotice("Synthetic cache cleared.");
          })}>Clear synthetic cache</button>
        </div>
        {(isProbingTeacher || teacherProbe.length > 0) && <TeacherProbeTable results={teacherProbe} running={isProbingTeacher} />}
        <p className="hint">Use fictional datasets exported by this harness. S7 sends training examples to the cloud teacher.</p>
      </section>

      <section>
        <h2>Experiments</h2>
        <p>Run S1 before other on-device calls for a cold measurement. Run S4 before S6, and S2 and S4 before S7.</p>
        <ul className="experiments">
          {Object.entries(experiments).map(([key, label]) => {
            const id = key as ExperimentId;
            const missingPrerequisites = (id === "S6" && !completed("S4")) ||
              (id === "S7" && (!completed("S2") || !completed("S4") || rewriteAttempts >= 2));
            return <li key={id}>
              <button disabled={!canMeasure || missingPrerequisites} onClick={() => measure(id)}>
                {id === "S7" && rewriteAttempts === 1 ? "Run S7 again" : `Run ${id}`}
              </button>
              <span>{label}</span>
            </li>;
          })}
        </ul>
        <button onClick={exportResults} disabled={Boolean(job)}>Export results JSON</button>
        <ResultTable results={results} />
      </section>

      <aside className="activity" aria-label="Run status">
        <p role="status">{job ? `Running ${job}${job in experiments ? ` · ${callCount} calls finished` : ""}` : notice || "Idle"}</p>
        {lastCall?.error && <p>Latest call: {[lastCall.error.code, lastCall.error.status, lastCall.error.message].filter(Boolean).join(" · ")}</p>}
        {error && <p role="alert">{[error.code, error.status, error.message].filter(Boolean).join(" · ")}</p>}
      </aside>
    </main>
  );
}

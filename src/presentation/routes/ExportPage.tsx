import { Download, Terminal } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Link } from "react-router";
import type { AppServices } from "../../application/services";
import type { MethodsStyle } from "../../application/ports/writer";
import { resultFiles } from "../../application/usecases/exportResults";
import { PageHero } from "../components/PageHero";
import { StartProject } from "../components/WorkspaceActions";
import { JudgeSignInPrompt } from "../components/JudgeSignIn";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardHeader } from "../components/ui/card";
import { useWorkspaceState } from "../state/workspace";
import { useServices } from "../viewmodels/context";
import { useCloudAccess } from "../viewmodels/useCloudAccess";
import { inferenceError } from "../viewmodels/inferenceError";
import { useProjects } from "../viewmodels/projects";

const descriptions: Record<(typeof resultFiles)[number], string> = {
  "labels.csv": "Row labels, sources and review decisions.",
  "certificate.json": "Reliability estimates, confidence intervals and provenance.",
  "codebook.json": "Codes, definitions and coding rules.",
  "compile_report.json": "Pre-flight calibration and prompt version history.",
  "ledger.json": "AI call metadata without response or prompt text.",
};

const ignoreConfigUpdates = () => () => {};

function Methods({ projectId }: { projectId: string }) {
  const { methods, connectivity, config } = useServices();
  const online = useSyncExternalStore(connectivity.subscribe, connectivity.isOnline);
  const draftEnabled = useSyncExternalStore(config.subscribe ?? ignoreConfigUpdates, methods.enabled);
  const cloudAllowed = useCloudAccess();
  const [template, setTemplate] = useState<Awaited<ReturnType<typeof methods.read>>>();
  const [result, setResult] = useState<Awaited<ReturnType<typeof methods.polish>>>();
  const [style, setStyle] = useState<MethodsStyle>("APA");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [draftFeedback, setDraftFeedback] = useState("");
  const [draftError, setDraftError] = useState("");
  const pending = useRef<AbortController>(null);

  useEffect(() => {
    let active = true;
    void methods.read(projectId).then(value => { if (active) setTemplate(value); },
      () => { if (active) setFeedback("Could not load the Methods paragraph."); });
    return () => {
      active = false;
      pending.current?.abort();
    };
  }, [methods, projectId]);

  async function generateDraft() {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setDraftFeedback("");
    setDraftError("");
    setResult(undefined);
    try {
      const next = await methods.polish(projectId, style, controller.signal);
      if (!controller.signal.aborted) {
        setTemplate(next.template);
        setResult(next);
      }
    } catch (cause) {
      if (!controller.signal.aborted) setDraftError(inferenceError(cause, "Draft generation failed (methods/draft-failed). Try again or copy the exact Methods paragraph."));
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function copy(text: string, target: "Methods paragraph" | "Draft") {
    const report = target === "Draft" ? setDraftFeedback : setFeedback;
    try {
      await navigator.clipboard.writeText(text);
      report(`${target} copied.`);
    } catch {
      report(`Could not copy the ${target === "Draft" ? "draft" : "paragraph"}.`);
    }
  }

  const draft = result?.draft;
  const warning = result?.warning ?? draftError;
  return <>
    <Card role="region" aria-label="Methods paragraph">
      <CardHeader className="flex flex-wrap items-center justify-between"><h2 className="font-display text-xl font-semibold">Methods paragraph</h2>
      {template && <Badge variant="device">Exact template</Badge>}</CardHeader>
      <CardContent className="grid grid-cols-[minmax(0,1fr)] gap-3">
        {template
          ? <p className="rounded-xl border border-border bg-surface p-4 leading-relaxed">{template.text}</p>
          : <p className="text-muted-foreground">{template === null ? "Import responses and save a codebook to generate Methods." : "Reading project results…"}</p>}
        {feedback && <p role="status" className="text-sm">{feedback}</p>}
        {template && <div className="flex flex-wrap items-end gap-3">
          <Button variant="outline" onClick={() => void copy(template.text, "Methods paragraph")}>Copy Methods</Button>
          {draftEnabled && cloudAllowed && <>
            <label className="grid gap-1 text-sm">
              Draft style
              <select className="rounded-md border border-input bg-surface px-2 py-2" value={style} disabled={busy}
                onChange={event => {
                  setStyle(event.target.value === "plain" ? "plain" : "APA");
                  setResult(undefined);
                  setDraftError("");
                }}>
                <option value="APA">APA</option>
                <option value="plain">Plain English</option>
              </select>
            </label>
            <Button disabled={busy || !online} onClick={() => void generateDraft()}>{busy ? "Generating draft…" : "Generate draft"}</Button>
          </>}
        </div>}
        {template && !cloudAllowed && <JudgeSignInPrompt detail="Sign in to generate an optional Methods draft." />}
      </CardContent>
    </Card>
    {(draft || warning) && <Card className={draft?.source === "in_cloud" ? "cloud-panel" : undefined} role="region" aria-label={draft?.source === "on_device" ? "On-device draft" : "AI draft"}>
      <CardHeader>
        <h2 className="text-xl font-semibold">{draft?.source === "on_device" ? "On-device draft" : "AI draft"}</h2>
        {draft && <Badge variant={draft.source === "in_cloud" ? "cloud" : "device"}>AI draft{draft.source === "in_cloud" && " (cloud)"} · numbers checked</Badge>}
      </CardHeader>
      <CardContent className="grid grid-cols-[minmax(0,1fr)] gap-3">
        {warning && <p role={draftError ? "alert" : "status"}>{warning}</p>}
        {draft && <>
          <p className="text-sm">
            {draft.source === "on_device" ? "Wording was rewritten by Gemini Nano." : "Wording was rewritten by a cloud model."}
            {" Only numbers, symbols and names were checked. The meaning may have changed. Compare it with the exact paragraph above before using it."}
          </p>
          <p className="whitespace-pre-wrap">
            {draft.changes.map(({ kind, text }, index) => kind === "equal" ? <span key={index}>{text}</span>
              : kind === "insert" ? <ins key={index} className="rounded bg-device-surface text-device underline">
                <span className="sr-only">Inserted </span>{text}
              </ins> : <del key={index} className="rounded bg-danger-surface text-danger line-through">
                <span className="sr-only">Deleted </span>{text}
              </del>)}
          </p>
          {result?.template.lockedDisclosures && <p>{result.template.lockedDisclosures}</p>}
          <Button className="w-fit" variant="outline" onClick={() => void copy(draft.text, "Draft")}>Copy draft</Button>
          {draftFeedback && <p role="status" className="text-sm">{draftFeedback}</p>}
        </>}
      </CardContent>
    </Card>}
  </>;
}

function ProjectExport({ projectId }: { projectId: string }) {
  const { results } = useServices();
  const recordExport = useWorkspaceState(state => state.recordExport);
  const [availability, setAvailability] = useState<Awaited<ReturnType<AppServices["results"]["read"]>>>();
  const [includeText, setIncludeText] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void results.read(projectId).then(value => { if (active) setAvailability(value); },
      () => { if (active) setError("Could not read local results."); });
    return () => { active = false; };
  }, [projectId, results]);

  async function download(name: (typeof resultFiles)[number]) {
    setError("");
    try {
      await results.download(projectId, name, { includeText });
      if (name === "labels.csv" || name === "certificate.json") recordExport(projectId);
    } catch {
      setError(`Could not download ${name}.`);
    }
  }

  return <>
    <Card>
      <CardHeader><h2 className="font-display text-xl font-semibold">Results files</h2></CardHeader>
      <CardContent className="grid grid-cols-[minmax(0,1fr)] gap-3">
        {availability && !availability.enabled["labels.csv"] && <div className="space-y-2">
          <p>There are no coded labels to export yet.</p>
          <Button asChild variant="outline"><Link to="/coding">Go to Coding</Link></Button>
        </div>}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={includeText} onChange={event => setIncludeText(event.target.checked)} />
          Include response text
        </label>
        {includeText && availability?.responseTextWarning && <p role="alert" className="text-sm text-synthetic-foreground">{availability.responseTextWarning}</p>}
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {resultFiles.map(name => <li key={name} className="grid content-between gap-3 rounded-xl border border-border bg-surface p-4">
            <Button variant="outline" size="sm" className="w-fit font-mono" disabled={!availability?.enabled[name]}
              onClick={() => void download(name)}><Download aria-hidden /> {name}</Button>
            <p className="text-xs text-muted-foreground">{descriptions[name]}</p>
          </li>)}
        </ul>
        {availability && !availability.enabled["certificate.json"] && <p className="text-sm text-muted-foreground">
          Submit the independent gold round on the <Link className="underline" to="/reliability">Reliability</Link> page to export a certificate.
        </p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </CardContent>
    </Card>
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,0.42fr)]">
      <div className="grid gap-5"><Methods projectId={projectId} /></div>
      <Card className="device-panel">
        <CardHeader><h2 className="flex items-center gap-2 font-display text-xl font-semibold"><Terminal size={20} aria-hidden /> Check κ yourself</h2></CardHeader>
        <CardContent className="text-sm text-foreground">
          Use <code>analysis/verify_kappa.py</code> with <code>labels.csv</code> and <code>certificate.json</code> to reproduce the agreement statistics.
        </CardContent>
      </Card>
    </div>
  </>;
}

export function ExportPage() {
  const { active } = useProjects();
  return <div className="grid gap-6">
    <PageHero step={7} name="Export" tagline="Hand your reviewers the receipts." lead="Download local results and prepare a Methods paragraph." />
    {active ? <ProjectExport key={active.id} projectId={active.id} />
      : <StartProject />}
  </div>;
}

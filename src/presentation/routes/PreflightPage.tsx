import { useEffect, useState, useSyncExternalStore } from "react";
import { Link } from "react-router";
import type { PreflightProgress, PreflightStage } from "../../application/ports/preflight";
import { PageHero } from "../components/PageHero";
import { PreflightLoop } from "../components/PreflightCharts";
import { StartProject } from "../components/WorkspaceActions";
import { RecordedPreflightResults } from "../components/RecordedPreflightResults";
import { InferenceBadge } from "../components/InferenceBadge";
import { JudgeSignInPrompt } from "../components/JudgeSignIn";
import { PreflightResults } from "../components/PreflightResults";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardHeader } from "../components/ui/card";
import { cn } from "../lib/utils";
import { useServices } from "../viewmodels/context";
import { useCloudAccess } from "../viewmodels/useCloudAccess";
import { useProjects } from "../viewmodels/projects";
import { nanoLabels, useNano } from "../viewmodels/useNano";
import { useRecordedPreflight } from "../viewmodels/useRecordedPreflight";
import { usePreflight } from "../viewmodels/usePreflight";

const noConfigUpdates = () => () => {};

function PreflightHeading({ tagline = "Stress-test your codebook with fictional answers." }: { tagline?: string }) {
  return <PageHero step={3} name="Pre-flight" tagline={tagline} lead="Stress-test your codebook before coding survey responses." />;
}

const steps: [PreflightStage, string][] = [
  ["generate", "Generate stress set"], ["code", "Code stress answers"], ["weak", "Find weak codes"],
  ["rewrite", "Rewrite weak codes"], ["recheck", "Re-check"], ["threshold", "Choose threshold"],
];

function Progress({ progress }: { progress?: PreflightProgress }) {
  const stage = progress?.stage ?? "generate";
  const index = steps.findIndex(([key]) => key === stage);
  const rate = progress?.rowsPerSecond;
  const showRate = (stage === "code" || stage === "recheck") && progress?.source === "on_device" &&
    rate !== undefined && Number.isFinite(rate) && rate > 0;
  return <div className="grid gap-3">
    <ol aria-label="Pre-flight stages" className="grid gap-2 sm:grid-cols-3">
      {steps.map(([key, name], i) => <li key={key} aria-current={key === stage ? "step" : undefined}
        className={cn("rounded-lg border px-3 py-2 text-sm",
          i === index ? "border-primary bg-secondary font-semibold text-primary" : "border-border text-muted-foreground")}>
        {name} · {i < index ? "Done" : i === index ? "Current" : "Pending"}
      </li>)}
    </ol>
    <div className="flex flex-wrap items-center gap-2 text-sm" role="status">
      {progress?.wait === "offline" && <span>Waiting for an internet connection</span>}
      {progress?.wait === "paused" && <span>Paused</span>}
      <InferenceBadge source={progress?.source} standIn={progress?.standIn} />
      {progress?.model && <Badge variant="outline" className="font-mono">{progress.model}</Badge>}
      {!!progress?.iteration && <span>Prompt v{progress.iteration}</span>}
    </div>
    {!!progress?.rowsTotal && <div className="grid gap-1 text-sm" role="status">
      <span>{progress.rowsDone} / {progress.rowsTotal} answers{showRate && ` · ${rate.toFixed(2)} rows/s`}</span>
      <progress aria-label="Answers processed in the current stage" className="w-full accent-primary"
        max={progress.rowsTotal} value={progress.rowsDone} />
    </div>}
  </div>;
}

function TeacherStatus() {
  const { preflight } = useServices();
  const until = useSyncExternalStore(preflight.subscribeTeacherCircuit, preflight.teacherFallbackUntil);
  const [expired, setExpired] = useState(0);
  useEffect(() => {
    if (!until) return;
    const timer = setTimeout(() => setExpired(until), Math.max(0, until - Date.now()));
    return () => clearTimeout(timer);
  }, [until]);
  return until > expired && <Badge role="status" className="bg-synthetic-surface text-synthetic-foreground">
    Using fallback model (primary unavailable)
  </Badge>;
}

function ProjectPreflight({ projectId, isDemo }: { projectId: string; isDemo: boolean }) {
  const nano = useNano();
  const cloudAllowed = useCloudAccess();
  const { connectivity, config } = useServices();
  const target = useSyncExternalStore(config.subscribe ?? noConfigUpdates, () => config.get().compile_target_val_acc);
  const online = useSyncExternalStore(connectivity.subscribe, connectivity.isOnline);
  const state = usePreflight(projectId);
  const { head, report, activeId, pending, recordedActive } = state.loaded ?? {};
  const recording = useRecordedPreflight(isDemo);
  const [showRecorded, setShowRecorded] = useState<boolean>();
  const nanoUnavailable = nano.state.kind !== "ready" && nano.state.kind !== "checking";
  const replayVisible = showRecorded ?? (!cloudAllowed || nanoUnavailable);
  const calibrationMatches = recording?.portablePrompt && recording.deviceSource === "on_device" &&
    head?.hash === recording.codebookHash && !report;
  const calibrationAvailable = calibrationMatches && !pending && !state.running;
  const testing = state.progress?.stage === "code" || state.progress?.stage === "recheck";
  const source = state.running ? (testing ? state.progress?.source : undefined)
    : report?.deviceSource ?? (replayVisible ? recording?.deviceSource : undefined);
  return <>
    <PreflightHeading tagline={source === "on_device" ? "The cloud teaches. Nano takes the test."
      : source === "in_cloud" || source === "mixed" ? "The cloud teaches. The stand-in can test fictional answers." : undefined} />
    <PreflightLoop />
    <Card>
      <CardHeader>
        {head && <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold">{head.json.name}</span>
          <Badge variant="outline" className="font-mono">Codebook v{head.version} · {head.hash.slice(0, 8)}</Badge>
        </div>}
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary">Nano {nanoLabels[nano.state.kind]}</Badge>
          {cloudAllowed && <TeacherStatus />}
          {cloudAllowed && !state.running && nanoUnavailable && <InferenceBadge standIn />}
        </div>
        <p className="text-sm text-muted-foreground">The cloud receives only the codebook and fictional answers. Imported survey responses stay on this device.</p>
      </CardHeader>
      <CardContent className="grid gap-4">
        {!cloudAllowed && <JudgeSignInPrompt detail={isDemo
          ? pending && calibrationMatches ? "Discard the paused run to use recorded calibration."
            : calibrationAvailable ? "You can use recorded calibration with the demo." : undefined
          : "Judges sign in to run pre-flight on your codebook."} />}
        {state.running ? <>
          <Progress progress={state.progress} />
          <div className="flex flex-wrap gap-2">
            <Button onClick={state.togglePause} variant="outline">{state.paused ? "Resume" : "Pause after current call"}</Button>
            <Button onClick={state.cancel} variant="ghost">Cancel pre-flight</Button>
          </div>
        </> : pending ? <>
          <p role="status">{!online && pending.stage ? "Paused — waiting for network" : "Paused — ready to resume"}</p>
          <div className="flex flex-wrap gap-2">
            {cloudAllowed && <Button onClick={() => void state.run()} disabled={state.activating || nano.state.kind === "checking"}>Resume</Button>}
            <Button variant="ghost" onClick={() => void state.discardSaved()} disabled={state.activating}>Discard pre-flight</Button>
          </div>
        </> : state.loaded && !head
          ? <div className="space-y-2"><p>Save a codebook to run pre-flight.</p><Button asChild><Link to="/codebook">Go to Codebook</Link></Button></div>
          : cloudAllowed && <Button className="w-fit" onClick={() => void state.run()} disabled={!head || state.activating || nano.state.kind === "checking"}>
            {report ? "Run pre-flight again" : "Run pre-flight"}
          </Button>}
        {activeId && !report &&
          <Button asChild variant="outline" className="w-fit"><Link to="/coding">Continue to Coding</Link></Button>}
        {recording && <div className="flex flex-wrap gap-2">
          <Button variant="outline" aria-expanded={replayVisible} onClick={() => setShowRecorded(!replayVisible)}>
            {replayVisible ? "Hide recorded run" : "Show recorded run"}
          </Button>
          {calibrationAvailable && <Button variant="outline" onClick={() => void state.activateRecorded(recording)}
            disabled={state.activating || recordedActive}>{recordedActive ? "Recorded calibration active" : "Use recorded calibration"}</Button>}
        </div>}
        {state.failure && <p role="alert" className="text-sm text-destructive">
          {state.failure.message}
          {state.failure.cloudUnavailable && calibrationMatches && !recordedActive && (pending
            ? " To use the demo’s recorded calibration, select Discard pre-flight, then Use recorded calibration."
            : " You can also select Use recorded calibration.")}
        </p>}
      </CardContent>
    </Card>
    {report && !state.running && <PreflightResults report={report} target={target} activeId={activeId ?? null}
      activating={state.activating} activate={() => void state.activate()}
      next={<Button asChild variant="outline"><Link to="/coding">Continue to Coding</Link></Button>} />}
    {recording && replayVisible && <RecordedPreflightResults report={recording} target={target} />}
  </>;
}

export function PreflightPage() {
  const { active } = useProjects();
  return <div className="grid gap-6">
    {active ? <ProjectPreflight key={active.id} projectId={active.id} isDemo={active.kind === "DEMO"} />
      : <><PreflightHeading /><PreflightLoop /><StartProject /></>}
  </div>;
}

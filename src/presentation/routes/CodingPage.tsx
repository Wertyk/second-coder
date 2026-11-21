import { Link } from "react-router";
import { demoCloudSignInMessage } from "../../application/ports/cloudAccess";
import type { CodingSnapshot } from "../../application/usecases/runCodingJob";
import { NanoSetupLink, StartProject } from "../components/WorkspaceActions";
import { PageHero } from "../components/PageHero";
import { CodingVisuals } from "../components/CodingVisuals";
import { batchGrid, codingTagline } from "../lib/fieldCharts";
import { CodingResults, CodingReview } from "../components/CodingResults";
import { InferenceBadge } from "../components/InferenceBadge";
import { JudgeSignInPrompt } from "../components/JudgeSignIn";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card";
import { useCoding } from "../viewmodels/useCoding";
import { useCloudAccess } from "../viewmodels/useCloudAccess";
import { nanoLabels, useNano } from "../viewmodels/useNano";
import { useProjects } from "../viewmodels/projects";

const percentage = (value: number) => (value * 100).toFixed(1) + "%";

function Progress({ snapshot, cells, stage }: { snapshot: CodingSnapshot; cells: ReturnType<typeof batchGrid>; stage?: string }) {
  const { coded, rows, rate, coverage, queue, run } = snapshot;
  const remaining = rate > 0 ? Math.ceil((rows.length - coded) / rate) : null;
  const eta = remaining === null ? "—" : remaining < 60 ? `${remaining}s` : `${Math.floor(remaining / 60)}m ${remaining % 60}s`;
  return <div className="grid gap-3">
    <div aria-live="polite" className="grid gap-1 text-sm">
      <p className="font-semibold">{coded.toLocaleString()} / {rows.length.toLocaleString()} rows coded</p>
      <p>{rate.toFixed(2)} rows/s · ETA {eta} · {percentage(coverage)} auto-accepted · {queue.length} to review</p>
      {stage && <p>{stage}</p>}
    </div>
    <CodingVisuals snapshot={snapshot} cells={cells} />
    {!!run?.batches.length && <details className="rounded-lg border p-3 text-sm">
      <summary className="cursor-pointer">
        <span className="inline-flex flex-wrap items-center gap-2">
          Completed batches ({run.batches.length})
          <InferenceBadge source={run.batches.at(-1)?.sources.includes("on_device") ? "on_device" : undefined} />
          {run.batches.at(-1)?.sources.includes("in_cloud") && <InferenceBadge source="in_cloud" />}
        </span>
      </summary>
      <ol className="mt-2 grid max-h-48 gap-1 overflow-y-auto" aria-label="Completed batches" tabIndex={0}>
        {run.batches.map((batch, index) => <li key={index} className="flex flex-wrap items-center gap-2">
          Batch {index + 1} · {batch.rows} {batch.rows === 1 ? "row" : "rows"}
          <InferenceBadge source={batch.sources.includes("on_device") ? "on_device" : undefined} />
          {batch.sources.includes("in_cloud") && <InferenceBadge source="in_cloud" />}
          {batch.sources.includes("rule") && <Badge variant="outline">Rule</Badge>}
          {!batch.sources.length && <span>Result source unknown</span>}
        </li>)}
      </ol>
    </details>}
  </div>;
}

const stages = {
  starting: "Preparing to code",
  running: "Coding",
  waiting: "Waiting for a connection to code fictional responses in the cloud",
  pausing: "Pausing",
  cancelling: "Cancelling",
};
const statuses = {
  running: "Interrupted or running in another tab",
  paused: "Paused",
  failed: "Interrupted after a coding error",
  cancelled: "Cancelled",
  completed: "Completed",
};

function CodingHeading({ tagline = codingTagline([], false, false) }: { tagline?: string }) {
  return <PageHero step={4} name="Coding" tagline={tagline} lead="Code your survey responses and review flagged answers." />;
}

function ProjectCoding({ projectId, kind }: { projectId: string; kind: "REAL" | "DEMO" }) {
  const nano = useNano();
  const cloudAllowed = useCloudAccess();
  const state = useCoding(projectId);
  const { snapshot, live } = state;
  const own = live?.projectId === projectId ? live : null;
  const run = snapshot?.run;
  const prompt = snapshot?.prompt;
  const threshold = prompt?.threshold;
  const resumable = !!run && ["running", "paused", "failed"].includes(run.status);
  const nanoBlocked = kind === "REAL" && nano.state.kind !== "ready";
  const demoBlocked = kind === "DEMO" && !cloudAllowed && nano.state.kind !== "ready";
  const ready = !live && !nanoBlocked && !demoBlocked && !!snapshot?.rows.length;
  const stage = own ? stages[own.stage] : run && statuses[run.status];
  const cells = run ? batchGrid(run.plan.length, run.batches) : [];
  const hasCloudSource = cells.includes("cloud") || cells.includes("mixed");
  const guardedRunning = own?.stage === "running" && nano.state.kind === "ready" && !hasCloudSource
    && (kind === "REAL" || !cloudAllowed || !state.online);
  const standIn = kind === "DEMO" && cloudAllowed && nano.state.kind !== "ready" && nano.state.kind !== "checking"
    && run?.status !== "completed";

  return <>
    <CodingHeading tagline={codingTagline(kind === "REAL" && hasCloudSource ? [] : cells, guardedRunning, standIn)} />
    {!state.online && <p role="status" className="rounded-lg border border-synthetic-border bg-synthetic-surface p-3 text-sm text-synthetic-foreground">
      {nano.state.kind !== "ready" ? "Offline — cloud coding waits for a connection"
        : cloudAllowed ? "Offline — coding continues on this device; cloud steps are queued" : "Offline — Nano coding continues on this device"}
    </p>}
    <Card>
      <CardHeader>
        <CardTitle>Coding run</CardTitle>
        <div className="flex flex-wrap items-center gap-2">
          {prompt && <Badge variant="outline" title={prompt.id}>Prompt v{prompt.version}{prompt.calibrationSource === "recorded" && " · Recorded calibration"}</Badge>}
          <Badge variant="secondary">Nano {nanoLabels[nano.state.kind]}</Badge>
          {(standIn || hasCloudSource) && <InferenceBadge source="in_cloud" standIn={kind === "DEMO"} />}
        </div>
        {threshold && <p className="text-sm">
          Auto-accept {threshold.levels.length ? threshold.levels.join(", ") : "none"}
          {threshold.pooledAcc !== null && ` (${percentage(threshold.pooledAcc)} on stress set)`}
        </p>}
        {snapshot && !snapshot.active && !resumable &&
          <div className="space-y-2"><p className="text-sm">No active prompt. Activate a prompt to start coding.</p><Button asChild variant="outline"><Link to="/pre-flight">Go to Pre-flight</Link></Button></div>}
        {nanoBlocked && <p className="text-sm">Real-data coding requires Nano to be ready. <NanoSetupLink /></p>}
      </CardHeader>
      <CardContent className="grid gap-4">
        {demoBlocked && nano.state.kind !== "checking" && <div className="grid gap-2">
          <JudgeSignInPrompt detail={demoCloudSignInMessage} />
          <NanoSetupLink />
        </div>}
        <div className="flex flex-wrap gap-2">
          {resumable || own ? <>
            {own ? <Button variant="outline" disabled={!["running", "waiting"].includes(own.stage)} onClick={state.pause}>
              Pause after current batch
            </Button> : <Button disabled={!ready} onClick={() => void state.resume()}>Resume</Button>}
            <Button variant="ghost" disabled={own?.stage === "cancelling" || (!!live && !own)} onClick={() => void state.cancel()}>Cancel</Button>
          </> : <Button disabled={!ready || !snapshot?.active || run?.status === "completed"} onClick={() => void state.start()}>
            {run?.status === "cancelled" ? "Continue cancelled run" : "Start coding"}
          </Button>}
        </div>
        {snapshot && !run && snapshot.active && <p>Start coding to label the imported responses.</p>}
        {run?.status === "completed" && <Button asChild variant="outline" className="w-fit"><Link to="/reliability">Continue to Reliability</Link></Button>}
        {snapshot ? <Progress snapshot={snapshot} cells={cells} stage={stage} /> : !state.error && <p>Reading local responses…</p>}
        {state.error && <p role="alert" className="text-sm text-destructive">{state.error}</p>}
      </CardContent>
    </Card>
    {snapshot && run && <>
      <CodingReview queue={snapshot.queue} codes={snapshot.codes} reviewedCount={snapshot.reviewedCount}
        busy={state.reviewing} review={(id, code) => void state.review(id, code)} />
      <CodingResults key={run.id} results={snapshot.results} />
    </>}
  </>;
}

export function CodingPage() {
  const { active } = useProjects();
  return <div className="grid gap-6">
    {active ? <ProjectCoding key={active.id} projectId={active.id} kind={active.kind} />
      : <><CodingHeading /><StartProject /></>}
  </div>;
}

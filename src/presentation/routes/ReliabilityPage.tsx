import { useRef, useState, useSyncExternalStore } from "react";
import { Link } from "react-router";
import type { Project } from "../../application/ports/repositories";
import { ReliabilityError } from "../../application/usecases/requestAudit";
import { PageHero } from "../components/PageHero";
import { NanoSetupLink } from "../components/WorkspaceActions";
import { JudgeSignInPrompt } from "../components/JudgeSignIn";
import { inferenceError } from "../viewmodels/inferenceError";
import { useNano } from "../viewmodels/useNano";
import { ReliabilityCertificate } from "../components/reliability/Certificate";
import { CloudAudit } from "../components/reliability/CloudAudit";
import { Disagreements } from "../components/reliability/Disagreements";
import { GoldRound } from "../components/reliability/GoldRound";
import { Button } from "../components/ui/button";
import { Card, CardContent } from "../components/ui/card";
import { useServices } from "../viewmodels/context";
import { useCloudAccess } from "../viewmodels/useCloudAccess";
import { useProjects } from "../viewmodels/projects";
import { useReliability } from "../viewmodels/useReliability";

function ReliabilityHeading({ humanGold }: { humanGold: boolean }) {
  return <PageHero step={5} name="Reliability" tagline="A reliability certificate, not a vibe." lead={humanGold
    ? "Measure agreement with independent human labels and resolve disagreements."
    : "Measure agreement with reference labels and resolve disagreements."} />;
}

function ProjectReliability({ project }: { project: Project }) {
  const { reliability, requestAudit, config, connectivity, fileSink, runtime } = useServices();
  useSyncExternalStore(runtime.subscribe, runtime.state);
  const cloudAllowed = useCloudAccess();
  const nano = useNano();
  const nanoBlocked = project.kind === "REAL" && nano.state.kind !== "ready";
  const { state, failed } = useReliability(project.id);
  const online = useSyncExternalStore(connectivity.subscribe, connectivity.isOnline);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);

  async function perform(action: () => Promise<unknown>, fallback = "The reliability change could not be saved.") {
    if (pending.current) return false;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
      return true;
    } catch (cause) {
      const blocked = cause instanceof Error && "code" in cause && cause.code === "real-text-in-cloud-prompt";
      setError(cause instanceof ReliabilityError ? cause.message
        : blocked ? "The audit was blocked because the request matched a survey response outside the approved preview (real-text-in-cloud-prompt)." : inferenceError(cause, fallback));
      return false;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const source = state?.sample?.source;
  const heading = <ReliabilityHeading humanGold={source ? source !== "ai_reviewed" : project.kind === "REAL"} />;
  if (failed) return <>{heading}<p role="alert" className="text-destructive">Reliability data could not be read from local storage.</p></>;
  if (!state) return <>{heading}<p role="status" className="text-muted-foreground">Reading local reliability data…</p></>;
  const settings = config.get();

  return <>
    {heading}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {nanoBlocked && !state.certificate ? <Card><CardContent className="space-y-3">
      <h2 className="text-base font-semibold">Gold labeling needs Nano</h2>
      <p>Real-data gold labeling is blocked until Nano is ready. <NanoSetupLink /></p>
    </CardContent></Card> : !state.sample ? <Card><CardContent className="space-y-3">
      <h2 className="text-base font-semibold">Gold sample</h2>
      <p className="text-sm text-muted-foreground">Draw a reproducible random sample and label it independently. Use the same codebook version for gold labeling and Coding.</p>
      {state.book ? <Button disabled={busy} onClick={() => void perform(() => reliability.drawGoldSample(project.id))}>Draw gold sample</Button>
        : <Button asChild><Link to="/codebook">Save a codebook</Link></Button>}
    </CardContent></Card> : !state.certificate ? <GoldRound view={state} busy={busy}
      record={(id, code) => void perform(() => reliability.recordGoldLabel(project.id, id, code))}
      submit={() => void perform(() => reliability.completeIndependentRound(project.id))} />
      : <>
        <ReliabilityCertificate certificate={state.certificate} minimum={settings.kappa_min_acceptable} />
        <Button asChild variant="outline" className="w-fit"><Link to="/export">Continue to Export</Link></Button>
        <Disagreements view={state} busy={busy} readOnly={nanoBlocked}
          resolve={(id, resolution, code) => void perform(() => reliability.resolveDisagreement(project.id, id, resolution, code))} />
        {!cloudAllowed ? <JudgeSignInPrompt detail="Sign in to run the consented cloud audit." />
          : settings.feature_auditor_enabled ? <CloudAudit rows={state.auditRows} max={settings.audit_max_sample} online={online} busy={busy}
          run={confirmation => perform(() => requestAudit(project.id, confirmation), "The cloud audit could not finish (audit/failed). Preview and confirm again to retry.")} />
          : <p className="text-sm text-muted-foreground">Cloud audit is disabled.</p>}
      </>}
    {import.meta.env.DEV && project.kind === "DEMO" && state.sample && state.progress === state.sample.size &&
      <Button variant="outline" disabled={busy} onClick={() => void perform(async () => {
        const csv = await reliability.exportGold(project.id);
        if (!csv) throw new ReliabilityError("The completed demo gold sample is unavailable.");
        fileSink.download("gold.csv", csv, "text/csv");
      })}>Export gold.csv</Button>}
  </>;
}

export function ReliabilityPage() {
  const { active, state } = useProjects();
  return <div className="space-y-6">
    {active ? <ProjectReliability key={active.id} project={active} /> : <>
      <ReliabilityHeading humanGold={false} />
      {state.kind === "loading" ? <p role="status">Reading local projects…</p>
        : <Card><CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">Import responses or load the demo to begin.</p>
          <Button asChild><Link to="/data">Go to Data</Link></Button>
        </CardContent></Card>}
    </>}
  </div>;
}

import { Check } from "lucide-react";
import { useEffect, useState } from "react";
import { NavLink } from "react-router";
import type { Project } from "../../application/ports/repositories";
import { useWorkspaceState } from "../state/workspace";
import { useServices } from "../viewmodels/context";

type Steps = {
  project: boolean;
  codebook: boolean;
  preflight: boolean;
  coding: boolean;
  reliability: boolean;
  preflightBlocked?: string;
  preflightNote?: string;
  codingBlocked?: string;
  exported: boolean;
};

function StepsList({ project, codebook, preflight, coding, reliability, preflightBlocked, preflightNote, codingBlocked, exported }: Steps) {
  const steps = [
    { label: "Data", path: "/data", done: project },
    { label: "Codebook", path: "/codebook", done: codebook, blocked: !project && "Import data or load the demo" },
    { label: "Pre-flight", path: "/pre-flight", done: preflight, blocked: !codebook ? "Save a codebook" : preflightBlocked, note: preflightNote },
    { label: "Coding", path: "/coding", done: coding, blocked: codingBlocked ?? (!preflight && "Activate a pre-flight prompt") },
    { label: "Reliability", path: "/reliability", done: reliability, blocked: !coding && "Complete a coding run" },
    { label: "Export", path: "/export", done: exported, blocked: !project && "Import data or load the demo",
      note: project && !reliability && "Certificate pending" },
  ];
  const current = steps.find(({ done, blocked }) => !done && !blocked)?.label;
  const workflow = [...steps.slice(0, -1), { label: "Ledger", path: "/ledger", done: false, blocked: false, note: undefined }, steps[steps.length - 1]];
  return <nav aria-label="Workspace">
    <ol aria-label="Project steps" aria-live="polite" className="grid gap-1 grid-cols-2 lg:grid-cols-1">
      {workflow.map(({ label, path, done, blocked, note }, index) => {
        const status = done ? "Done" : blocked ? `Blocked · ${blocked}` : label === "Ledger" ? "Available" : "Current";
        return <li key={path} aria-current={label === current ? "step" : undefined} className="side-step">
          <NavLink to={path} className="side-link" aria-describedby={`step-status-${index}`}>
            <span aria-hidden="true" className="step-marker" data-done={done || undefined}>
              {done ? <Check size={14} /> : String(index + 1).padStart(2, "0")}
            </span>
            <span className="min-w-0 font-semibold">{label}</span>
          </NavLink>
          <span id={`step-status-${index}`} className="side-step-note">{status}{note && ` · ${note}`}</span>
        </li>;
      })}
    </ol>
  </nav>;
}

export function StepGuide({ project, nanoReady, cloudAllowed }: { project?: Project; nanoReady: boolean; cloudAllowed: boolean }) {
  const { coding, reliability } = useServices();
  const projectId = project?.id;
  const exported = useWorkspaceState(state => projectId ? !!state.exportedProjects[projectId] : false);
  const [progress, setProgress] = useState<{ id: string; preflight: boolean; coding: boolean }>();
  const [certificate, setCertificate] = useState<{ id: string; available: boolean }>();
  useEffect(() => {
    if (!projectId) return;
    return coding.subscribe(projectId, snapshot => setProgress({
      id: projectId, preflight: !!snapshot.active, coding: snapshot.run?.status === "completed",
    }), () => {});
  }, [coding, projectId]);
  useEffect(() => {
    if (!projectId) return;
    return reliability.subscribe(projectId, view => setCertificate({ id: projectId, available: !!view.certificate }), () => {});
  }, [reliability, projectId]);

  const preflight = progress?.id === projectId && !!progress?.preflight;
  return <StepsList project={!!project} codebook={!!project?.activeCodebookId} preflight={preflight}
    coding={progress?.id === projectId && !!progress?.coding} exported={exported}
    reliability={certificate?.id === projectId && !!certificate?.available}
    preflightBlocked={project?.kind === "REAL" && !cloudAllowed ? "Judge sign-in required" : undefined}
    preflightNote={project?.kind === "DEMO" && !cloudAllowed && !preflight ? "Recorded calibration or judge sign-in" : undefined}
    codingBlocked={project && !nanoReady ? project.kind === "REAL" ? "Coding needs Nano for real data"
      : !cloudAllowed ? "Set up Nano or sign in" : undefined : undefined} />;
}

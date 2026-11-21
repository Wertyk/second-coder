import { Suspense, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Outlet, useLocation } from "react-router";
import {
  Cpu, FlaskConical, ShieldCheck, Wifi, WifiOff,
} from "lucide-react";
import { NanoCard } from "../components/NanoCard";
import { Onboarding } from "../components/Onboarding";
import { JudgeAccountControl, JudgeSignInDialog } from "../components/JudgeSignIn";
import { StepGuide } from "../components/StepGuide";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { cn } from "../lib/utils";
import { useWorkspaceState } from "../state/workspace";
import { ProjectsProvider, useProjects } from "../viewmodels/projects";
import { useServices } from "../viewmodels/context";
import { useLedger } from "../viewmodels/useLedger";
import { useCloudAccess } from "../viewmodels/useCloudAccess";
import { nanoLabels, useNano } from "../viewmodels/useNano";

function Navigation({ nano, cloudAllowed }: { nano: ReturnType<typeof useNano>; cloudAllowed: boolean }) {
  const { active } = useProjects();
  return (
    <aside className="workspace-sidebar">
      <div className="flex items-center gap-3">
        <svg width="40" height="40" viewBox="0 0 40 40" className="shrink-0" aria-hidden="true">
          <rect x="1" y="1" width="38" height="38" rx="11" className="fill-device-surface stroke-device-border" />
          <circle cx="20" cy="20" r="9" fill="none" strokeWidth="2" className="stroke-device" />
          <circle cx="20" cy="20" r="3" className="fill-device" />
          <path d="M20 7v5m0 16v5M7 20h5m16 0h5" strokeWidth="1.5" className="stroke-device" />
        </svg>
        <div>
          <div className="font-display text-lg leading-tight font-bold">Second Coder</div>
          <div className="text-xs text-tertiary">Survey coding workspace</div>
        </div>
      </div>
      <div className={cn("min-w-0 rounded-xl border p-3", active?.kind === "DEMO" ? "synthetic-panel" : "border-border bg-surface")}>
        {active ? <>
          <p className="font-semibold text-foreground">{active.name}</p>
          <p className={cn("mt-1 text-xs", active.kind === "REAL" && "text-device")}>
            {active.kind === "DEMO" ? "Fictional demo" : "Real data"}
            {typeof active.rowCount === "number" && ` · ${active.rowCount.toLocaleString()} rows`}
          </p>
        </> : <p className="text-sm text-tertiary">No active project</p>}
      </div>
      <StepGuide project={active} nanoReady={nano.state.kind === "ready"} cloudAllowed={cloudAllowed} />
      <div className="device-panel mt-auto grid gap-2 rounded-xl border p-3">
        <div className="flex flex-wrap items-center gap-2">
          <Cpu size={19} aria-hidden className="shrink-0" />
          <p className="font-display font-semibold">Gemini Nano</p>
          <Badge variant={nano.state.kind === "ready" ? "default" : "outline"} className="ml-auto">{nanoLabels[nano.state.kind]}</Badge>
        </div>
        <p className="text-xs text-muted-foreground">On-device model</p>
      </div>
    </aside>
  );
}

function StatusBar({ nano, showGuide }: { nano: ReturnType<typeof useNano>; showGuide(): void }) {
  const { connectivity } = useServices();
  const online = useSyncExternalStore(connectivity.subscribe, connectivity.isOnline);
  const ledger = useLedger();
  const open = useWorkspaceState(state => state.nanoSetupOpen);
  const setOpen = useWorkspaceState(state => state.setNanoSetupOpen);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => { if (open) panel.current?.focus(); }, [open]);
  const summary = ledger.state.kind === "ready" ? ledger.state.value.summary : undefined;
  return (
    <header className="workspace-header" onKeyDown={event => {
      if (event.key === "Escape" && open) {
        setOpen(false);
        trigger.current?.focus();
      }
    }}>
      <div className="flex min-w-0 items-start gap-3 text-sm font-medium" aria-live="polite">
        <span className="device-panel grid size-11 shrink-0 place-items-center rounded-xl border">
          <ShieldCheck aria-hidden className="size-5" />
        </span>
        <div>{summary ? <>
          <p className="sr-only">Real rows that left this device: {summary.realRowsLeftDevice.toLocaleString()}</p>
          <p aria-hidden="true" className="flex flex-wrap items-baseline gap-x-2">
            <strong className="metric-value text-device">{summary.realRowsLeftDevice.toLocaleString()}</strong>
            <span>{summary.realRowsLeftDevice === 1 ? "real row has left this device" : "real rows have left this device"}</span>
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            <span>Consented audit rows: {summary.consentedRowsSent.toLocaleString()}</span>
            {" · "}<span>Demo rows dispatched to cloud coding: {summary.demoCodingRowsSent.toLocaleString()} (fictional)</span>
          </p>
        </> : ledger.state.kind === "error" ? "Privacy ledger unavailable" : "Reading privacy ledger…"}</div>
      </div>
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="flex items-center gap-1.5 rounded-full border border-border bg-muted px-3 py-1.5 text-xs font-medium text-muted-foreground" role="status">
          {online ? <Wifi size={16} aria-hidden /> : <WifiOff size={16} aria-hidden />}
          {online ? "Online" : "Offline"}
        </div>
        <Button variant="ghost" className="rounded-full" onClick={showGuide}>How it works</Button>
        <JudgeAccountControl />
        <Button ref={trigger} variant="outline" className={cn(
          "rounded-full bg-secondary font-semibold text-secondary-foreground",
          nano.state.kind === "ready" && "border-device-border bg-device-surface text-device",
        )} aria-expanded={open} aria-controls={open ? "nano-setup" : undefined} onClick={() => setOpen(!open)}>
          <Cpu aria-hidden /> Nano {nanoLabels[nano.state.kind]}
        </Button>
      </div>
      {open && <div ref={panel} tabIndex={-1} className="absolute right-3 top-[calc(100%+0.5rem)] z-10 w-[min(28rem,calc(100%-1.5rem))] sm:right-6">
        <NanoCard {...nano} />
      </div>}
    </header>
  );
}

function WorkspaceContent() {
  const { active } = useProjects();
  const nano = useNano();
  const cloudAllowed = useCloudAccess();
  const judgeSignInOpen = useWorkspaceState(state => state.judgeSignInOpen);
  const setJudgeSignInOpen = useWorkspaceState(state => state.setJudgeSignInOpen);
  const dismissed = useWorkspaceState(state => state.onboardingDismissed);
  const dismiss = useWorkspaceState(state => state.dismissOnboarding);
  const [showGuide, setShowGuide] = useState(false);
  const main = useRef<HTMLElement>(null);
  const skip = useRef<HTMLAnchorElement>(null);
  const { pathname, search } = useLocation();
  const previousPath = useRef(pathname);
  useEffect(() => {
    if (previousPath.current !== pathname && search !== "?import=1") main.current?.focus();
    previousPath.current = pathname;
  }, [pathname, search]);
  return (
    <div className="workspace">
      <a ref={skip} href="#workspace-content" className="skip-link">Skip to content</a>
      <Navigation nano={nano} cloudAllowed={cloudAllowed} />
      <div className="min-w-0">
        <StatusBar nano={nano} showGuide={() => setShowGuide(true)} />
        {active?.kind === "DEMO" && <div role="status" className="flex flex-wrap items-center gap-2 synthetic-panel border-b px-4 py-3 text-sm sm:px-8">
          <FlaskConical size={18} aria-hidden /> <strong>SYNTHETIC — fictional data</strong>
          {nano.state.kind !== "ready" && nano.state.kind !== "checking" && (cloudAllowed ? <span>
            Demo running without Nano: fictional responses are coded in the cloud; real data would require Nano
          </span> : <>
            <span>No Nano on this device: sign in as a judge to code the fictional demo with the cloud stand-in, or set up Nano.</span>
            <Button variant="outline" size="sm" onClick={() => setJudgeSignInOpen(true)}>Judge sign-in</Button>
          </>)}
        </div>}
        <main ref={main} id="workspace-content" className="workspace-content" tabIndex={-1}>
          <Suspense fallback={<p role="status">Loading workspace page…</p>}><Outlet /></Suspense>
        </main>
      </div>
      {(!dismissed || showGuide) && <Onboarding fallbackFocus={skip} close={() => { dismiss(); setShowGuide(false); }} />}
      {judgeSignInOpen && <JudgeSignInDialog fallbackFocus={skip} close={() => setJudgeSignInOpen(false)} />}
    </div>
  );
}

export function Workspace() {
  return <ProjectsProvider><WorkspaceContent /></ProjectsProvider>;
}

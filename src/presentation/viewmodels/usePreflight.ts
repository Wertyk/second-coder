import { useEffect, useRef, useState } from "react";
import type { CodebookVersion } from "../../application/ports/repositories";
import { CloudChainExhaustedError, QuotaRetryAfterError } from "../../application/ports/inferenceErrors";
import type { PreflightProgress } from "../../application/ports/preflight";
import type { CompileReport, ExportedPreflight } from "../../domain/compile/report";
import type { AppServices } from "../../application/services";
import { inferenceError } from "./inferenceError";
import { useServices } from "./context";

type PendingPreflight = Awaited<ReturnType<AppServices["preflight"]["pending"]>>;
type Loaded = { head: CodebookVersion | null; report: CompileReport | null; activeId: string | null; recordedActive: boolean; pending: PendingPreflight };

export function usePreflight(projectId: string) {
  const { preflight, codebook, recordedPreflight } = useServices();
  const [loaded, setLoaded] = useState<Loaded>();
  const [failure, setFailure] = useState<{ message: string; cloudUnavailable?: boolean }>();
  const [progress, setProgress] = useState<PreflightProgress>();
  const [paused, setPaused] = useState(false);
  const [activating, setActivating] = useState(false);
  const current = useRef<ReturnType<typeof preflight.start> | null>(null);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    let mounted = true;
    void Promise.all([
      codebook.load(projectId), preflight.latest(projectId), preflight.active(projectId), preflight.pending(projectId),
    ]).then(
      ([{ head }, report, active, pending]) => {
        if (mounted) setLoaded({
          head, report: report?.codebookId === head?.id ? report : null,
          activeId: active?.codebookId === head?.id ? active?.id ?? null : null,
          recordedActive: active?.calibrationSource === "recorded",
          pending: pending?.codebookId === head?.id ? pending : undefined,
        });
      },
      () => { if (mounted) setFailure({ message: "Could not read the project’s pre-flight status." }); },
    );
    return () => {
      mounted = false;
      current.current?.suspend();
      current.current = null;
    };
  }, [codebook, preflight, projectId]);

  async function run() {
    if (current.current) return;
    setFailure(undefined);
    setProgress(undefined);
    setRunning(true);
    const job = loaded?.pending
      ? preflight.resumeSaved(projectId, { onProgress: setProgress })
      : preflight.start(projectId, { activate: false, onProgress: setProgress });
    current.current = job;
    try {
      const report = await job.result;
      if (current.current === job) setLoaded(state => state && { ...state, report, pending: undefined });
    } catch (cause) {
      if (current.current === job && !(cause instanceof Error && cause.name === "AbortError" && cause.message !== "Timeout has expired.")) {
        setFailure({
          message: inferenceError(cause, "Pre-flight could not finish (preflight/failed). Check your connection and retry with the saved codebook."),
          cloudUnavailable: cause instanceof CloudChainExhaustedError || cause instanceof QuotaRetryAfterError,
        });
      }
    } finally {
      if (current.current === job) {
        const pending = await preflight.pending(projectId).catch(() => undefined);
        if (current.current === job) {
          current.current = null;
          setLoaded(state => state && { ...state, pending: pending?.codebookId === state.head?.id ? pending : undefined });
          setRunning(false);
          setPaused(false);
        }
      }
    }
  }

  async function discardSaved() {
    setActivating(true);
    setFailure(undefined);
    try {
      await preflight.discardSaved(projectId);
      setLoaded(state => state && { ...state, pending: undefined });
    } catch {
      setFailure({ message: "The saved pre-flight could not be discarded." });
    } finally {
      setActivating(false);
    }
  }

  function togglePause() {
    if (paused) current.current?.resume();
    else current.current?.pause();
    setPaused(!paused);
  }

  async function activate() {
    const report = loaded?.report;
    if (!report) return;
    setFailure(undefined);
    setActivating(true);
    try {
      await preflight.activate(projectId, report.id);
      setLoaded(state => state && { ...state, recordedActive: false, activeId: report.iterations.find(item => item.prompt.version === report.selectedVersion)?.prompt.id ?? null });
    } catch {
      setFailure({ message: "Could not activate this prompt. Check that it belongs to the current codebook." });
    } finally {
      setActivating(false);
    }
  }

  async function activateRecorded(report: ExportedPreflight) {
    setFailure(undefined);
    setActivating(true);
    try {
      if (!await recordedPreflight.useRecorded(projectId, report)) {
        setFailure({ message: "Recorded calibration is unavailable for this project." });
        return;
      }
      const active = await preflight.active(projectId);
      setLoaded(state => state && { ...state, activeId: active?.id ?? null, recordedActive: active?.calibrationSource === "recorded" });
    } catch {
      setFailure({ message: "Could not activate recorded calibration." });
    } finally {
      setActivating(false);
    }
  }

  return {
    loaded, failure, activateRecorded, progress, running, paused, activating,
    run, togglePause, cancel: () => current.current?.cancel(), discardSaved, activate,
  };
}

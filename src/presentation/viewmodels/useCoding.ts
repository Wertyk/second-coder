import { useEffect, useState, useSyncExternalStore } from "react";
import { CodingJobError, type CodingSnapshot } from "../../application/usecases/runCodingJob";
import { inferenceError } from "./inferenceError";
import { useServices } from "./context";

export function useCoding(projectId: string) {
  const { coding, connectivity } = useServices();
  const [snapshot, setSnapshot] = useState<CodingSnapshot>();
  const [error, setError] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const live = useSyncExternalStore(coding.subscribeLive, coding.live);
  const online = useSyncExternalStore(connectivity.subscribe, connectivity.isOnline);

  useEffect(() => coding.subscribe(projectId, setSnapshot, () => setError("Could not read the local coding run.")), [coding, projectId]);

  async function perform(operation: () => Promise<void>, fallback: string) {
    setError("");
    try {
      await operation();
    } catch (cause) {
      setError(cause instanceof CodingJobError ? cause.message : inferenceError(cause, fallback));
    }
  }

  async function review(labelId: string, code?: string) {
    if (reviewing) return;
    setReviewing(true);
    try {
      await perform(() => coding.review(projectId, labelId, code), "Could not save the review. Check the current queue before trying again.");
    } finally {
      setReviewing(false);
    }
  }

  return {
    snapshot, error, live, online, reviewing, review,
    start: () => perform(() => coding.start(projectId), "Coding stopped (coding/failed). Check Nano and resume from the last saved batch."),
    resume: () => perform(() => coding.resume(projectId), "Coding stopped (coding/failed). Check Nano and resume from the last saved batch."),
    pause: () => coding.pause(projectId),
    cancel: () => perform(() => coding.cancel(projectId), "Could not cancel the coding run."),
  };
}

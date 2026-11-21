import { useEffect, useState } from "react";
import type { ExportedPreflight } from "../../domain/compile/report";
import { useServices } from "./context";

export function useRecordedPreflight(isDemo: boolean) {
  const { recordedPreflight } = useServices();
  const [recording, setRecording] = useState<ExportedPreflight | null>(null);
  useEffect(() => {
    if (!isDemo) return;
    let active = true;
    void recordedPreflight.load().then(report => { if (active) setRecording(report); });
    return () => { active = false; };
  }, [isDemo, recordedPreflight]);
  return recording;
}

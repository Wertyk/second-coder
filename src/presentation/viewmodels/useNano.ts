import { useEffect, useSyncExternalStore } from "react";
import type { NanoState } from "../../application/ports/deviceModel";
import { useServices } from "./context";

export const nanoLabels: Record<NanoState["kind"], string> = {
  checking: "Checking",
  unsupported: "Unsupported",
  unavailable: "Unavailable",
  downloadable: "Download available",
  downloading: "Downloading",
  ready: "Ready",
  error: "Setup error",
};

export function useNano() {
  const { nano } = useServices();
  const state = useSyncExternalStore(nano.subscribe, nano.state);
  useEffect(() => { void nano.check(); }, [nano]);
  return { state, requestDownload: nano.requestDownload, recheck: nano.check };
}

import { useEffect, useState } from "react";
import type { LedgerSnapshot } from "../../application/usecases/getLedgerSummary";
import { useServices } from "./context";

type LedgerState = { kind: "loading" | "error" } | { kind: "ready"; value: LedgerSnapshot };

export function useLedger() {
  const { ledger, fileSink } = useServices();
  const [state, setState] = useState<LedgerState>({ kind: "loading" });
  const [exportError, setExportError] = useState(false);

  useEffect(() => ledger.subscribe(
    value => setState({ kind: "ready", value }),
    () => setState({ kind: "error" }),
  ), [ledger]);

  async function download() {
    setExportError(false);
    try {
      fileSink.download("second-coder-ledger.json", await ledger.exportJson(), "application/json");
    } catch {
      setExportError(true);
    }
  }

  return { state, download, exportError };
}

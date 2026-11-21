import { Check, CircleHelp, Download } from "lucide-react";
import type { NanoState } from "../../application/ports/deviceModel";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";

function SetupGuidance() {
  return <p className="text-sm text-muted-foreground">
    Use Chrome 157 or newer. Enable <strong>Gemma 4 for Built-in AI</strong> in chrome://flags,
    restart Chrome, and check model support at <code>chrome://on-device-internals</code>.
  </p>;
}

export function NanoCard({ state, requestDownload, recheck }: {
  state: NanoState;
  requestDownload: () => unknown;
  recheck: () => unknown;
}) {
  return (
    <Card id="nano-setup" tabIndex={-1} role="region" aria-label="Nano setup" className="w-full max-w-md gap-4 py-5 shadow-lg">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base"><CircleHelp size={18} className="text-device" aria-hidden /> Nano setup</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div aria-live="polite">
          {state.kind === "checking" && <p>Checking Chrome for an on-device model…</p>}
          {state.kind === "unsupported" && <p className="font-semibold">Prompt API unavailable <span className="font-normal">(nano/unsupported)</span></p>}
          {state.kind === "unavailable" && <p className="font-semibold">On-device model unavailable <span className="font-normal">(nano/unavailable)</span></p>}
          {state.kind === "ready" && <p className="flex items-center gap-2 font-semibold text-device"><Check size={18} aria-hidden /> Nano is ready</p>}
          {state.kind === "error" && <p role="alert" className="text-destructive">{state.message}{state.code && ` (${state.code})`}</p>}
        </div>
        {(state.kind === "unsupported" || state.kind === "unavailable" || state.kind === "error") && <SetupGuidance />}
        {state.kind === "downloadable" && <>
          <p className="text-sm text-muted-foreground">Download Chrome’s on-device model to prepare this browser for local coding.</p>
          <Button type="button" onClick={requestDownload}><Download aria-hidden /> Download Nano</Button>
        </>}
        {state.kind === "downloading" && <label className="block space-y-2 text-sm font-medium" aria-live="polite">
          Downloading Nano · {Math.round(state.progress * 100)}%
          <progress className="block h-2 w-full accent-primary" value={state.progress} max={1} />
        </label>}
        {(state.kind === "unsupported" || state.kind === "unavailable" || state.kind === "error") &&
          <Button type="button" variant="outline" onClick={recheck}>Check again</Button>}
        {state.kind !== "ready" && <p className="text-sm text-muted-foreground">Real-data coding requires Nano to be ready.</p>}
      </CardContent>
    </Card>
  );
}

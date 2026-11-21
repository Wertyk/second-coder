import type { RefObject } from "react";
import { useNavigate } from "react-router";
import { useData } from "../viewmodels/useData";
import { Button } from "./ui/button";
import { useModal } from "./useModal";

export function Onboarding({ close, fallbackFocus }: { close(): void; fallbackFocus: RefObject<HTMLElement | null> }) {
  const { dialog, initialFocus, trapFocus } = useModal(fallbackFocus);
  const navigate = useNavigate();
  const { busy, error, loadDemo } = useData();

  async function tryDemo() {
    if (!await loadDemo()) return;
    close();
    void navigate("/codebook");
  }

  return <dialog ref={dialog} aria-labelledby="onboarding-title" onKeyDown={trapFocus}
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}
    className="workspace-dialog">
    <div className="flex items-start justify-between gap-3">
      <h2 id="onboarding-title" className="font-display text-2xl font-semibold">How it works</h2>
      <Button ref={initialFocus} variant="ghost" disabled={busy} onClick={close}>Close guide</Button>
    </div>
    <div className="my-4 grid gap-4 text-sm">
      <section className="device-panel rounded-xl border p-3">
        <h3 className="font-semibold">What stays on this device</h3>
        <p>Imported survey responses, labels, gold labels, and reviews are stored in this browser. Gemini Nano codes imported responses on this device.</p>
      </section>
      <section>
        <h3 className="font-semibold">What goes to the cloud</h3>
        <p>During judging, cloud features require judge sign-in to protect the shared quota. The cloud teacher uses your codebook and fictional stress-test answers. The cloud auditor receives only the responses you explicitly approve. A Methods draft uses aggregate results. The fictional demo can use a cloud stand-in. Nano coding, recorded demo calibration, certificates, exports, and exact Methods are open to everyone.</p>
      </section>
      <section>
        <h3 className="font-semibold">Set up Nano in Chrome</h3>
        <p>Use Chrome 157 or newer. If the Prompt API is unavailable, enable <strong>Gemma 4 for Built-in AI</strong> in <code>chrome://flags</code> and restart Chrome. Check model support at <code>chrome://on-device-internals</code>. Open Nano setup in the header and select <strong>Download Nano</strong> when offered.</p>
      </section>
    </div>
    {error && <p role="alert" className="mb-3 text-sm text-destructive">{error}</p>}
    {busy && <p role="status" className="mb-3 text-sm">Loading the fictional demo…</p>}
    <div className="flex flex-wrap gap-2">
      <Button disabled={busy} onClick={() => void tryDemo()}>Try the demo</Button>
      <Button variant="outline" disabled={busy} onClick={() => {
        close();
        void navigate("/data?import=1");
      }}>Import my data</Button>
    </div>
  </dialog>;
}

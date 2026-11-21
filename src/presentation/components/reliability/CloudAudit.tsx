import { useEffect, useRef, useState } from "react";
import type { AuditConfirmation } from "../../../application/usecases/requestAudit";
import type { ReliabilityView } from "../../../application/usecases/reliability";
import { Button } from "../ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";

function responseName(row: ReliabilityView["auditRows"][number]) {
  return (row.synthetic ? row.sourceId : undefined) ?? `Response ${row.ordinal}`;
}

export function CloudAudit({ rows, max, online, busy, run }: {
  rows: ReliabilityView["auditRows"];
  max: number;
  online: boolean;
  busy: boolean;
  run(confirmation: AuditConfirmation): Promise<boolean>;
}) {
  const [selected, setSelected] = useState(() => new Set(rows.slice(0, Math.min(30, max)).map(row => row.id)));
  const [preview, setPreview] = useState<ReliabilityView["auditRows"]>();
  const [consent, setConsent] = useState(false);
  const [finished, setFinished] = useState(false);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const previewButton = useRef<HTMLButtonElement>(null);
  const editing = useRef(false);
  useEffect(() => {
    if (preview) previewHeading.current?.focus();
    else if (editing.current) previewButton.current?.focus();
  }, [preview]);

  return <Card className="cloud-panel">
    <CardHeader>
      <CardTitle><h2>Cloud audit</h2></CardTitle>
      <p className="text-sm text-muted-foreground">If you confirm this audit, the selected responses will leave this device. Gemini will use them with the saved codebook and its examples to produce a second, independent set of codes.</p>
    </CardHeader>
    <CardContent className="space-y-4">
      {preview ? <>
        <h3 ref={previewHeading} tabIndex={-1} className="text-base font-semibold">Exact-text preview · {preview.length} responses</h3>
        <ol className="max-h-96 space-y-3 overflow-auto rounded-lg border p-3" aria-label="Exact response text for the cloud audit" tabIndex={0}>
          {preview.map(row => <li key={row.id} className="border-b pb-3 last:border-0 last:pb-0">
            <p className="text-xs font-semibold text-muted-foreground">{responseName(row)}</p>
            <p className="whitespace-pre-wrap break-words">{row.text}</p>
          </li>)}
        </ol>
        <label className="flex items-start gap-2 text-sm font-medium">
          <input type="checkbox" checked={consent} disabled={busy} onChange={event => setConsent(event.target.checked)} className="mt-0.5 size-4 accent-primary" />
          I consent to sending the exact responses shown above to the cloud auditor.
        </label>
        <div className="flex flex-wrap gap-2">
          <Button disabled={!consent || !online || busy} onClick={() => {
            setConsent(false);
            setFinished(false);
            void run({ consent, preview: preview.map(({ id, text }) => ({ id, text })) }).then(setFinished);
          }}>{busy ? "Auditing…" : "Confirm and run audit"}</Button>
          <Button variant="outline" disabled={busy} onClick={() => { editing.current = true; setConsent(false); setFinished(false); setPreview(undefined); }}>Edit sample</Button>
        </div>
        <p role="status" className="text-sm">{busy ? "Auditing selected responses…" : finished ? "Cloud audit complete. See the audit comparisons in the certificate." : ""}</p>
        {!online && <p role="status" className="text-sm text-muted-foreground">Connect to the internet to run the audit.</p>}
      </> : <>
        <fieldset className="space-y-2" disabled={busy}>
          <legend className="text-sm font-semibold">Select responses from the gold sample · {selected.size} / {max} selected</legend>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => setSelected(new Set(rows.slice(0, Math.min(30, max)).map(row => row.id)))}>Use default sample</Button>
            <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>Clear sample</Button>
          </div>
          <div className="grid max-h-48 grid-cols-2 gap-2 overflow-auto rounded-lg border p-3 sm:grid-cols-3 lg:grid-cols-4">
            {rows.map(row => <label key={row.id} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={selected.has(row.id)} disabled={!selected.has(row.id) && selected.size >= max}
                onChange={event => {
                  const next = new Set(selected);
                  if (event.target.checked) next.add(row.id);
                  else next.delete(row.id);
                  setSelected(next);
                }} className="size-4 accent-primary" />
              {responseName(row)}
            </label>)}
          </div>
        </fieldset>
        <Button ref={previewButton} disabled={!selected.size || selected.size > max || busy} onClick={() => setPreview(rows.filter(row => selected.has(row.id)))}>
          Preview selected responses
        </Button>
      </>}
    </CardContent>
  </Card>;
}

import { useEffect, useRef, useState } from "react";
import type { ReliabilityView } from "../../../application/usecases/reliability";
import { codeIds, INVALID_CODE, type Label } from "../../../domain/codebook/types";
import { NanoSetupLink } from "../WorkspaceActions";
import { AnswerText } from "../CodingResults";
import { Button } from "../ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { formatKappa, formatPercent } from "./Certificate";
import { shortcutKey } from "./shortcutKey";

type Resolution = NonNullable<Label["resolution"]>;

export function Disagreements({ view, busy, readOnly, resolve }: {
  view: ReliabilityView; busy: boolean; readOnly: boolean;
  resolve(id: string, resolution: Resolution, code?: string): void;
}) {
  const { queue, groups, resolved, revisionRate, certificate, book } = view;
  const [filter, setFilter] = useState("");
  const [choosingFor, setChoosingFor] = useState<string>();
  const [other, setOther] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const choices = useRef<HTMLSelectElement>(null);
  const group = groups.find(item => item.code === filter);
  const remaining = queue.filter(item => !item.resolved && (!group || group.ids.includes(item.rowId)));
  const current = remaining[0];
  const choosing = !readOnly && !!current && choosingFor === current.rowId;
  useEffect(() => {
    if (choosing) choices.current?.focus();
  }, [choosing]);
  const canAccept = current?.nano.code !== INVALID_CODE;
  const aiReference = certificate?.referenceSource === "ai_reviewed";
  const actions = [
    { key: "1", title: aiReference ? "Keep reference" : "Keep mine", resolution: "kept" },
    { key: "2", title: "Use coding model’s code", resolution: "nano_right", disabled: !canAccept },
    { key: "3", title: "Other code", resolution: "other_code" },
    { key: "4", title: "Codebook unclear", resolution: "codebook_issue" },
  ] as const;

  function select(resolution: Resolution) {
    if (!current) return;
    if (resolution === "other_code") {
      setChoosingFor(current.rowId);
      setOther("");
    } else {
      panel.current?.focus({ preventScroll: true });
      resolve(current.rowId, resolution);
    }
  }

  if (!book || !certificate) return null;
  return <Card role="region" aria-label="Disagreement queue" tabIndex={current ? 0 : undefined} ref={panel}
    className="focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary" onKeyDown={event => {
      if (readOnly || busy || choosing || !current) return;
      const key = shortcutKey(event);
      const action = actions.find(item => item.key === key);
      if (!action || ("disabled" in action && action.disabled)) return;
      event.preventDefault();
      select(action.resolution);
    }}>
    <CardHeader>
      <CardTitle><h2>Disagreements</h2></CardTitle>
      <p className="text-sm text-muted-foreground" role="status">
        {resolved} / {queue.length} resolved · Adjudicated κ {formatKappa(certificate.pairs["nano~gold_adjudicated"].overall.kappa)}
        {" · "}Revision rate {formatPercent(revisionRate)}
      </p>
    </CardHeader>
    <CardContent className="space-y-4">
      {!!groups.length && <div className="flex flex-wrap gap-2" role="group" aria-label="Filter disagreements by code">
        <Button size="sm" variant={filter ? "outline" : "secondary"} onClick={() => setFilter("")} aria-pressed={!filter}>All codes</Button>
        {groups.map(item => <Button size="sm" variant={filter === item.code ? "secondary" : "outline"} key={item.code}
          onClick={() => setFilter(item.code)} aria-pressed={filter === item.code}>
          {item.code} · κ {formatKappa(item.kappa)} · {item.ids.length}
        </Button>)}
      </div>}
      {current ? <article className="space-y-4 rounded-xl border p-4">
        <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
          <p>{aiReference ? "Reference" : "Gold"} <strong className="font-mono">{current.gold.code}</strong></p>
          <p>{current.nano.inferenceSource === "in_cloud" ? "Cloud coder" : current.nano.inferenceSource === "on_device" ? "Nano" : "Coding result"} <strong className="font-mono">{current.nano.code}</strong>{current.nano.confidence ? ` · ${current.nano.confidence} confidence` : ""}</p>
        </div>
        <p className="whitespace-pre-wrap break-words rounded-lg bg-muted p-3"><AnswerText text={current.text} evidence={current.nano.evidence} /></p>
        {readOnly ? <p className="text-sm">Resolving disagreements in a REAL project requires Nano. <NanoSetupLink /></p> : <div className="flex flex-wrap gap-2">
          {actions.map(action => <Button key={action.key} type="button" variant="outline" aria-keyshortcuts={action.key}
            disabled={busy || ("disabled" in action && action.disabled)}
            onClick={() => select(action.resolution)}>
            <kbd className="text-xs text-device">{action.key}</kbd> {action.title}
          </Button>)}
        </div>}
        {choosing && <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
          event.preventDefault();
          if (!other) return;
          panel.current?.focus({ preventScroll: true });
          resolve(current.rowId, "other_code", other);
        }}>
          <label className="grid gap-1 text-sm">Adjudicated code
            <select ref={choices} value={other} onChange={event => setOther(event.target.value)} className="rounded-md border bg-background p-2">
              <option value="">Choose a code</option>
              {codeIds(book.json).map(code => <option key={code}>{code}</option>)}
            </select>
          </label>
          <Button disabled={busy || !other} type="submit">Save resolution</Button>
          <Button variant="ghost" type="button" onClick={() => setChoosingFor(undefined)}>Cancel</Button>
        </form>}
      </article> : <p className="text-sm text-muted-foreground">{queue.length ? "No unresolved disagreements in this view." : "The independent labels agree on every sampled response."}</p>}
    </CardContent>
  </Card>;
}

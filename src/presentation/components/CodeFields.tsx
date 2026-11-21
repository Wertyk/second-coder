import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useId, type ReactNode } from "react";
import type { CodebookEdit } from "../../domain/codebook/editor";
import type { Code } from "../../domain/codebook/types";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";

export function Field({ label, issue, children }: {
  label: string; issue?: string; children: (attributes: { id: string; "aria-invalid"?: true; "aria-describedby"?: string }) => ReactNode;
}) {
  const id = useId();
  const note = issue ? `${id}-error` : undefined;
  return <div className="field">
    <label htmlFor={id}>{label}</label>
    {children({ id, "aria-invalid": issue ? true : undefined, "aria-describedby": note })}
    {issue && <span id={note} className="text-xs text-destructive">{issue}</span>}
  </div>;
}

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return <Button type="button" size="icon-sm" variant="ghost" aria-label={label} onClick={onClick}>
    <Trash2 aria-hidden />
  </Button>;
}

export function CodeFields({ code, index, total, links, issue, apply }: {
  code: Code;
  index: number;
  total: number;
  links: string[];
  issue: (path: string) => string | undefined;
  apply: (edit: CodebookEdit) => void;
}) {
  const prefix = `codes.${index}`;
  return <section className="@container min-w-0 space-y-4 rounded-xl border border-border bg-surface p-4" aria-label={code.label || code.id || `Code ${index + 1}`}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><p className="font-mono text-xs text-device">{code.id}</p>
      <h3 className="font-display text-base font-semibold">{code.label || `Code ${index + 1}`}</h3></div>
      <div className="flex items-center gap-1">
        <Button type="button" size="icon-sm" variant="outline" aria-label={`Move code ${index + 1} up`}
          disabled={index === 0} onClick={() => apply({ type: "move", index, offset: -1 })}><ArrowUp aria-hidden /></Button>
        <Button type="button" size="icon-sm" variant="outline" aria-label={`Move code ${index + 1} down`}
          disabled={index === total - 1} onClick={() => apply({ type: "move", index, offset: 1 })}><ArrowDown aria-hidden /></Button>
        <RemoveButton label={`Remove code ${index + 1}`} onClick={() => apply({ type: "remove", index })} />
      </div>
    </div>
    <div className="grid gap-3 @min-[24rem]:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
      <Field label="Code ID" issue={issue(`${prefix}.id`)}>{props =>
        <Input {...props} className="font-mono" value={code.id} onChange={event => apply({ type: "rename", index, id: event.target.value })} />
      }</Field>
      <Field label="Label" issue={issue(`${prefix}.label`)}>{props =>
        <Input {...props} value={code.label} onChange={event => apply({ type: "code", index, changes: { label: event.target.value } })} />
      }</Field>
    </div>
    <Field label="Definition" issue={issue(`${prefix}.definition`)}>{props =>
      <Textarea {...props} value={code.definition} onChange={event => apply({ type: "code", index, changes: { definition: event.target.value } })} />
    }</Field>

    <div className="grid gap-5 @min-[28rem]:grid-cols-2">
      <div className="space-y-2">
        <h4 className="text-sm font-semibold">Include cues</h4>
        {code.include.map((cue, at) => <div className="flex items-end gap-1" key={at}>
          <div className="min-w-0 flex-1"><Field label={`Include cue ${at + 1}`}>{props =>
            <Input {...props} value={cue} onChange={event => apply({ type: "include", operation: "set", index, at, value: event.target.value })} />
          }</Field></div>
          <RemoveButton label={`Remove include cue ${at + 1}`} onClick={() => apply({ type: "include", operation: "remove", index, at })} />
        </div>)}
        <Button type="button" size="sm" variant="outline" onClick={() => apply({ type: "include", operation: "add", index })}><Plus aria-hidden /> Add include cue</Button>
      </div>

      <div className="space-y-2">
        <h4 className="text-sm font-semibold">Exclude cues</h4>
        {code.exclude.map((cue, at) => <div className="space-y-2 rounded-lg bg-muted p-3" key={at}>
          <div className="flex items-end gap-1">
            <div className="min-w-0 flex-1"><Field label={`Exclude cue ${at + 1}`}>{props =>
              <Input {...props} value={cue.text} onChange={event => apply({ type: "exclude", operation: "set", index, at, value: { ...cue, text: event.target.value } })} />
            }</Field></div>
            <RemoveButton label={`Remove exclude cue ${at + 1}`} onClick={() => apply({ type: "exclude", operation: "remove", index, at })} />
          </div>
          <Field label="Confusable code" issue={issue(`${prefix}.exclude.${at}`)}>{props =>
            <select {...props} value={cue.seeCode ?? ""} onChange={event => apply({
              type: "exclude", operation: "set", index, at, value: { text: cue.text, seeCode: event.target.value || undefined },
            })}>
              <option value="">No link</option>
              {cue.seeCode && !links.includes(cue.seeCode) && <option value={cue.seeCode}>{cue.seeCode} (invalid link)</option>}
              {links.map(id => <option key={id} value={id}>{id}</option>)}
            </select>
          }</Field>
        </div>)}
        <Button type="button" size="sm" variant="outline" onClick={() => apply({ type: "exclude", operation: "add", index })}><Plus aria-hidden /> Add exclude cue</Button>
      </div>
    </div>

    <div className="space-y-2">
      <h4 className="text-sm font-semibold">Examples</h4>
      {code.examples.map((example, at) => <div className="flex items-end gap-1" key={example.id}>
        <div className="min-w-0 flex-1"><Field label={`Example ${at + 1}`}>{props =>
          <Textarea {...props} value={example.text} onChange={event => apply({
            type: "example", operation: "set", index, at, value: { ...example, text: event.target.value },
          })} />
        }</Field></div>
        <RemoveButton label={`Remove example ${at + 1}`} onClick={() => apply({ type: "example", operation: "remove", index, at })} />
      </div>)}
      <Button type="button" size="sm" variant="outline" onClick={() => apply({ type: "example", operation: "add", index })}><Plus aria-hidden /> Add example</Button>
    </div>
  </section>;
}

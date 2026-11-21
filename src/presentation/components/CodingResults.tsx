import { useRef, useState } from "react";
import type { CodingLabel, InvalidReason } from "../../application/ports/codingRun";
import type { CodingSnapshot } from "../../application/usecases/runCodingJob";
import { INVALID_CODE, OTHER } from "../../domain/codebook/types";
import { InferenceBadge } from "./InferenceBadge";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";

const invalidMessages: Record<InvalidReason, string> = {
  quota: "Nano or the stand-in could not process this answer within its quota.",
  context: "This answer exceeded the model’s context limit.",
  "invalid-output": "The model’s output was invalid after a retry.",
};

export function AnswerText({ text, evidence }: { text: string; evidence?: string }) {
  const start = evidence ? text.indexOf(evidence) : -1;
  if (start < 0 || !evidence) return <>{text}</>;
  return <>{text.slice(0, start)}<mark className="rounded bg-synthetic-surface px-0.5 text-synthetic-foreground">{evidence}</mark>{text.slice(start + evidence.length)}</>;
}

function LabelSource({ label }: { label: CodingLabel }) {
  if (label.coder === "human" || label.coder === "rule") {
    return <Badge variant="outline">{label.coder === "human" ? "Human" : "Rule"}</Badge>;
  }
  return label.inferenceSource
    ? <InferenceBadge source={label.inferenceSource} />
    : <span>Source unknown</span>;
}

const pageSize = 25;

export function CodingResults({ results }: Pick<CodingSnapshot, "results">) {
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(results.length / pageSize));
  const current = Math.min(page, pages - 1);
  return <Card>
    <CardHeader><CardTitle>Coding results</CardTitle></CardHeader>
    <CardContent className="grid gap-3">
      <div className="table-wrap" tabIndex={0} role="region" aria-label="Coding results table">
        <table aria-label="Coding results" className="w-full min-w-[42rem] text-left text-sm">
          <thead className="border-b">
            <tr>{["Row", "Response", "Code", "Model confidence", "Model evidence", "Source", "Routing"].map(title =>
              <th key={title} scope="col" className="px-2 pb-2">{title}</th>)}</tr>
          </thead>
          <tbody>
            {results.slice(current * pageSize, (current + 1) * pageSize).map(({ row, suggestion, review }) => {
              const label = review ?? suggestion;
              return <tr key={row.id} className="border-b align-top">
                <th scope="row" className="px-2 py-3 font-medium">{row.ordinal}</th>
                <td className="max-w-sm whitespace-pre-wrap break-words px-2 py-3">
                  <AnswerText text={row.text} evidence={suggestion?.evidence} />
                  {(row.truncated || suggestion?.truncated) && <div className="mt-1 text-xs text-muted-foreground">Truncated for coding</div>}
                </td>
                <td className="px-2 py-3 font-medium">{label?.code ?? "—"}
                  {!review && suggestion?.invalidReason && <p className="mt-1 text-xs font-normal">{invalidMessages[suggestion.invalidReason]}</p>}
                </td>
                <td className="px-2 py-3">{suggestion?.confidence ?? "—"}</td>
                <td className="max-w-48 break-words px-2 py-3">{suggestion?.evidence || "—"}</td>
                <td className="px-2 py-3"><div className="flex flex-wrap gap-1">
                  {label ? <LabelSource label={label} /> : "—"}
                  {review && suggestion?.inferenceSource === "in_cloud" && <InferenceBadge source="in_cloud" />}
                </div></td>
                <td className="px-2 py-3 capitalize">{label?.routing ?? "Pending"}</td>
              </tr>;
            })}
          </tbody>
        </table>
      </div>
      {pages > 1 && <nav aria-label="Results pagination" className="flex items-center gap-3 text-sm">
        <Button variant="outline" disabled={current === 0} onClick={() => setPage(current - 1)}>Previous page</Button>
        <span aria-live="polite">Page {current + 1} of {pages}</span>
        <Button variant="outline" disabled={current + 1 === pages} onClick={() => setPage(current + 1)}>Next page</Button>
      </nav>}
    </CardContent>
  </Card>;
}

export function CodingReview({ queue, codes, reviewedCount, busy, review }: Pick<CodingSnapshot, "queue" | "codes" | "reviewedCount"> & {
  busy: boolean; review: (id: string, code?: string) => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const current = queue[0];
  const suggestion = current?.suggestion;
  const choices = codes.map((code, index) => ({ ...code, key: code.id === OTHER ? "o" : String((index + 1) % 10) }));
  const canAccept = !!suggestion && suggestion.code !== INVALID_CODE;
  function choose(code?: string) {
    if (!suggestion || busy) return;
    panel.current?.focus();
    review(suggestion.id, code);
  }

  return <section aria-label="Review queue" tabIndex={0} ref={panel} onKeyDown={event => {
    if (!suggestion || busy || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
    const choice = choices.find(code => code.key === event.key.toLowerCase());
    if (choice || (event.key === "Enter" && event.target === event.currentTarget && canAccept)) {
      event.preventDefault();
      choose(choice?.id);
    }
  }} className="rounded-xl focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary">
    <Card>
      <CardHeader>
        <CardTitle>Review queue</CardTitle>
        <p aria-live="polite" className="text-sm text-muted-foreground">{reviewedCount} reviewed · {queue.length} remaining</p>
      </CardHeader>
      <CardContent className="grid gap-3">
        {current && suggestion ? <>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <strong>Row {current.row.ordinal}</strong>
            <LabelSource label={suggestion} />
          </div>
          <p className="whitespace-pre-wrap break-words rounded-lg border bg-secondary p-3"><AnswerText text={current.row.text} evidence={suggestion.evidence} /></p>
          <p className="text-sm">Suggestion <strong className="font-mono">{suggestion.code}</strong>{suggestion.confidence && ` · ${suggestion.confidence} confidence`}</p>
          {suggestion.evidence && <p className="text-sm">Evidence <q>{suggestion.evidence}</q></p>}
          {suggestion.invalidReason && <p className="text-sm">{invalidMessages[suggestion.invalidReason]}</p>}
          <p className="text-sm text-muted-foreground">Use the number keys to assign a code, O for OTHER, or Enter on this panel to accept an available suggestion.</p>
          <div className="flex flex-wrap gap-2">
            {canAccept && <Button disabled={busy} onClick={() => choose()}>Accept suggestion</Button>}
            {choices.map(choice => <Button key={choice.id} disabled={busy} variant="outline" title={choice.definition}
              aria-keyshortcuts={choice.key.toUpperCase()} onClick={() => choose(choice.id)}>
              <kbd className="text-muted-foreground">{choice.key.toUpperCase()}</kbd> {choice.id}
            </Button>)}
          </div>
        </> : <p className="text-sm text-muted-foreground">No responses are waiting for review.</p>}
      </CardContent>
    </Card>
  </section>;
}

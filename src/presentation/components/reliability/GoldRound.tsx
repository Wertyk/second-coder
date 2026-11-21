import { useEffect, useRef } from "react";
import { Link } from "react-router";
import type { ReliabilityView } from "../../../application/usecases/reliability";
import { OTHER } from "../../../domain/codebook/types";
import { Button } from "../ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { AiReferenceDisclosure } from "./AiReferenceDisclosure";
import { shortcutKey } from "./shortcutKey";

export function GoldRound({ view, busy, record, submit }: {
  view: ReliabilityView;
  busy: boolean;
  record(id: string, code: string): void;
  submit(): void;
}) {
  const { sample, current, progress, book } = view;
  const panel = useRef<HTMLDivElement>(null);
  const hasCurrent = !!current;
  useEffect(() => {
    if (hasCurrent) panel.current?.focus({ preventScroll: true });
  }, [hasCurrent]);
  const options = [
    ...book?.json.codes.map((code, index) => ({ ...code, key: String((index + 1) % 10) })) ?? [],
    { id: OTHER, label: OTHER, definition: book?.json.other.definition, key: "O" },
  ];
  if (!sample || !book) return null;
  const aiReference = sample.source === "ai_reviewed";
  const title = aiReference ? "Demo reference sample" : sample.source === "author" ? "Author’s gold" : "Blind gold labeling";
  function choose(id: string, code: string) {
    panel.current?.focus({ preventScroll: true });
    record(id, code);
  }
  return <Card role="region" aria-label={aiReference ? "Demo reference sample" : "Gold labeling"} tabIndex={-1} ref={panel} onKeyDown={event => {
    if (busy || !current) return;
    const key = shortcutKey(event);
    const option = options.find(item => item.key.toLowerCase() === key);
    if (!option) return;
    event.preventDefault();
    choose(current.id, option.id);
  }}>
    <CardHeader>
      <CardTitle><h2>{title}</h2></CardTitle>
      {aiReference && <AiReferenceDisclosure />}
      <p className="text-sm text-muted-foreground" role="status">
        {progress} / {sample.size} labeled · Codebook v{book.version}
      </p>
      <progress aria-label="Gold labeling progress" value={progress} max={sample.size} className="w-full accent-primary" />
    </CardHeader>
    <CardContent className="space-y-4">
      {current ? <>
        <p className="text-sm text-muted-foreground">{book.json.question}</p>
        <p className="whitespace-pre-wrap break-words rounded-xl border bg-muted/40 p-4" aria-live="polite">{current.text}</p>
        <p className="text-sm text-muted-foreground">{book.json.primaryRule} Coding predictions are revealed after you submit the round.</p>
        <div className="grid gap-2 md:grid-cols-2">
          {options.map(({ id, label, definition, key }) => <Button
            type="button" key={id} variant="outline" aria-keyshortcuts={key}
            className="h-auto min-h-12 items-start justify-start gap-3 whitespace-normal py-2 text-left"
            disabled={busy} onClick={() => choose(current.id, id)}>
            <kbd className="rounded border bg-muted px-1 text-xs">{key}</kbd>
            <span className="min-w-0"><span className="block font-semibold">{label}</span>
              <span className="block text-xs font-normal text-muted-foreground">{definition}</span></span>
          </Button>)}
        </div>
      </> : view.canSubmit ? <Button disabled={busy} onClick={submit}>Submit independent round</Button>
        : <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-muted-foreground">Finish coding the sampled responses to submit this round.</p>
          <Button asChild variant="outline"><Link to="/coding">Go to Coding</Link></Button>
        </div>}
    </CardContent>
  </Card>;
}

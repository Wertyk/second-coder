import { BookOpenText, Cloud, Download, History, Info, LockKeyhole, Plus, Save } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import type { Codebook } from "../../domain/codebook/types";
import { PageHero } from "../components/PageHero";
import { CodeFields, Field } from "../components/CodeFields";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { useReliability } from "../viewmodels/useReliability";
import { useCodebook } from "../viewmodels/useCodebook";
import { useProjects } from "../viewmodels/projects";

const languages: Record<Codebook["language"], string> = { en: "English", es: "Spanish", de: "German", fr: "French", ja: "Japanese" };

function Feedback({ feedback, reload }: {
  feedback: ReturnType<typeof useCodebook>["feedback"];
  reload: () => void;
}) {
  if (!feedback) return null;
  if (feedback.kind === "success") return <p role="status" className="text-sm text-primary">{feedback.message}</p>;
  return <div role="alert" className="space-y-2 text-sm text-destructive">
    <p>{feedback.message}</p>
    {!!feedback.issues?.length && <ul className="list-disc space-y-1 pl-5">
      {feedback.issues.map(({ field, message }, index) => <li key={index}>
        {field && <><code>{field}</code> · </>}{message}
      </li>)}
    </ul>}
    {feedback.stale && <Button type="button" variant="outline" size="sm" onClick={reload}>Reload editor</Button>}
  </div>;
}

type LocalProject = NonNullable<ReturnType<typeof useProjects>["active"]>;

function Editor({ project, sources }: { project: LocalProject; sources: LocalProject[] }) {
  const vm = useCodebook(project);
  const flags = useReliability(project.id).state?.flags ?? [];
  const { editor, apply, issues, operation, feedback } = vm;
  const [sourceId, setSourceId] = useState("");
  if (!editor) return vm.loadError
    ? <p role="alert" className="text-destructive">{vm.loadError}</p>
    : <p role="status" className="text-muted-foreground">Reading the codebook…</p>;

  const { draft, head, history } = editor;
  const issue = (field: string) => issues.find(item => item.field === field)?.message;
  const source = sources.find(item => item.id === sourceId);
  const busy = operation !== undefined;
  return (
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(15rem,0.35fr)]">
      {head && <Card className="gap-4 py-5 xl:col-span-2">
        <CardContent className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl space-y-1">
            <p className="font-mono text-xs text-tertiary">Saved survey question</p>
            <p className="font-display text-xl font-semibold">{head.json.question}</p>
          </div>
          <p className="font-mono text-sm text-device">v{head.version} · {head.hash.slice(0, 8)}</p>
        </CardContent>
      </Card>}
      <Card className="gap-4 py-5 xl:col-span-2">
        <CardHeader>
          <CardTitle className="text-base">Import, copy, or export</CardTitle>
          <CardDescription>Active project · {project.name}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {!head && <p className="text-sm">No saved codebook yet. Fill in the fields below or import a codebook to continue.</p>}
          <p className="text-sm text-muted-foreground">Importing or copying replaces any unsaved edits in this editor.</p>
          <fieldset disabled={busy} className="grid items-end gap-4 sm:grid-cols-2 2xl:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_auto]">
            <Field label="Import codebook (JSON)">{props =>
              <input {...props} type="file" className="file-picker" accept=".json,application/json" onChange={event => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void vm.importFile(file);
              }} />}
            </Field>
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-36 flex-1">
                <Field label="Copy codebook from another project">{props =>
                  <select {...props} value={source?.id ?? ""} disabled={!sources.length}
                    onChange={event => setSourceId(event.target.value)}>
                    <option value="">{sources.length ? "Select a project" : "No other projects with a codebook"}</option>
                    {sources.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                  </select>}
                </Field>
              </div>
              <Button type="button" variant="outline" disabled={!source} onClick={() => {
                if (source) void vm.copyFrom(source.id);
              }}>Copy codebook</Button>
            </div>
            <Button type="button" className="w-fit" variant="outline" disabled={!head} onClick={() => void vm.exportFile()}>
              <Download aria-hidden /> Export codebook (JSON)
            </Button>
          </fieldset>
          {feedback?.operation !== "save" && <Feedback feedback={feedback} reload={vm.reload} />}
        </CardContent>
      </Card>
      <form className="min-w-0 space-y-4" onSubmit={event => { event.preventDefault(); void vm.save(); }}>
        <Card className="gap-4 py-5">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base"><BookOpenText size={19} aria-hidden /> Codebook fields</CardTitle>
          </CardHeader>
          <CardContent>
            {flags.length > 0 && <aside className="mb-4 rounded-lg border border-synthetic-border bg-synthetic-surface p-3 text-sm text-synthetic-foreground">
              <h3 className="font-semibold">Disagreement flags</h3>
              <ul className="mt-1 list-disc pl-5">{flags.map(({ a, b, count }) => <li key={JSON.stringify([a, b])}>
                Clarify {a} vs {b} ({count} {count === 1 ? "flag" : "flags"})
              </li>)}</ul>
            </aside>}
            <fieldset disabled={busy} className="min-w-0 space-y-5">
              <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                <Field label="Codebook name">{props => <Input {...props} value={draft.name} onChange={event => apply({ type: "book", changes: { name: event.target.value } })} />}</Field>
                <Field label="Survey language">{props => <select {...props} value={draft.language} onChange={event => apply({
                  type: "book", changes: { language: event.target.value as Codebook["language"] },
                })}>
                  {Object.entries(languages).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
                </select>}</Field>
              </div>
              <Field label="Survey question">{props => <Textarea {...props} value={draft.question} onChange={event => apply({ type: "book", changes: { question: event.target.value } })} />}</Field>
              <Field label="Primary rule">{props => <Textarea {...props} value={draft.primaryRule} onChange={event => apply({ type: "book", changes: { primaryRule: event.target.value } })} />}</Field>
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-base font-semibold">Codes <span className="font-normal text-muted-foreground">· {draft.codes.length}/10</span></h2>
                  <Button type="button" variant="outline" size="sm" disabled={draft.codes.length >= 10} onClick={() => apply({ type: "add" })}><Plus aria-hidden /> Add code</Button>
                </div>
                {issue("codes") && <p className="text-sm text-destructive">{issue("codes")}</p>}
                <div className="grid gap-3 xl:grid-cols-2">
                  {draft.codes.map((code, index) => <CodeFields key={index} code={code} index={index}
                    total={draft.codes.length} issue={issue}
                    links={[...new Set([...draft.codes.map(item => item.id), "OTHER"])].filter(id => id && id !== code.id)}
                    apply={apply} />)}
                  <div className="rounded-xl border border-border bg-surface p-4">
                    <Field label="OTHER definition" issue={issue("other")}>{props => <Textarea {...props} value={draft.other.definition} onChange={event => apply({
                      type: "book", changes: { other: { definition: event.target.value } },
                    })} />}</Field>
                  </div>
                </div>
              </div>
              <div className="space-y-3 rounded-lg border border-synthetic-border bg-synthetic-surface p-4 text-sm text-synthetic-foreground">
                <p className="flex items-start gap-2" id="teacher-privacy"><Info size={17} className="shrink-0" aria-hidden />
                  During pre-flight, the codebook and its examples are sent to the cloud teacher. Use fictional examples or exclude them from teacher requests.
                </p>
                <label className="flex items-center gap-2 font-semibold">
                  <input type="checkbox" className="size-4 accent-primary" aria-describedby="teacher-privacy"
                    checked={draft.settings?.excludeExamplesFromTeacher ?? false}
                    onChange={event => apply({ type: "book", changes: { settings: { excludeExamplesFromTeacher: event.target.checked } } })} />
                  Exclude examples from teacher
                </label>
              </div>
            </fieldset>
          </CardContent>
        </Card>
        <div className="space-y-2">
          <Button type="submit" disabled={busy || issues.length > 0}>
            <Save aria-hidden /> {operation === "save" ? "Saving…" : "Save codebook"}
          </Button>
          {feedback?.operation === "save" && <Feedback feedback={feedback} reload={vm.reload} />}
        </div>
      </form>
      <aside className="grid gap-4" aria-label="Codebook privacy and history">
        <Card className="cloud-panel">
          <CardHeader>
            <h2 className="flex items-center gap-2 font-display font-semibold"><Cloud size={19} aria-hidden className="shrink-0" /> Sent to the cloud teacher</h2>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p>The codebook is the only project content sent to the teacher. The teacher also uses synthetic training examples and errors during rewrites.</p>
            {head && <p className="rounded-lg border border-cloud-border p-3 font-mono text-xs">
              Codebook v{head.version} · {head.hash.slice(0, 8)}<br />
              {head.json.codes.length} codes plus OTHER
            </p>}
          </CardContent>
        </Card>
        <Card className="device-panel">
          <CardHeader>
            <h2 className="flex items-center gap-2 font-display font-semibold"><LockKeyhole size={19} aria-hidden className="shrink-0" /> Never leaves this device</h2>
          </CardHeader>
          <CardContent className="text-sm text-foreground">
            {project.kind === "REAL" ? <p><strong>{project.rowCount.toLocaleString()} imported responses</strong> stay here during pre-flight. An explicitly approved audit can send selected responses.</p>
              : <p>This project contains fictional demo responses. Pre-flight uses a separate synthetic stress set.</p>}
          </CardContent>
        </Card>
        <Card className="gap-4 py-5">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base"><History size={18} aria-hidden /> Version history</CardTitle>
          </CardHeader>
          <CardContent>
            {history.length ? <ol className="divide-y divide-border">
              {history.map(version => <li key={version.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                <span className="font-medium">v{version.version}</span>
                <code className="text-xs text-muted-foreground">{version.hash.slice(0, 8)}</code>
                {version.id === head?.id && <Badge variant="secondary" className="ml-auto">Current</Badge>}
              </li>)}
            </ol> : <p className="text-sm text-muted-foreground">Save a codebook to start its version history.</p>}
          </CardContent>
        </Card>
      </aside>
    </div>
  );
}

export function CodebookPage() {
  const { active, state } = useProjects();
  const sources = state.kind === "ready" ? state.projects.filter(project => project.id !== active?.id && project.activeCodebookId) : [];
  return (
    <div className="space-y-6">
      <PageHero step={2} name="Codebook" tagline="The cloud reads the codebook. Never the answers."
        lead="Define how responses are assigned to a single code and save changes as versions.">
        {active?.activeCodebookId && <Button asChild><Link to="/pre-flight">Continue to Pre-flight</Link></Button>}
      </PageHero>
      {active ? <Editor key={active.id} project={active} sources={sources} /> : <Card>
        <CardContent className="space-y-3 text-sm text-muted-foreground">
          {state.kind === "loading" ? <p role="status">Reading local projects…</p> : state.kind === "error"
            ? <p role="alert" className="text-destructive">Local projects could not be read.</p>
            : <><p>Import a CSV or load the demo to create a project.</p><Button asChild><Link to="/data">Go to Data</Link></Button></>}
        </CardContent>
      </Card>}
    </div>
  );
}

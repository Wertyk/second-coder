import { ChevronRight, Database, FileSpreadsheet, FlaskConical, Folder, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { PageHero } from "../components/PageHero";
import { RoutingMatrix } from "../components/RoutingMatrix";
import { DeleteProjectDialog } from "../components/DeleteProjectDialog";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { useWorkspaceState } from "../state/workspace";
import { cn } from "../lib/utils";
import { useServices } from "../viewmodels/context";
import { useData } from "../viewmodels/useData";
import { useProjects } from "../viewmodels/projects";

function LocalProjects() {
  const { state, active, select, refresh } = useProjects();
  const { deleteProject } = useServices();
  const forgetProject = useWorkspaceState(state => state.forgetProject);
  const projectsTitle = useRef<HTMLDivElement>(null);
  const [target, setTarget] = useState<{ id: string; name: string }>();
  const [announcement, setAnnouncement] = useState("");
  return (
    <Card className="gap-4 py-5">
      <CardHeader>
        <CardTitle ref={projectsTitle} tabIndex={-1} className="flex items-center gap-2 text-base"><Folder size={19} aria-hidden /> Local projects</CardTitle>
        <CardDescription>Pick a project to open its codebook.</CardDescription>
      </CardHeader>
      <CardContent>
        {announcement && <p role="status" className="pb-3 text-sm text-primary">{announcement}</p>}
        {state.kind === "loading" && <p className="text-sm text-muted-foreground">Reading local projects…</p>}
        {state.kind === "error" && <p role="alert" className="text-sm text-destructive">Local projects could not be read.</p>}
        {state.kind === "ready" && (state.projects.length ? (
          <ul aria-label="Local projects" className="divide-y divide-border">
            {state.projects.map(project => (
              <li key={project.id} className="flex flex-wrap items-center gap-1 py-1">
                <button type="button" className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-muted"
                  aria-pressed={project.id === active?.id} onClick={() => select(project.id)}>
                  <FileSpreadsheet size={18} className="shrink-0 text-primary" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-semibold">{project.name}</span>
                    <span className="text-xs text-muted-foreground">{project.kind} · {project.rowCount.toLocaleString()} rows</span>
                  </span>
                  {project.id === active?.id && <Badge variant="secondary">Active</Badge>}
                  <ChevronRight size={16} aria-hidden />
                </button>
                <Button type="button" size="sm" variant="ghost" className="text-destructive"
                  aria-label={`Delete project ${project.name}`} onClick={() => setTarget(project)}>Delete project…</Button>
              </li>
            ))}
          </ul>
        ) : <p className="rounded-lg bg-muted px-3 py-4 text-sm text-muted-foreground">Import a CSV or load the demo to start a project.</p>)}
        {target && <DeleteProjectDialog name={target.name} fallbackFocus={projectsTitle} close={() => setTarget(undefined)} confirm={async options => {
          const { cloudQueued } = await deleteProject(target.id, options);
          forgetProject(target.id);
          await refresh();
          setTarget(undefined);
          setAnnouncement(cloudQueued ? "Local project deleted. Cloud deletion queued in Ledger." : "Local project deleted.");
        }} />}
      </CardContent>
    </Card>
  );
}

export function DataPage() {
  const data = useData();
  const { active } = useProjects();
  const { search } = useLocation();
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  useEffect(() => { if (search === "?import=1") fileInput.current?.focus(); }, [search]);
  const sample = data.preview?.value;
  return (
    <div className="space-y-6">
      <PageHero step={1} name="Data" tagline="Your survey answers stay on this device."
        lead="Import survey responses and manage projects stored in this browser." />
      {data.error && <p role="alert" className="rounded-lg border border-danger-border bg-danger-surface px-4 py-3 text-sm text-destructive">{data.error}</p>}
      {data.counts && <p role="status" className="rounded-lg border border-device-border bg-device-surface px-4 py-3 text-sm font-medium text-device">
        {data.counts.imported.toLocaleString()} imported · {data.counts.skippedEmpty.toLocaleString()} skipped (blank) · {data.counts.truncated.toLocaleString()} truncated
      </p>}
      {active && <Button asChild><Link to="/codebook">Continue to Codebook</Link></Button>}
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Card className="min-w-0 gap-5 py-5">
          <CardHeader>
            <h2 className="flex items-center gap-2 font-display text-xl font-semibold"><Database size={19} className="text-device" aria-hidden /> Import a real survey</h2>
            <CardDescription>Upload a CSV with a header row, then choose the column containing response text. Only an explicitly approved audit can send selected real answers to the cloud.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className={cn("upload-zone", dragging && "border-primary bg-secondary")} onDragOver={event => {
              event.preventDefault();
              setDragging(true);
            }} onDragLeave={() => setDragging(false)} onDrop={event => {
              event.preventDefault();
              setDragging(false);
              const file = event.dataTransfer.files[0];
              if (file) void data.previewFile(file);
            }}>
              <span className="mx-auto grid size-11 place-items-center rounded-xl bg-secondary text-primary"><Upload size={21} aria-hidden /></span>
              <label className="block space-y-2">
                <span className="block font-semibold">CSV file</span>
                <input ref={fileInput} type="file" accept=".csv,text/csv" className="file-picker" disabled={data.busy} onChange={event => {
                  const file = event.currentTarget.files?.[0];
                  if (file) void data.previewFile(file);
                  event.currentTarget.value = "";
                }} />
              </label>
              <p className="text-xs text-muted-foreground">You can also drop a CSV here.</p>
            </div>
            {sample && <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="max-w-full break-all font-semibold">{data.preview?.file.name}</span>
                <Badge variant="secondary">{sample.rowCount.toLocaleString()} rows</Badge>
              </div>
              <div className="table-wrap" role="region" aria-label="CSV preview table" tabIndex={0}>
                <table aria-label="CSV preview" className="data-table">
                  <thead><tr>{sample.headers.map(header => <th key={header} scope="col">{header}</th>)}</tr></thead>
                  <tbody>{sample.records.map((row, index) => <tr key={index}>
                    {sample.headers.map(header => <td className="max-w-72 min-w-24 whitespace-pre-wrap break-words" key={header}>{row[header]}</td>)}
                  </tr>)}</tbody>
                </table>
              </div>
              <form className="flex flex-wrap items-end gap-3" onSubmit={event => { event.preventDefault(); void data.importFile(); }}>
                <label className="field min-w-40 flex-1">
                  Response column
                  <select value={data.column} onChange={event => data.setColumn(event.target.value)} disabled={data.busy}>
                    <option value="">Choose a column</option>
                    {sample.headers.map(header => <option key={header} value={header}>{header}</option>)}
                  </select>
                </label>
                <label className="field min-w-40 flex-1">
                  Row ID column (optional)
                  <select value={data.idColumn} onChange={event => data.setIdColumn(event.target.value)} disabled={data.busy}>
                    <option value="">None (use row numbers)</option>
                    {sample.headers.filter(header => header !== data.column)
                      .map(header => <option key={header} value={header}>{header}</option>)}
                  </select>
                </label>
                <Button type="submit" disabled={!data.column || data.busy}>Import responses</Button>
              </form>
            </div>}
          </CardContent>
        </Card>
        <Card className="synthetic-panel bg-synthetic-ground">
          <CardHeader>
            <h2 className="flex items-center gap-2 font-display text-xl font-semibold"><FlaskConical size={20} aria-hidden /> Fictional demo</h2>
            <p className="text-sm">Explore remote-work wellbeing responses and a ready-made codebook using fictional data.</p>
          </CardHeader>
          <CardContent className="space-y-4">
            {active?.kind === "DEMO" && <p className="flex flex-wrap items-baseline gap-2">
              <strong className="metric-value text-synthetic">{active.rowCount.toLocaleString()}</strong>
              <span className="text-sm">fictional answers in the active project</span>
            </p>}
            <Button variant="outline" className="border-synthetic-border bg-synthetic-surface text-synthetic-foreground" type="button" onClick={() => void data.loadDemo()} disabled={data.busy}>
              <FlaskConical aria-hidden /> Load demo dataset
            </Button>
          </CardContent>
        </Card>
      </div>
      <RoutingMatrix />
      <LocalProjects />
    </div>
  );
}

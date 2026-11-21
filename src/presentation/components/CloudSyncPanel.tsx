import { Cloud } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { CloudSyncJob } from "../../application/ports/cloudSync";
import { JudgeSignInPrompt } from "./JudgeSignIn";
import { useCloudAccess } from "../viewmodels/useCloudAccess";
import { useServices } from "../viewmodels/context";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";

const kinds = {
  "project-delete": "Cloud project deletion",
  "preflight-stress": "Stress set",
  "preflight-report": "Pre-flight report and codebook",
  "interrupted-preflight": "Interrupted pre-flight from an earlier version — run pre-flight again",
};
const labels = { pending: "Pending", completed: "Completed", blocked: "Blocked" };

export function CloudSyncPanel() {
  const { cloudSync, connectivity } = useServices();
  const cloudAllowed = useCloudAccess();
  const online = useSyncExternalStore(connectivity.subscribe, connectivity.isOnline);
  const [jobs, setJobs] = useState<CloudSyncJob[]>();
  const [error, setError] = useState("");
  const [acting, setActing] = useState(false);

  useEffect(() => cloudSync.subscribe(setJobs, () => setError("Cloud sync status could not be read.")), [cloudSync]);

  async function act(id: string, action: "dismiss" | "retry") {
    setActing(true);
    setError("");
    try {
      await cloudSync[action](id);
    } catch {
      setError(action === "dismiss" ? "The interrupted pre-flight could not be dismissed." : "The sync job could not be queued again.");
    } finally {
      setActing(false);
    }
  }

  const blocked = jobs?.filter(job => job.status === "blocked").length ?? 0;
  return <section aria-labelledby="cloud-sync-heading" className="mt-4 space-y-2 border-t border-border pt-4">
    <div className="flex flex-wrap items-center gap-2">
      <h3 id="cloud-sync-heading" className="flex items-center gap-2 font-display font-semibold"><Cloud size={16} className="text-cloud" aria-hidden /> Cloud sync</h3>
      {blocked > 0 && <Badge role="status" variant="synthetic">
        {blocked} sync {blocked === 1 ? "job" : "jobs"} blocked
      </Badge>}
    </div>
    {!online && <p role="status">Cloud sync is waiting for a connection (firestore/offline). Reconnect to send queued jobs.</p>}
    {!cloudAllowed && jobs?.some(job => job.status === "blocked" && job.kind !== "interrupted-preflight") &&
      <JudgeSignInPrompt detail="Sign in to retry queued cloud sync jobs." />}
    {jobs?.some(job => job.lastErrorCode === "permission-denied" && job.status === "blocked") && <p role="alert" className="text-destructive">Firestore denied a cloud sync job (firestore/permission-denied). Ask the workspace operator to check access, then retry the job.</p>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {jobs?.length ? <div className="table-wrap" tabIndex={0} role="region" aria-label="Cloud sync jobs table">
      <table className="data-table" aria-label="Cloud sync jobs">
        <thead><tr>{["Kind", "Status", "Attempts", "Error code", "Last attempt or queued time", "Action"].map(label =>
          <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{jobs.map(job => {
          const time = job.lastAttemptAt ?? job.createdAt;
          const action = job.kind === "interrupted-preflight" ? "dismiss" : "retry";
          return <tr key={job.id}>
            <td>{kinds[job.kind]}</td><td>{labels[job.status]}</td><td className="font-mono">{job.attempts}</td><td className="font-mono">{job.lastErrorCode ?? "—"}</td>
            <td>{time === undefined ? "—" : <time dateTime={new Date(time).toISOString()}>{new Date(time).toLocaleString("en")}</time>}</td>
            <td>{job.status === "blocked" && (action === "dismiss" || cloudAllowed) && <Button variant="outline" size="sm" disabled={acting}
              onClick={() => void act(job.id, action)}>{action === "dismiss" ? "Dismiss" : "Retry"}</Button>}</td>
          </tr>;
        })}</tbody>
      </table>
    </div> : !error && <p className="text-muted-foreground">{jobs ? "No cloud sync jobs yet." : "Reading cloud sync status…"}</p>}
  </section>;
}

import { useRef, useState, type RefObject } from "react";
import type { ProjectDeletionOptions } from "../../application/ports/projectDeletion";
import { ProjectDeletionBusyError } from "../../application/usecases/deleteProject";
import { useModal } from "./useModal";
import { Button } from "./ui/button";

export function DeleteProjectDialog({ name, close, confirm, fallbackFocus }: {
  name: string;
  fallbackFocus: RefObject<HTMLElement | null>;
  close(): void;
  confirm(options: ProjectDeletionOptions): Promise<void>;
}) {
  const { dialog, initialFocus, trapFocus } = useModal(fallbackFocus);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [clearLedger, setClearLedger] = useState(false);
  const [deleteCloudCopies, setDeleteCloudCopies] = useState(false);

  async function remove() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await confirm({ clearLedger, deleteCloudCopies });
    } catch (cause) {
      setError(cause instanceof ProjectDeletionBusyError ? cause.message : "The project could not be deleted. Try again.");
      pending.current = false;
      setBusy(false);
    }
  }

  return <dialog ref={dialog} onKeyDown={trapFocus} aria-labelledby="project-delete-title" aria-describedby="project-delete-description"
    className="workspace-dialog"
    onCancel={event => {
      event.preventDefault();
      if (!pending.current) close();
    }}>
    <form className="space-y-4" onSubmit={event => { event.preventDefault(); void remove(); }}>
      <h2 id="project-delete-title" className="text-lg font-semibold">Delete project?</h2>
      <p className="break-words text-sm font-semibold">{name}</p>
      <p id="project-delete-description" className="text-sm text-muted-foreground">
        This permanently deletes this project's local rows, labels, runs, gold sample, consents, prompt versions, codebooks,
        pre-flight runs and reports, stress sets used only by this project, and sync jobs.
      </p>
      <fieldset disabled={busy} className="space-y-3 rounded-lg border p-3 text-sm">
        <p className="text-muted-foreground">Ledger metadata contains no survey text and is kept by default.</p>
        <label className="flex items-start gap-2">
          <input type="checkbox" checked={clearLedger} onChange={event => setClearLedger(event.target.checked)} className="mt-0.5 size-4 accent-primary" />
          Also clear ledger entries for this project
        </label>
        <label className="flex items-start gap-2">
          <input type="checkbox" checked={deleteCloudCopies} onChange={event => setDeleteCloudCopies(event.target.checked)} className="mt-0.5 size-4 accent-primary" />
          Also delete this project's cloud copies
        </label>
        <p className="text-muted-foreground">Cloud copies include codebook versions, reports, and synthetic sets. Cloud deletion is queued while offline.</p>
      </fieldset>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button ref={initialFocus} type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button>
        <Button type="submit" variant="destructive" disabled={busy}>{busy ? "Deleting…" : "Delete project"}</Button>
      </div>
    </form>
  </dialog>;
}

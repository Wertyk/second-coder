import { useEffect, useRef, useState } from "react";
import type { CodebookFormatIssue } from "../../application/ports/codebookJson";
import type { Project, CodebookVersion } from "../../application/ports/repositories";
import type { AppServices } from "../../application/services";
import type { CodebookEdit } from "../../domain/codebook/editor";
import type { Codebook } from "../../domain/codebook/types";
import { useServices } from "./context";
import { useProjects } from "./projects";

type EditorState = {
  draft: Codebook;
  head: CodebookVersion | null;
  history: CodebookVersion[];
};

type Write = "save" | "import" | "copy";
type Operation = Write | "export";
type WriteResult = Awaited<ReturnType<AppServices["codebook"]["save" | "importJson" | "copy"]>>;
type Feedback = { operation: Operation; message: string } & (
  { kind: "success" } | { kind: "error"; issues?: CodebookFormatIssue[]; stale?: boolean }
);

const verbs = { save: "Saved", import: "Imported", copy: "Copied" };
const failureMessages: Record<Extract<WriteResult, { ok: false }>["error"], string> = {
  "invalid-json": "The file is not valid JSON.",
  "invalid-format": "The file does not match the codebook JSON format.",
  "invalid-codebook": "Correct the codebook validation errors before saving.",
  "project-not-found": "The project is no longer available.",
  "source-unavailable": "The selected project's codebook is no longer available.",
  "stale-codebook": "Another tab saved a newer version. Reload the editor before trying again.",
};

export function useCodebook(project: Project) {
  const { codebook, fileSink } = useServices();
  const { refresh } = useProjects();
  const { id } = project;
  const [editor, setEditor] = useState<EditorState>();
  const [loadError, setLoadError] = useState("");
  const [feedback, setFeedback] = useState<Feedback>();
  const [operation, setOperation] = useState<Operation>();
  const [revision, setRevision] = useState(0);
  const pending = useRef(false);

  useEffect(() => {
    let active = true;
    void codebook.load(id).then(({ head, history }) => {
      if (active) setEditor({ head, history, draft: head?.json ?? codebook.newDraft(id) });
    }, () => {
      if (active) setLoadError("The codebook could not be read from local storage.");
    });
    return () => { active = false; };
  }, [codebook, id, revision]);

  function apply(edit: CodebookEdit) {
    setFeedback(value => value?.kind === "error" ? value : undefined);
    setEditor(current => current && ({ ...current, draft: codebook.edit(current.draft, edit) }));
  }

  async function perform(action: Operation, execute: () => Promise<void>, failure: string) {
    if (pending.current) return;
    pending.current = true;
    setOperation(action);
    setFeedback(undefined);
    try {
      await execute();
    } catch {
      setFeedback({ kind: "error", operation: action, message: failure });
    } finally {
      pending.current = false;
      setOperation(undefined);
    }
  }

  async function write(action: Write, execute: (current: EditorState) => Promise<WriteResult>) {
    if (!editor) return;
    const failure = action === "import" ? "The codebook file could not be read or saved." : "The codebook could not be saved to local storage.";
    await perform(action, async () => {
      const result = await execute(editor);
      if (!result.ok) {
        setFeedback({
          kind: "error", operation: action, message: failureMessages[result.error],
          issues: action !== "save" && "issues" in result ? result.issues : undefined,
          stale: result.error === "stale-codebook",
        });
        return;
      }
      const { head, changed } = result;
      setEditor({ head, draft: head.json, history: changed ? [head, ...editor.history] : editor.history });
      setFeedback({ kind: "success", operation: action, message: `${changed ? verbs[action] : "No changes to"} version ${head.version} · ${head.hash.slice(0, 8)}` });
      if (changed) await refresh();
    }, failure);
  }

  function reload() {
    setLoadError("");
    setFeedback(undefined);
    setEditor(undefined);
    setRevision(value => value + 1);
  }

  const issues = editor ? codebook.validate(editor.draft) : [];
  return {
    editor, issues, apply, reload, operation, loadError, feedback,
    save: () => write("save", current => codebook.save(id, current.draft, current.head?.id ?? null)),
    importFile: (file: File) => write("import", async current => codebook.importJson(id, await file.text(), current.head?.id ?? null)),
    copyFrom: (sourceId: string) => write("copy", current => codebook.copy(id, sourceId, current.head?.id ?? null)),
    exportFile: () => perform("export", async () => {
      const exported = await codebook.exportJson(id);
      if (!exported) throw new Error("No saved codebook.");
      fileSink.download(exported.filename, exported.content, "application/json");
    }, "The saved codebook could not be exported."),
  };
}

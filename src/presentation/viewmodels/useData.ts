import { useRef, useState } from "react";
import type { CsvPreview } from "../../application/ports/csv";
import type { ImportCounts } from "../../domain/dataset/importRows";
import { useServices } from "./context";
import { useProjects } from "./projects";

const messages = {
  "empty-file": "This CSV file is empty.",
  "no-columns": "The first row must contain column names.",
  "parse-error": "The CSV could not be parsed. Check its headers, quotes and delimiters.",
  "invalid-column": "Choose a response column from the preview.",
  "invalid-id-column": "Choose a row ID column different from the response column.",
  "duplicate-row-id": "Row IDs must be unique, including ordinals used for blank IDs. Choose a different ID column or correct the CSV.",
  "demo-not-available": "Demo dataset is unavailable. You can import your own CSV.",
  "invalid-demo": "The demo files are incomplete or invalid.",
};

export function useData() {
  const { datasets, demo } = useServices();
  const { select, refresh } = useProjects();
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ file: File; value: CsvPreview }>();
  const [column, setResponseColumn] = useState("");
  const [idColumn, setIdColumn] = useState("");
  const [error, setError] = useState("");
  const [counts, setCounts] = useState<ImportCounts>();
  const pending = useRef(false);

  async function perform(action: () => Promise<unknown>, failure: string) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setCounts(undefined);
    setError("");
    try {
      return await action();
    } catch {
      setError(failure);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const previewFile = (file: File) => perform(async () => {
    setPreview(undefined);
    setResponseColumn("");
    setIdColumn("");
    const result = await datasets.preview(file);
    if (result.ok) {
      setPreview({ file, value: result.value });
      if (result.value.headers.length === 1) setResponseColumn(result.value.headers[0]);
    } else setError(messages[result.error]);
  }, "This CSV file could not be read.");

  const importFile = () => perform(async () => {
    if (!preview) return;
    const result = await datasets.commit(preview.file, column, idColumn || undefined);
    if (!result.ok) return setError(messages[result.error]);
    setCounts(result.counts);
    setPreview(undefined);
    select(result.project.id);
    await refresh();
  }, "The CSV could not be saved to local storage.");

  const loadDemo = () => perform(async () => {
    const result = await demo();
    if (!result.ok) return setError(messages[result.error]);
    setCounts(result.counts);
    select(result.project.id);
    await refresh();
    return true;
  }, "The demo files could not be loaded.");

  function setColumn(value: string) {
    setResponseColumn(value);
    if (value === idColumn) setIdColumn("");
  }

  return { busy, preview, column, setColumn, idColumn, setIdColumn, error, counts, previewFile, importFile, loadDemo };
}

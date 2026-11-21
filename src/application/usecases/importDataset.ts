import { collectRows, readSourceId } from "../../domain/dataset/importRows";
import { markSensitive } from "../../domain/privacy/markSensitive";
import { REAL_DATA_LOCK, type BrowserLockPort } from "../ports/browser";
import type { CsvFile, CsvParserPort } from "../ports/csv";
import type { DatasetRow, LocalDataPorts, Project } from "../ports/repositories";
import type { IdPort } from "../ports/runtime";

export function importDataset({ csv, projects, rows, transaction, ids, lock, maxChars }: Pick<LocalDataPorts, "projects" | "rows" | "transaction"> & {
  csv: CsvParserPort; ids: IdPort; lock: Pick<BrowserLockPort, "run">; maxChars?: number;
}) {
  return {
    preview: (file: CsvFile) => csv.preview(file),
    async commit(file: CsvFile, column: string, idColumn?: string) {
      const parsed = await csv.parse(file);
      if (!parsed.ok) return parsed;
      if (!parsed.value.headers.includes(column)) return { ok: false, error: "invalid-column" } as const;
      if (idColumn !== undefined && (idColumn === column || !parsed.value.headers.includes(idColumn))) {
        return { ok: false, error: "invalid-id-column" } as const;
      }
      const prepared = collectRows(parsed.value.records, column, maxChars, idColumn);
      if (idColumn !== undefined) {
        const sourceIds = parsed.value.records.map(record => readSourceId(record, idColumn)).filter(id => id !== undefined);
        const exportedIds = new Set(prepared.rows.map(row => row.sourceId ?? String(row.ordinal)));
        if (new Set(sourceIds).size !== sourceIds.length || exportedIds.size !== prepared.rows.length) {
          return { ok: false, error: "duplicate-row-id" } as const;
        }
      }
      const project: Project = {
        id: ids.next(), name: file.name.replace(/\.csv$/i, "").trim() || "Imported survey",
        kind: "REAL", activeCodebookId: null,
      };
      const stored: DatasetRow[] = prepared.rows.map(row => ({
        ...row, id: `${project.id}:${row.ordinal}`, projectId: project.id, text: markSensitive(row.text),
      }));
      await lock.run(REAL_DATA_LOCK, { mode: "exclusive" }, () => transaction.run(async () => {
        await projects.add(project);
        await rows.addMany(stored);
      }));
      return { ok: true, project, counts: prepared.counts } as const;
    },
  };
}

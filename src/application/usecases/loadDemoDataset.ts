import { validateCodebook } from "../../domain/codebook/editor";
import { collectRows } from "../../domain/dataset/importRows";
import { markDemo } from "../../domain/privacy/brands";
import type { CsvParserPort } from "../ports/csv";
import type { DemoDatasetSource } from "../ports/demoDataset";
import type { DatasetRow, LocalDataPorts, Project } from "../ports/repositories";
import type { HashPort, IdPort } from "../ports/runtime";
import { makeVersion } from "./editCodebook";

export const DEMO_NAME = "SYNTHETIC: Remote Work Wellbeing (fictional)";
const DEMO_SLUG = "remote-work-wellbeing";

export function loadDemoDataset({ demo, csv, projects, rows, codebooks, transaction, ids, hash }: LocalDataPorts & {
  demo: DemoDatasetSource; csv: CsvParserPort; ids: IdPort; hash: HashPort;
}) {
  return async () => {
    const dataset = await demo.load(DEMO_SLUG);
    if (!dataset) return { ok: false, error: "demo-not-available" } as const;
    const parsed = await csv.parse(dataset.responses);
    if (!parsed.ok || !parsed.value.headers.includes("text") || validateCodebook(dataset.codebook).length) {
      return { ok: false, error: "invalid-demo" } as const;
    }
    const prepared = collectRows(parsed.value.records, "text", undefined, "row_id");
    if (!prepared.counts.imported) return { ok: false, error: "invalid-demo" } as const;
    const project: Project = { id: ids.next(), name: DEMO_NAME, kind: "DEMO", activeCodebookId: null };
    const entries: DatasetRow[] = prepared.rows.map(row => ({
      ...row, id: `${project.id}:${row.ordinal}`, projectId: project.id, text: markDemo(row.text),
      synthetic: true,
    }));
    const initialVersion = makeVersion(project.id, dataset.codebook, 1, await hash.sha256(dataset.codebook));
    await transaction.run(async () => {
      await projects.add(project);
      await rows.addMany(entries);
      await codebooks.append(initialVersion);
    });
    return { ok: true, project: { ...project, activeCodebookId: initialVersion.id }, counts: prepared.counts } as const;
  };
}

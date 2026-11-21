import type { Codebook, Row } from "../../domain/codebook/types";
import type { DemoText, SensitiveText } from "../../domain/privacy/brands";

export interface Project {
  id: string;
  name: string;
  kind: "REAL" | "DEMO";
  activeCodebookId: string | null;
  activePromptVersionId?: string | null;
}

export type DatasetRow = Omit<Row, "datasetId" | "text"> & {
  projectId: string;
  ordinal: number;
  sourceId?: string;
} & (
  { text: SensitiveText; synthetic?: never } |
  { text: DemoText; synthetic: true }
);

export interface CodebookVersion {
  id: string;
  projectId: string;
  hash: string;
  version: number;
  json: Codebook;
}

export interface ProjectRepository {
  add(project: Project): Promise<void>;
  get(id: string): Promise<Project | undefined>;
  list(): Promise<Project[]>;
}

export interface RowRepository {
  addMany(rows: readonly DatasetRow[]): Promise<void>;
  list(projectId: string): Promise<DatasetRow[]>;
  count(projectId: string): Promise<number>;
}

export interface CodebookRepository {
  head(projectId: string): Promise<CodebookVersion | null>;
  history(projectId: string): Promise<CodebookVersion[]>;
  append(version: CodebookVersion): Promise<void>;
}

export interface LocalDataTransaction {
  run<T>(operation: () => Promise<T>): Promise<T>;
}

export interface LocalDataPorts {
  projects: ProjectRepository;
  rows: RowRepository;
  codebooks: CodebookRepository;
  transaction: LocalDataTransaction;
}

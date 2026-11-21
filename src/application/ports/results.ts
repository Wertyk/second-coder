import type { CompileReport, ExportedPreflight } from "../../domain/compile/report";
import type { Label } from "../../domain/codebook/types";
import type { ReliabilityContext } from "./reliability";
import type { CodebookVersion } from "./repositories";

export interface ResultsSnapshot extends ReliabilityContext {
  activeBook?: CodebookVersion;
  latestReport?: CompileReport;
  reviews: Label[];
  consentedIds: string[];
}

export interface ResultsStore {
  readResults(projectId: string): Promise<ResultsSnapshot>;
}

export interface RecordedPreflightStore {
  useRecorded(projectId: string, report: ExportedPreflight): Promise<boolean>;
}

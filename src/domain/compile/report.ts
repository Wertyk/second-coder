import type { Codebook, CompiledPrompt, SyntheticExample } from "../codebook/types";
import type { PreflightMetrics, RoutingThreshold, ValidationWatchlistEntry, WeakCode } from "./metrics";
import type { StopReason } from "./selection";

export type DeviceSource = "on_device" | "in_cloud" | "mixed";

export interface TeacherRequestProvenance {
  models: string[];
  /** Absent for older saved requests that only recorded the final model. */
  usedFallback?: boolean;
}

export interface TeacherConfiguration {
  initial: string[];
  changes: string[][];
}

export function summarizeTeacherRequests(requests: readonly TeacherRequestProvenance[]) {
  const models = [...new Set(requests.flatMap(request => request.models))];
  const usedFallback = requests.some(request => request.usedFallback) ? true :
    requests.length > 0 && requests.every(request => request.usedFallback === false) ? false : undefined;
  return { models, usedFallback };
}

export interface StressSet {
  id: string;
  projectId: string;
  codebookHash: string;
  generatorVersion: string;
  train: SyntheticExample[];
  val: SyntheticExample[];
  teacherModels: { train: string; val: string };
  teacherRequests?: TeacherRequestProvenance[];
}

export interface PreflightIteration {
  prompt: CompiledPrompt;
  train: PreflightMetrics;
  val: PreflightMetrics;
  weak: WeakCode[];
  ignoredChanges: string[];
  accepted: boolean;
  nanoCalls: number;
  msPerRow: number;
  onDeviceCount: number;
  inCloudCount: number;
}

export interface CompileReport {
  id: string;
  projectId: string;
  codebookId: string;
  codebookHash: string;
  createdAt: number;
  teacherModel: string;
  teacherModels?: string[];
  teacherFallbackUsed?: boolean;
  teacherRequests?: TeacherRequestProvenance[];
  routeMinimumAccuracy?: number;
  teacherConfiguration?: TeacherConfiguration;
  deviceSource: DeviceSource;
  syntheticCount: number;
  iterations: PreflightIteration[];
  selectedVersion: number;
  stopReason: StopReason;
  budgetOverage?: number;
  threshold: RoutingThreshold;
  validationWatchlist: ValidationWatchlistEntry[];
}

export interface PromptVersion extends CompiledPrompt {
  calibrationSource?: "recorded";
  recordedReport?: ExportedPreflight;
  projectId: string;
  codebookId: string;
  codebookHash: string;
  threshold: RoutingThreshold;
  metrics: { trainAccuracy: number | null; valAccuracy: number | null; valKappa: number | null };
}

export interface CompileResult {
  report: CompileReport;
  selected: PromptVersion;
  codebook: Codebook;
}

export interface ReportEnvironment {
  chromeMajor?: number;
  userAgentBrand?: string;
  recordedAt: string;
}

export interface ExportedPreflight extends CompileReport {
  portablePrompt: boolean;
  environment: ReportEnvironment;
  recording?: { chromeVersion: string; onDeviceModel: string; machine: string; notes: string };
}

export type CalibrationAttribution =
  | { calibrationSource: "live"; recordingLabel?: never }
  | { calibrationSource: "recorded"; recordingLabel: string };

export function calibrationAttribution(prompt: PromptVersion): CalibrationAttribution {
  if (prompt.calibrationSource !== "recorded") return { calibrationSource: "live" };
  const report = prompt.recordedReport;
  const chrome = report?.recording?.chromeVersion.match(/^\d+/u)?.[0] ?? report?.environment.chromeMajor;
  const date = report && new Date(report.createdAt).toISOString().slice(0, 10);
  const recordingLabel = ["Recorded calibration", chrome && `Chrome ${chrome}`, date].filter(Boolean).join(" · ");
  return { calibrationSource: "recorded", recordingLabel };
}

import { z } from "./zod";
import { CONFIDENCES, INVALID_CODE, isCodeId } from "../../domain/codebook/types";
import type { ExportedPreflight } from "../../domain/compile/report";

const count = z.number().int().nonnegative();
const ratio = z.number().min(0).max(1);
const agreement = z.number().min(-1).max(1).nullable();
const confidence = z.enum(CONFIDENCES);
const code = z.string().refine(value => isCodeId(value) || value === INVALID_CODE);
const strings = z.array(z.string());
const accuracy = z.object({ n: count, correct: count, acc: ratio.nullable() });
const metrics = z.object({
  n: count, correct: count, accuracy: ratio.nullable(), invalid: count, kappa: agreement, macroF1: ratio.nullable(),
  labels: z.array(code), matrix: z.array(z.array(count)),
  confusions: z.array(z.object({ gold: code, pred: code, count })),
  perCode: z.record(code, z.object({
    p: ratio, r: ratio, f1: ratio, support: count, kappa: agreement,
    flag: z.enum(["absent", "no_gold_instances", "never_predicted"]).nullable(), unstable: z.boolean(),
  })),
  byKind: z.partialRecord(z.enum(["typical", "hard_positive", "boundary", "vague", "off_topic", "no_factor", "multi_factor"]), accuracy),
  calibration: z.record(confidence, accuracy),
});

const prompt = z.object({
  id: z.string().min(1), version: count, parentId: z.string().optional(), author: z.enum(["builder", "teacher"]),
  systemPrompt: z.string(), systemTokensEst: count, trimmed: strings, teacherModel: z.string().optional(),
  spec: z.object({
    changeNotes: z.string(), fewShotIds: strings, rules: strings,
    codes: z.array(z.object({ id: code, definition: z.string(), includeCues: strings, excludeCues: strings })),
  }),
});

const recorded = z.object({
  id: z.string().min(1), projectId: z.string().min(1), codebookId: z.string().min(1), codebookHash: z.string().regex(/^[0-9a-f]{64}$/u),
  createdAt: count.max(8.64e15), teacherModel: z.string().min(1), teacherModels: strings.optional(), teacherFallbackUsed: z.boolean().optional(),
  teacherRequests: z.array(z.object({ models: z.array(z.string().min(1)).min(1), usedFallback: z.boolean().optional() })).optional(),
  teacherConfiguration: z.object({ initial: strings.min(1), changes: z.array(strings.min(1)) }).optional(),
  routeMinimumAccuracy: ratio.optional(),

  deviceSource: z.enum(["on_device", "mixed", "in_cloud"]), syntheticCount: count,
  iterations: z.array(z.object({
    prompt, train: metrics, val: metrics, weak: z.array(z.object({ code, reasons: strings })), ignoredChanges: strings,
    accepted: z.boolean(), nanoCalls: count, msPerRow: z.number().nonnegative(), onDeviceCount: count, inCloudCount: count,
  })).min(1),
  selectedVersion: count, stopReason: z.enum(["PASSED_PREFLIGHT", "TARGET", "PLATEAU", "MAX_ITERS", "CLOUD_ERROR"]),
  budgetOverage: count.optional(),
  threshold: z.object({ levels: z.array(confidence), pooledAcc: ratio.nullable(), coverage: ratio }),
  validationWatchlist: z.array(z.object({ code, support: count })),
  portablePrompt: z.boolean(),
  environment: z.object({ chromeMajor: count.optional(), userAgentBrand: z.string().optional(), recordedAt: z.iso.datetime() }),
  recording: z.object({
    chromeVersion: z.string().trim().min(1), onDeviceModel: z.string().trim().min(1), machine: z.string(), notes: z.string(),
  }).optional(),
}).refine(report => {
  const versions = report.iterations.map(({ prompt }) => prompt.version);
  const promptIds = new Set(report.iterations.map(({ prompt }) => prompt.id));
  const onDevice = report.iterations.some(step => step.onDeviceCount > 0);
  const inCloud = report.iterations.some(step => step.inCloudCount > 0);
  const observedSource = inCloud ? (onDevice ? "mixed" : "in_cloud") : "on_device";
  const selected = report.iterations.find(({ prompt }) => prompt.version === report.selectedVersion);
  return versions[0] === 0 && new Set(versions).size === versions.length && promptIds.size === versions.length &&
    observedSource === report.deviceSource && (onDevice || inCloud) &&
    selected?.accepted && (!report.portablePrompt || selected.prompt.systemPrompt.trim().length > 0) &&
    report.threshold.levels.every((level, index) => level === CONFIDENCES[index]) &&
    report.iterations.every(({ prompt, val }) => (!prompt.parentId || promptIds.has(prompt.parentId)) &&
      prompt.spec.codes.every(({ id }) => Object.hasOwn(val.perCode, id)));
});

export async function loadRecordedPreflight(fetchFile = fetch): Promise<ExportedPreflight | null> {
  try {
    const response = await fetchFile(`${import.meta.env.BASE_URL}demo/remote-work-wellbeing/compile_report.json`);
    if (!response.ok || response.headers.get("content-type")?.includes("text/html")) return null;
    const result = recorded.safeParse(await response.json());
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

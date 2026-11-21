import { spikeAudit, spikeCall } from "./audit";
import { codebookHash, hashCanonical } from "../../domain/codebook/hash";
import type { SyntheticExample, SyntheticSplit } from "../../domain/codebook/types";
import { specGrid, type GenerationSpec } from "../../domain/compile/specGrid";
import {
  isObject, mergeSyntheticItems, parseGenerationItems, restoreSyntheticItems, specsToRepair, summarizeSyntheticSplit,
} from "../../domain/compile/synthetic";
import { buildT1Prompt } from "../../domain/compile/teacherPrompts";
import { defaults } from "../../application/config/defaults";
import { runTeacher, type TeacherConfig, type TeacherMetrics } from "../../infrastructure/ai/teacher";
import { syntheticSchema } from "../../infrastructure/ai/teacherSchemas";
import { demoCodebook } from "../demo/codebook";
import { spikeTeacherConfig, type TeacherModel } from "./teacherModels";

export const syntheticSeed = 20261119;
export const syntheticSplits = ["train", "val"] as const;
const specs = specGrid(demoCodebook, 4, syntheticSeed);
const grids = {
  train: specs.filter(spec => spec.split === "train"),
  val: specs.filter(spec => spec.split === "val"),
};
export const syntheticSchemaVersion = "second-coder.synthetic/v2";
const legacyVersion = "second-coder.synthetic/v1";

async function spikeHashes() {
  const [current, legacy] = await Promise.all([
    codebookHash(demoCodebook, crypto.subtle),
    hashCanonical(demoCodebook, crypto.subtle),
  ]);
  return { current, legacy };
}

type SplitStatus = ReturnType<typeof summarizeSyntheticSplit> & { repairAttempted: boolean };
type SplitTeacherMetrics = TeacherMetrics & { models: string[] };

export interface SyntheticSet {
  schema: typeof syntheticSchemaVersion;
  seed: number;
  codebookHash: string;
  items: SyntheticExample[];
  teacherCalls: Partial<Record<SyntheticSplit, SplitTeacherMetrics>>;
  splitStatus: Record<SyntheticSplit, SplitStatus>;
}

function buildSet(
  hash: string,
  items: SyntheticExample[] = [],
  teacherCalls: SyntheticSet["teacherCalls"] = {},
  previousStatus?: unknown,
  repairing?: SyntheticSplit,
): SyntheticSet {
  function status(split: SyntheticSplit): SplitStatus {
    const prior = isObject(previousStatus) ? previousStatus[split] : undefined;
    return {
      ...summarizeSyntheticSplit(grids[split], items),
      repairAttempted: repairing === split || (isObject(prior) && prior.repairAttempted === true),
    };
  }

  return {
    schema: syntheticSchemaVersion, seed: syntheticSeed, codebookHash: hash, items, teacherCalls,
    splitStatus: { train: status("train"), val: status("val") },
  };
}

function isLatency(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function readMetrics(value: unknown): SplitTeacherMetrics | undefined {
  if (!isObject(value)) return undefined;
  const { model, models, attempts, latencyMs, totalLatencyMs } = value;
  if (typeof model === "string" && typeof attempts === "number" && Number.isSafeInteger(attempts) && attempts > 0 &&
      isLatency(latencyMs) && isLatency(totalLatencyMs)) {
    const names = Array.isArray(models) ? models.filter((name): name is string => typeof name === "string") : [];
    return { model, models: [...new Set([...names, model])], attempts, latencyMs, totalLatencyMs };
  }
}

function decodeSynthetic(json: string, hashes: Awaited<ReturnType<typeof spikeHashes>>, allowLegacy: boolean): SyntheticSet {
  const value: unknown = JSON.parse(json);
  if (!isObject(value) ||
      (value.schema !== syntheticSchemaVersion && !(allowLegacy && value.schema === legacyVersion)) ||
      value.seed !== syntheticSeed || (value.codebookHash !== hashes.current && value.codebookHash !== hashes.legacy)) {
    throw new Error("Load a fictional dataset exported by this harness for the current codebook and seed.");
  }
  const saved = restoreSyntheticItems(value.items, specs, hashes.current);
  const train = mergeSyntheticItems(grids.train, [], saved);
  const val = mergeSyntheticItems(grids.val, [], saved, train);
  const teacherCalls: SyntheticSet["teacherCalls"] = {};
  for (const split of syntheticSplits) {
    const metrics = isObject(value.teacherCalls) ? readMetrics(value.teacherCalls[split]) : undefined;
    if (metrics) teacherCalls[split] = metrics;
  }
  return buildSet(hashes.current, [...train, ...val], teacherCalls, value.splitStatus);
}

export async function parseSyntheticSet(json: string): Promise<SyntheticSet> {
  return decodeSynthetic(json, await spikeHashes(), true);
}

export function isSyntheticUsable(data: SyntheticSet): boolean {
  return syntheticSplits.every(split => data.splitStatus[split].usable);
}

function readCache(hashes: Awaited<ReturnType<typeof spikeHashes>>): SyntheticSet | undefined {
  const cached = localStorage.getItem(syntheticSchemaVersion);
  return cached === null ? undefined : decodeSynthetic(cached, hashes, false);
}

interface GenerationContext {
  grid?: readonly GenerationSpec[];
  existing?: readonly SyntheticExample[];
  training?: readonly SyntheticExample[];
  onAttempt?: (attempts: number) => void;
  retry?: boolean;
}

export async function requestT1(
  requested: readonly GenerationSpec[], hash: string, config: TeacherConfig,
  { grid = requested, existing = [], training = [], onAttempt, retry = false }: GenerationContext = {},
) {
  const { systemInstruction, userPrompt } = buildT1Prompt(demoCodebook, requested);
  function reviewOutput(text: string) {
    const review = parseGenerationItems(text, requested, hash);
    const items = mergeSyntheticItems(grid, existing, [...review.accepted.values()], training);
    return { items, unresolved: specsToRepair(requested, items), structurallyValid: review.structurallyValid };
  }
  const { text, ...call } = await runTeacher({
    systemInstruction,
    userPrompt,
    response: { kind: "structured", schema: syntheticSchema(requested.map(spec => spec.id)) },
    temperature: 1,
    thinkingLevel: "low",
    validate: text => {
      const reviewed = reviewOutput(text);
      return reviewed.structurallyValid && !reviewed.unresolved.length ? "ok" : "invalid";
    },
  }, config, spikeCall(retry ? "generation/retry" : "generation", "teacher", requested.length, "CODEBOOK"), spikeAudit, onAttempt);
  return { ...call, ...reviewOutput(text) };
}

export async function generateSynthetic(
  onUpdate: (data: SyntheticSet) => void, teacherModel: TeacherModel = defaults.teacher_model,
): Promise<SyntheticSet> {
  const run = () => generateSet(onUpdate, teacherModel);
  // Keep the cache used by validation stable across concurrent generation runs.
  const locks = globalThis.navigator?.locks;
  return locks ? locks.request("second-coder:spike-synthetic", run) : run();
}

async function generateSet(onUpdate: (data: SyntheticSet) => void, teacherModel: TeacherModel) {
  const config = spikeTeacherConfig(teacherModel);
  const hashes = await spikeHashes();
  const hash = hashes.current;
  let data = readCache(hashes) ?? buildSet(hash);
  onUpdate(data);

  function publish(next: SyntheticSet) {
    cacheSynthetic(next);
    data = next;
    onUpdate(next);
  }

  async function requestSplit(split: SyntheticSplit, requested: readonly GenerationSpec[], repair: boolean) {
    if (repair) publish(buildSet(hash, data.items, data.teacherCalls, data.splitStatus, split));
    const previousTrain = data.items.filter(item => item.split === "train");
    const previousVal = data.items.filter(item => item.split === "val");
    const { items, unresolved, model, attempts, latencyMs, totalLatencyMs } = await requestT1(requested, hash, config, {
      grid: grids[split], existing: split === "train" ? previousTrain : previousVal,
      training: split === "val" ? previousTrain : [], retry: repair,
    });

    const train = split === "train" ? items : previousTrain;
    const val = split === "val" ? items : mergeSyntheticItems(grids.val, previousVal, [], train);
    const previous = data.teacherCalls[split];
    const teacherCalls = {
      ...data.teacherCalls,
      [split]: {
        model,
        models: [...new Set([...(previous?.models ?? []), model])],
        attempts: (previous?.attempts ?? 0) + attempts,
        latencyMs,
        totalLatencyMs: (previous?.totalLatencyMs ?? 0) + totalLatencyMs,
      },
    };
    publish(buildSet(hash, [...train, ...val], teacherCalls, data.splitStatus, repair ? split : undefined));
    return unresolved;
  }

  for (const split of syntheticSplits) {
    const status = data.splitStatus[split];
    if (status.usable) continue;
    let unresolved = specsToRepair(grids[split], data.items);
    const wasStarted = status.missing < status.total || status.repairAttempted || data.teacherCalls[split] !== undefined;
    if (!wasStarted) {
      unresolved = await requestSplit(split, unresolved, false);
    }
    if (unresolved.length > 0) await requestSplit(split, unresolved, true);
  }
  return data;
}

export function cacheSynthetic(data: SyntheticSet) {
  localStorage.setItem(syntheticSchemaVersion, JSON.stringify(data));
}

export async function cachedSynthetic(): Promise<SyntheticSet | undefined> {
  return readCache(await spikeHashes());
}

export function clearSyntheticCache() {
  localStorage.removeItem(syntheticSchemaVersion);
  localStorage.removeItem(legacyVersion);
}

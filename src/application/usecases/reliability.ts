import { csvCell } from "../../domain/dataset/csv";

import { codeIds, INVALID_CODE, isReviewedAiCoder, REVIEWED_AI_CODER, type Label } from "../../domain/codebook/types";
import { codingCoverage } from "../../domain/coding/plan";
import { calibrationAttribution } from "../../domain/compile/report";
import { DEMO_SEED } from "../../domain/demo/specGrid";
import { preflightSummary, scorePair } from "../../domain/reliability/certificate";
import {
  adjudicatedCode, adjudicationSummary, clarificationFlags, DEMO_GOLD_MINIMUM, disagreementGroups, disagreementQueue, drawSample, isIndependentReference,
} from "../../domain/reliability/gold";
import type { DeviceModelPort } from "../ports/deviceModel";
import type { ConfigPort } from "../ports/config";
import type { CsvParserPort } from "../ports/csv";
import type { DemoGoldSource, GoldSample, ReliabilityContext, ReliabilityStore } from "../ports/reliability";
import type { DatasetRow } from "../ports/repositories";
import type { ClockPort } from "../ports/runtime";
import { ReliabilityError } from "./requestAudit";

export function labelMap<T extends Label>(labels: readonly T[]) {
  return new Map([...labels].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    .map(label => [label.rowId, label]));
}

export function goldLabels(state: ReliabilityContext) {
  const sampled = new Set(state.sample?.rowIds);
  return labelMap(state.labels.filter(label => isIndependentReference(label) &&
    sampled.has(label.rowId) && label.codebookHash === state.book?.hash));
}

export function adjudications(state: ReliabilityContext, gold = goldLabels(state)) {
  const candidates = state.labels.filter(label => label.coder === "human" && label.round === "adjudicated");
  const byId = new Map(candidates.map(label => [label.id, label]));
  const valid = candidates.filter(label => {
    const root = gold.get(label.rowId);
    if (!root) return false;
    const seen = new Set([label.id]);
    let parentId = label.supersedes;
    while (parentId && parentId !== root.id) {
      const parent = byId.get(parentId);
      if (!parent || parent.rowId !== label.rowId || seen.has(parentId)) return false;
      seen.add(parentId);
      parentId = parent.supersedes;
    }
    return parentId === root.id;
  });
  const superseded = new Set(valid.map(label => label.supersedes));
  return labelMap(valid.filter(label => !superseded.has(label.id)));
}

export function auditorLabels(state: ReliabilityContext) {
  return labelMap(state.labels.filter(label => label.coder === "auditor" && label.codebookHash === state.book?.hash));
}

function makeGoldLabel(
  sample: GoldSample, rowId: string, code: string, codebookHash: string, createdAt: number,
  coder: "human" | typeof REVIEWED_AI_CODER = "human",
): Label {
  return {
    id: JSON.stringify([sample.projectId, rowId, "gold_independent"]), rowId, code, codebookHash,
    coder, round: "independent", createdAt,
  };
}

function sampleRows(state: ReliabilityContext) {
  const byId = new Map(state.rows.map(row => [row.id, row]));
  return state.sample?.rowIds.flatMap(rowId => {
    const row = byId.get(rowId);
    return row ? [row] : [];
  }) ?? [];
}

function canComplete(state: ReliabilityContext, gold: ReadonlyMap<string, Label>) {
  if (!state.sample || !state.prompt || !state.sample.rowIds.length) return false;
  const nano = labelMap(state.coding);
  return state.sample.rowIds.every(id => gold.has(id) && nano.has(id));
}

function freeze(state: ReliabilityContext, sample: GoldSample, gold: ReadonlyMap<string, Label>, now: number): GoldSample {
  const codes = [...codeIds(state.book!.json), INVALID_CODE];
  const nano = labelMap(state.coding);
  const auto = new Map([...nano].filter(([, label]) => label.routing === "auto"));
  return { ...sample, frozen: {
    at: now, promptVersionId: state.prompt!.id,
    independent: scorePair("nano", "gold_independent", nano, gold, codes),
    auto: scorePair("nano", "gold_independent", auto, gold, codes),
  } };
}

export function buildCertificate(state: ReliabilityContext) {
  const { book, sample, prompt } = state;
  if (!sample?.frozen || !book || !prompt) return null;
  const { frozen } = sample;
  const codes = [...codeIds(book.json), INVALID_CODE];
  const nano = labelMap(state.coding);
  const gold = goldLabels(state);
  const resolutions = adjudications(state, gold);
  const consensus = new Map([...gold, ...resolutions]);
  const auditor = auditorLabels(state);
  const auto = [...nano.values()].filter(label => label.routing === "auto").length;

  return {
    schema: "second-coder.certificate/v1" as const, ciMethod: "cohen1960" as const, codes,
    n: frozen.independent.n, seed: sample.seed, submittedAt: frozen.at, goldSource: sample.source,
    referenceSource: sample.source,
    codebookHash: book.hash, codebookVersion: book.version, promptVersion: prompt.version, promptVersionId: prompt.id,
    ...calibrationAttribution(prompt),
    threshold: prompt.threshold, coverage: codingCoverage(auto, nano.size), autoAccepted: auto, coded: nano.size,
    models: {
      nano: [...new Set(state.coding.flatMap(label => label.model ? [label.model] : []))],
      auditor: [...new Set([...auditor.values()].flatMap(label => label.model ? [label.model] : []))],
      teacher: state.report?.teacherModel,
    },
    preflight: state.report ? preflightSummary(state.report) : null,
    pairs: {
      "nano~gold_independent": frozen.independent,
      "nano~gold_adjudicated": scorePair("nano", "gold_adjudicated", nano, consensus, codes),
      "nano~auditor": scorePair("nano", "auditor", nano, auditor, codes),
      "auditor~gold_independent": scorePair("auditor", "gold_independent", auditor, gold, codes),
      "nano~gold_independent@auto": frozen.auto,
    },
  };
}

export type Certificate = NonNullable<ReturnType<typeof buildCertificate>>;

function display(state: ReliabilityContext) {
  const gold = goldLabels(state);
  const rows = sampleRows(state);
  const textByRow = new Map(rows.map(row => [row.id, row.text]));
  const certificate = buildCertificate(state);
  const queue = certificate ? disagreementQueue(labelMap(state.coding), gold, adjudications(state)) : [];
  const { resolved, revisionRate } = adjudicationSummary(queue);
  return {
    book: state.book, sample: state.sample && { source: state.sample.source, size: state.sample.rowIds.length },
    progress: gold.size, current: rows.find(row => !gold.has(row.id)),
    canSubmit: !state.sample?.frozen && canComplete(state, gold),
    certificate, auditRows: certificate ? rows : [],
    queue: queue.map(item => ({ ...item, text: textByRow.get(item.rowId) ?? "" })),
    groups: certificate ? disagreementGroups(queue, certificate.pairs["nano~gold_independent"].perCode)
      .map(group => ({ code: group.code, kappa: group.kappa, ids: group.items.map(item => item.rowId) })) : [],
    resolved, revisionRate,
    flags: clarificationFlags(queue),
  };
}

export type ReliabilityView = ReturnType<typeof display>;

function demoReferenceLabels(records: Record<string, string>[], members: readonly DatasetRow[], codes: readonly string[]) {
  if (records.length !== members.length) return null;
  const allowedIds = new Set(members.map(row => row.sourceId));
  const labels = new Map<string, { code: string; coder: "human" | typeof REVIEWED_AI_CODER }>();
  let source: "author" | "ai_reviewed" = "author";
  for (const { row_id, code, coder, round } of records) {
    const aiReviewed = isReviewedAiCoder(coder);
    if (!allowedIds.has(row_id) || labels.has(row_id) || !codes.includes(code) ||
        (coder !== "author" && !aiReviewed) || round !== "independent") return null;
    if (aiReviewed) source = "ai_reviewed";
    labels.set(row_id, { code, coder: aiReviewed ? REVIEWED_AI_CODER : "human" });
  }
  return { source, labels };
}

export function reliability({ store, clock, config, device, demo, csv, newSeed }: {
  store: ReliabilityStore; clock: ClockPort; config: ConfigPort; device?: Pick<DeviceModelPort, "state">; demo: DemoGoldSource; csv: CsvParserPort; newSeed(): number;
}) {
  function requireNano(kind?: "DEMO" | "REAL") {
    if (kind === "REAL" && device && device.state().kind !== "ready") {
      throw new ReliabilityError("Real-data gold labeling needs Nano. Set up Nano in the workspace header.");
    }
  }

  return {
    read: async (projectId: string) => display(await store.read(projectId)),
    subscribe: (projectId: string, update: (state: ReliabilityView) => void, onError: () => void) =>
      store.subscribe(projectId, state => update(display(state)), onError),
    async drawGoldSample(projectId: string) {
      const existing = await store.read(projectId);
      if (existing.sample) return;
      requireNano(existing.project?.kind);
      const demoRecords = existing.project?.kind === "DEMO"
        ? await demo.loadGold().then(file => file && csv.parse(file)).catch(() => null) : null;
      await store.write(projectId, async (state, writes) => {
        if (state.sample) return;
        if (!state.book || !state.project || !state.rows.length) throw new ReliabilityError("Save a codebook and import responses first.");
        const isDemo = state.project.kind === "DEMO";
        const seed = isDemo ? DEMO_SEED : newSeed();
        const minimum = isDemo ? DEMO_GOLD_MINIMUM : config.get().gold_min_n;
        const members = drawSample(state.rows, minimum, seed);
        const reference = isDemo && state.book.version === 1 && demoRecords?.ok
          ? demoReferenceLabels(demoRecords.value.records, members, codeIds(state.book.json)) : null;
        const sample: GoldSample = {
          projectId, seed, minimum, rowIds: members.map(row => row.id), codebookId: state.book.id,
          source: reference?.source ?? "researcher",
        };
        await writes.putSample(sample);
        if (!reference) return;
        const now = clock.now();
        const hash = state.book.hash;
        await writes.addLabels(members.map(row => {
          const { code, coder } = reference.labels.get(row.sourceId!)!;
          return makeGoldLabel(sample, row.id, code, hash, now, coder);
        }));
      });
    },
    recordGoldLabel(projectId: string, rowId: string, code: string) {
      return store.write(projectId, async (state, writes) => {
        const { sample, book } = state;
        requireNano(state.project?.kind);
        if (!sample || !book || sample.frozen || sample.source !== "researcher" || !sample.rowIds.includes(rowId)) {
          throw new ReliabilityError("This response cannot be labeled in the independent round.");
        }
        if (!codeIds(book.json).includes(code)) throw new ReliabilityError("Choose a code from the sample's codebook.");
        const prior = goldLabels(state).get(rowId);
        if (prior?.code === code) return;
        if (prior) throw new ReliabilityError("This response has already been labeled.");
        await writes.addLabels([makeGoldLabel(sample, rowId, code, book.hash, clock.now())]);
      });
    },
    completeIndependentRound(projectId: string) {
      return store.write(projectId, async (state, writes) => {
        if (state.sample?.frozen) return;
        requireNano(state.project?.kind);
        const gold = goldLabels(state);
        if (!state.sample || !state.book || !canComplete(state, gold)) {
          throw new ReliabilityError("Finish gold labeling and coding the sampled responses before submitting.");
        }
        await writes.putSample(freeze(state, state.sample, gold, clock.now()));
      });
    },
    resolveDisagreement(projectId: string, rowId: string, resolution: NonNullable<Label["resolution"]>, otherCode?: string) {
      return store.write(projectId, async (state, writes) => {
        const { sample, book } = state;
        if (!sample?.frozen || !book) throw new ReliabilityError("Submit the independent gold round first.");
        const disagreement = disagreementQueue(labelMap(state.coding), goldLabels(state), adjudications(state))
          .find(item => item.rowId === rowId);
        if (!disagreement) throw new ReliabilityError("This disagreement is unavailable.");
        const code = adjudicatedCode(resolution, disagreement, codeIds(book.json), otherCode);
        if (!code) throw new ReliabilityError("Choose a valid code.");
        if (disagreement.resolved?.code === code && disagreement.resolved.resolution === resolution) return;
        if (disagreement.resolved) throw new ReliabilityError("This disagreement has already been resolved.");
        requireNano(state.project?.kind);
        await writes.addLabels([{
          id: JSON.stringify([projectId, rowId, "gold_adjudicated"]), rowId, code, coder: "human", round: "adjudicated",
          codebookHash: book.hash, promptVersionId: sample.frozen.promptVersionId, createdAt: clock.now(),
          resolution, supersedes: disagreement.gold.id,
        }]);
      });
    },
    async exportGold(projectId: string) {
      const state = await store.read(projectId);
      const gold = goldLabels(state);
      if (state.project?.kind !== "DEMO" || !state.sample || gold.size !== state.sample.rowIds.length) return null;
      const members = sampleRows(state);
      if (members.length !== gold.size || members.some(row => !row.sourceId)) return null;
      const lines = members.map(row => {
        const id = row.sourceId!;
        const cell = csvCell(id);
        const label = gold.get(row.id)!;
        const coder = label.coder === REVIEWED_AI_CODER ? REVIEWED_AI_CODER : "author";
        return `${cell},${label.code},${coder},independent`;
      });
      return ["row_id,code,coder,round", ...lines, ""].join("\r\n");
    },
  };
}

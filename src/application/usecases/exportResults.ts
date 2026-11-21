import { REVIEWED_AI_CODER } from "../../domain/codebook/types";
import type { CompileReport, ExportedPreflight, ReportEnvironment } from "../../domain/compile/report";
import { csvCell } from "../../domain/dataset/csv";
import { summarizeLedger } from "../../domain/ledger/ledger";
import { fingerprintCloudText, matchesCloudText } from "../../domain/privacy/cloudText";
import type { FileSinkPort } from "../ports/browser";
import type { LedgerPort } from "../ports/ledger";
import type { ResultsSnapshot, ResultsStore } from "../ports/results";
import type { ClockPort } from "../ports/runtime";
import { adjudications, auditorLabels, buildCertificate, goldLabels, labelMap } from "./reliability";

export const RESPONSE_TEXT_WARNING = "This file will contain survey text.";
export const routingRule = "Longest confidence prefix (high, medium, low) with at least three held-out examples and the minimum accuracy at each level.";

export const resultFiles = ["labels.csv", "certificate.json", "codebook.json", "compile_report.json", "ledger.json"] as const;
type ResultFile = (typeof resultFiles)[number];

const columns = ["row_id", "ordinal", "in_gold_sample", "consented", "gold_independent", "gold_adjudicated",
  "nano", "nano_confidence", "nano_source", "nano_prompt_version", "auditor", "auditor_model",
  "nano_routing", "final_code", "final_source"];

export function resultJudgments(state: ResultsSnapshot) {
  const sample = new Set(state.sample?.rowIds);
  const consented = new Set(state.consentedIds);
  const nano = labelMap(state.coding);
  const reviews = labelMap(state.reviews.filter(review => nano.get(review.rowId)?.id === review.supersedes));
  return { sample, consented, nano, reviews, gold: goldLabels(state), resolutions: adjudications(state), auditor: auditorLabels(state) };
}

function labelsCsv(state: ResultsSnapshot, includeText: boolean) {
  const { sample, consented, nano, reviews, gold, resolutions, auditor } = resultJudgments(state);
  const lines = [...state.rows].sort((a, b) => a.ordinal - b.ordinal).map(row => {
    const guess = nano.get(row.id);
    const review = reviews.get(row.id);
    const audit = auditor.get(row.id);
    const reference = gold.get(row.id);
    const cells = [
      row.sourceId ?? row.ordinal, row.ordinal, sample.has(row.id), consented.has(row.id), reference?.code,
      resolutions.get(row.id)?.code ?? reference?.code, guess?.code, guess?.confidence,
      guess?.coder === "rule" ? "RULE" : guess?.inferenceSource, guess ? state.prompt?.version : undefined, audit?.code, audit?.model,
      review ? "reviewed" : guess?.routing, (review ?? guess)?.code, (review ?? guess)?.coder,
    ];
    return (includeText ? [...cells, row.text] : cells).map(csvCell).join(",");
  });
  return [[...columns, ...(includeText ? ["text"] : [])].join(","), ...lines, ""].join("\r\n");
}

function certificateJson(state: ResultsSnapshot, generatedAt: string, appVersion: string) {
  const cert = buildCertificate(state);
  if (!cert || !state.sample) return null;
  const pairs = Object.fromEntries(Object.entries(cert.pairs).filter(([, pair]) => pair.n > 0).map(([key, pair]) => [
    key, {
      ...pair,
      perCode: Object.fromEntries(Object.entries(pair.perCode).map(([code, { n, posA, posB, kappa, flag }]) =>
        [code, { n, posA, posB, kappa, flag }])),
      ...(key.endsWith("@auto") && { filters: { nano_routing: "auto" } }),
    },
  ]));
  const { levels } = cert.threshold;
  const { preflight } = cert;
  return {
    schema: cert.schema, codes: cert.codes, ciMethod: cert.ciMethod, pairs,
    referenceSource: cert.referenceSource === "ai_reviewed" ? "ai_reviewed" : "author",
    referenceCoder: cert.referenceSource === "ai_reviewed" ? REVIEWED_AI_CODER : "author",
    goldSample: {
      n: state.sample.rowIds.length, seed: state.sample.seed,
      sizeRule: `min(N, max(${state.sample.minimum ?? "configured minimum"}, ceil(0.15 × N)))`,
    },
    codebook: { hash: cert.codebookHash, version: cert.codebookVersion },
    promptVersion: cert.promptVersion,
    threshold: { levels, rule: routingRule },
    coverage: { autoAccepted: cert.autoAccepted, coded: cert.coded, share: cert.coverage },
    preflight: preflight && {
      flaggedOnTrain: preflight.flaggedOnTrain, rewritten: preflight.rewritten,
      flaggedAtBaseline: preflight.flaggedAtBaseline, fixedFromBaseline: preflight.fixedFromBaseline,
      flaggedInSelectedVersion: preflight.flaggedInSelectedVersion,
      accepted: preflight.attempts.some(attempt => attempt.accepted), watchlist: preflight.validationWatchlist,
    },
    calibrationSource: cert.calibrationSource,
    ...(cert.calibrationSource === "recorded" && { recordingLabel: cert.recordingLabel }),
    generatedAt, appVersion,
  };
}

function preflightForExport(report: CompileReport, state: ResultsSnapshot, environment: ReportEnvironment): ExportedPreflight {
  const fields = report.iterations.flatMap(({ prompt, ignoredChanges }) => {
    const { codes, rules, changeNotes } = prompt.spec;
    return [prompt.systemPrompt, changeNotes, ...rules, ...ignoredChanges,
      ...codes.flatMap(code => [code.definition, ...code.includeCues, ...code.excludeCues])];
  });
  const texts = state.rows.map(row => row.text);
  const portablePrompt = state.project?.kind === "DEMO" &&
    !matchesCloudText(fields, [fingerprintCloudText(texts)]) &&
    !texts.some(text => text && fields.some(field => field.includes(JSON.stringify(text).slice(1, -1)) && text.length >= 24));
  const iterations = report.iterations.map(({ prompt, ignoredChanges, ...iteration }) => ({
    ...iteration,
    ignoredChanges: portablePrompt ? ignoredChanges : [],
    prompt: portablePrompt ? prompt : {
      id: prompt.id, version: prompt.version, parentId: prompt.parentId, author: prompt.author,
      teacherModel: prompt.teacherModel, systemTokensEst: prompt.systemTokensEst, systemPrompt: "", trimmed: [],
      spec: {
        changeNotes: "", rules: [], fewShotIds: [],
        codes: prompt.spec.codes.map(({ id }) => ({ id, definition: "", includeCues: [], excludeCues: [] })),
      },
    },
  }));
  return { ...report, iterations, portablePrompt, environment };
}

export function exportResults({ store, ledger, sink, clock, appVersion, environment }: {
  store: ResultsStore;
  ledger: Pick<LedgerPort, "list">;
  sink: FileSinkPort;
  clock: ClockPort;
  appVersion: string;
  environment(): Omit<ReportEnvironment, "recordedAt">;
}) {
  const read = (projectId: string) => store.readResults(projectId);
  return {
    async read(projectId: string) {
      const state = await read(projectId);
      return {
        enabled: {
          "labels.csv": !!state.project, "certificate.json": !!state.sample?.frozen && !!state.prompt && !!state.book,
          "codebook.json": !!state.activeBook, "compile_report.json": !!(state.latestReport ?? state.prompt?.recordedReport),
          "ledger.json": !!state.project,
        } satisfies Record<ResultFile, boolean>,
        responseTextWarning: state.project?.kind === "REAL" ? RESPONSE_TEXT_WARNING : null,
      };
    },
    async download(projectId: string, file: ResultFile, options: { includeText?: boolean } = {}) {
      const state = await read(projectId);
      if (!state.project) throw new Error("Project unavailable.");
      const generatedAt = new Date(clock.now()).toISOString();
      const slug = state.project.name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "project";
      const filename = `${slug}_${generatedAt.slice(0, 10).replaceAll("-", "")}_${file}`;
      if (file === "labels.csv") {
        sink.download(filename, labelsCsv(state, options.includeText === true), "text/csv;charset=utf-8");
        return;
      }

      let value: unknown;
      switch (file) {
        case "certificate.json":
          value = certificateJson(state, generatedAt, appVersion);
          break;
        case "codebook.json":
          value = state.activeBook?.json;
          break;
        case "compile_report.json": {
          const recording = state.prompt?.recordedReport;
          if (state.latestReport) value = preflightForExport(state.latestReport, state, { recordedAt: generatedAt, ...environment() });
          else if (recording) value = preflightForExport(recording, state, recording.environment);
          break;
        }
        case "ledger.json": {
          const entries = (await ledger.list()).filter(entry => entry.projectId === projectId);
          value = { summary: summarizeLedger(entries), entries };
          break;
        }
      }
      if (value == null) throw new Error("This result is unavailable.");
      sink.download(filename, JSON.stringify(value, null, 2) + "\n", "application/json");
    },
  };
}

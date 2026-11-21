import { codeIds } from "../../domain/codebook/types";
import { calibrationAttribution } from "../../domain/compile/report";
import { preflightSummary } from "../../domain/reliability/certificate";
import { adjudicationSummary, disagreementQueue } from "../../domain/reliability/gold";
import { canonicalizeMethodsOutput, formatMethods, methodsLedger, methodsTemplate, numbersPreserved, type MethodsAggregates } from "../../domain/reliability/methods";
import { diffWords } from "../../domain/reliability/wordDiff";
import type { AggregateText } from "../../domain/privacy/brands";
import type { ConfigPort } from "../ports/config";
import { CloudAccessRequiredError, type CloudAccess } from "../ports/cloudAccess";
import type { LedgerPort } from "../ports/ledger";
import type { ResultsStore } from "../ports/results";
import type { MethodsStyle, MethodsWriter } from "../ports/writer";
import { resultJudgments } from "./exportResults";
import { buildCertificate } from "./reliability";

const changed = "The draft changed protected content; no draft is shown.";

interface MethodsDraftResult {
  template: ReturnType<typeof methodsTemplate>;
  draft?: { text: string; source: "on_device" | "in_cloud"; changes: ReturnType<typeof diffWords> };
  warning?: string;
}

export function generateMethods({ store, ledger, config, cloudAccess, writer, appVersion, chromeMajor }: {
  store: ResultsStore;
  ledger: Pick<LedgerPort, "list">;
  config: ConfigPort;
  cloudAccess: CloudAccess;
  writer: MethodsWriter;
  appVersion: string;
  chromeMajor?: () => number | undefined;
}) {
  async function read(projectId: string) {
    const [state, entries] = await Promise.all([store.readResults(projectId), ledger.list()]);
    const { project, book, sample, prompt, latestReport } = state;
    if (!project || !book || !state.rows.length) return null;
    const report = state.report ?? (!prompt && latestReport?.codebookId === book.id ? latestReport : undefined);
    const judgments = resultJudgments(state);
    const { nano, reviews, gold, resolutions } = judgments;
    const entriesForProject = entries.filter(entry => entry.projectId === projectId);
    const { audit, ...usage } = methodsLedger(entriesForProject);
    const certificate = buildCertificate({ ...state, report: undefined });
    const independent = certificate?.pairs["nano~gold_independent"];
    const selected = report?.iterations.find(iteration => iteration.prompt.version === report.selectedVersion);
    const summary = report && preflightSummary(report, false);
    const recorded = prompt?.calibrationSource === "recorded";
    const disagreements = certificate ? disagreementQueue(nano, gold, resolutions) : [];
    const suggestions = [...nano.values()];
    const observedCloudLabels = suggestions.filter(item => item.inferenceSource === "in_cloud").length;
    const methods: MethodsAggregates = {
      ...usage, hasUnloggedCloudLabels: observedCloudLabels > usage.inCloud,
      appVersion, chromeMajor: chromeMajor?.(), demo: project.kind === "DEMO",
      bookHash: book.hash, bookVersion: book.version, language: book.json.language, codes: codeIds(book.json).length,
      rows: state.rows.length, nano: suggestions.filter(item => item.coder === "nano").length,
      rule: suggestions.filter(item => item.coder === "rule").length,
      auto: suggestions.filter(item => item.routing === "auto" && !reviews.has(item.rowId)).length,
      routed: suggestions.filter(item => item.routing !== "auto" || reviews.has(item.rowId)).length,
      reviewed: reviews.size,
      models: [...new Set(suggestions.flatMap(item => item.inferenceSource === "on_device" ? ["Gemini Nano"] : item.model ? [item.model] : []))],
      calibration: certificate ?? (prompt && calibrationAttribution(prompt)),
      ...(recorded
        ? { recordedTeacherModel: (prompt.recordedReport ?? report)?.teacherModel }
        : { teacherConfiguration: report?.teacherConfiguration }),
      ...(report && selected && summary && { preflight: {
        train: report.iterations[0].train.n, val: selected.val.n, selectedAccuracy: selected.val.accuracy,
        flaggedAtBaseline: summary.flaggedAtBaseline, fixedFromBaseline: summary.fixedFromBaseline,
        flaggedInSelectedVersion: summary.flaggedInSelectedVersion, accepted: summary.attempts.some(item => item.accepted),
        attempted: summary.attempts.length > 0,
        rewriteIssue: report.budgetOverage !== undefined ? "budget" : report.stopReason === "CLOUD_ERROR" ? "unavailable" : undefined,
        levels: prompt?.threshold.levels ?? report.threshold.levels,
        pooledAccuracy: prompt ? prompt.threshold.pooledAcc : report.threshold.pooledAcc, source: report.deviceSource,
        minimumAccuracy: report.routeMinimumAccuracy,
      } }),
      ...(independent && sample && { gold: {
        ...independent.overall, n: independent.n, seed: sample.seed, source: sample.source === "ai_reviewed" ? "ai_reviewed" : "author",
        perCode: Object.fromEntries(Object.entries(independent.perCode).map(([code, { kappa, flag }]) => [code, { kappa, flag }])),
      } }),
      autoKappa: certificate?.pairs["nano~gold_independent@auto"].overall.kappa,
      adjudication: adjudicationSummary(disagreements),
      ...(audit && { audit: {
        ...audit, nanoKappa: certificate?.pairs["nano~auditor"].overall.kappa,
        goldKappa: certificate?.pairs["auditor~gold_independent"].overall.kappa,
      } }),
    };

    return methodsTemplate(methods);
  }

  return {
    enabled: () => config.get().feature_writer_enabled,
    read,
    async polish(projectId: string, style: MethodsStyle, signal?: AbortSignal): Promise<MethodsDraftResult> {
      await config.init();
      const template = await read(projectId);
      if (!template) throw new Error("Methods are unavailable.");
      if (!cloudAccess.hasCloudAccess()) throw new CloudAccessRequiredError();
      const settings = config.get();
      if (!settings.feature_writer_enabled) return { template };
      const checkedText = (raw: string) => {
        const text = canonicalizeMethodsOutput(raw);
        return numbersPreserved(template.descriptive, text, template.protectedTerms) ? text : null;
      };
      const request = { projectId, template: template.descriptive as AggregateText, style, settings, signal,
        preserves: (raw: string) => checkedText(raw) !== null,
        // Re-read the live switch at the SDK boundary: it may turn off while the request waits.
        featureEnabled: () => config.get().feature_writer_enabled };
      let result = await writer.polish(request);
      let text = result.valid ? checkedText(result.text) : null;
      if (text === null) {
        if (!cloudAccess.hasCloudAccess()) throw new CloudAccessRequiredError();
        const retrySettings = config.get();
        if (!retrySettings.feature_writer_enabled) return { template };
        result = await writer.polish({ ...request, settings: retrySettings, retry: true });
        text = result.valid ? checkedText(result.text) : null;
        if (text === null) return { template, warning: changed };
      }
      if (!result.source) return { template, warning: "The inference source was unavailable. No draft is shown." };
      return { template, draft: {
        text: formatMethods(text, template.lockedDisclosures),
        source: result.source,
        changes: diffWords(template.descriptive, text),
      } };
    },
  };
}

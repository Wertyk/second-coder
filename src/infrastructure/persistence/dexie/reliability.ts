import type { ResultsSnapshot, ResultsStore } from "../../../application/ports/results";
import { liveQuery } from "dexie";
import type { CodingLabel } from "../../../application/ports/codingRun";
import type { ReliabilityContext, ReliabilityStore } from "../../../application/ports/reliability";
import { isReviewedAiCoder, REVIEWED_AI_CODER, type Label } from "../../../domain/codebook/types";
import { isIndependentReference } from "../../../domain/reliability/gold";
import type { LocalDatabase } from "./db";

export function dexieReliability(db: LocalDatabase): ReliabilityStore & ResultsStore {
  const tables = [db.projects, db.rows, db.codebooks, db.goldSamples, db.runs, db.labels, db.promptVersions, db.compileReports];

  async function readState(projectId: string, allRows = false): Promise<ReliabilityContext> {
    const [project, sample] = await Promise.all([
      db.projects.get(projectId), db.goldSamples.get(projectId),
    ]);
    const rows = sample && !allRows
      ? (await db.rows.bulkGet(sample.rowIds)).flatMap(row => row ? [row] : [])
      : await db.rows.where("projectId").equals(projectId).sortBy("ordinal");
    const bookId = sample?.codebookId ?? project?.activeCodebookId;
    const book = bookId ? await db.codebooks.get(bookId) : undefined;
    const activePrompt = project?.activePromptVersionId;
    let promptId = sample?.frozen?.promptVersionId;
    if (!promptId && (sample || allRows)) {
      const runs = await db.runs.where("projectId").equals(projectId).sortBy("updatedAt");
      const candidates = [...new Set([activePrompt, ...runs.reverse().map(run => run.promptVersionId)])];
      const prompts = await db.promptVersions.bulkGet(candidates.filter((id): id is string => typeof id === "string"));
      promptId = prompts.find(candidate => candidate?.codebookId === bookId)?.id;
    }
    const prompt = promptId ? await db.promptVersions.get(promptId) : undefined;
    const labelRows = allRows ? rows.map(row => row.id) : sample?.rowIds ?? [];
    const [suggestions, labels, report] = await Promise.all([
      promptId ? db.labels.where("promptVersionId").equals(promptId)
        .filter(label => label.round !== "review" && (label.coder === "nano" || label.coder === "rule")).toArray() : [],
      labelRows.length ? db.labels.where("rowId").anyOf(labelRows)
        .filter(label => label.coder === "auditor" || isIndependentReference(label) ||
          (label.coder === "human" && label.round === "adjudicated")).toArray() : [],
      promptId ? db.compileReports.where("projectId").equals(projectId)
        .filter(item => item.iterations.some(step => step.prompt.id === promptId && step.prompt.version === item.selectedVersion)).first() : undefined,
    ]);
    const stored: Label[] = suggestions;
    const coding = stored.filter((label): label is CodingLabel => "routing" in label);
    const normalizedLabels = labels.map<Label>(label =>
      isReviewedAiCoder(label.coder) ? { ...label, coder: REVIEWED_AI_CODER } : label);
    return { project, rows, sample, book, prompt, coding, labels: normalizedLabels, report: report ?? prompt?.recordedReport };
  }

  const read = (projectId: string) => db.transaction("r", tables, () => readState(projectId));

  return {
    read,
    readResults(projectId): Promise<ResultsSnapshot> {
      return db.transaction("r", [...tables, db.consents], async () => {
        const state = await readState(projectId, true);
        const project = state.project;
        const [activeBook, reports, reviews, consents] = await Promise.all([
          project?.activeCodebookId ? db.codebooks.get(project.activeCodebookId) : undefined,
          db.compileReports.where("projectId").equals(projectId).sortBy("createdAt"),
          state.prompt ? db.labels.where("promptVersionId").equals(state.prompt.id)
            .filter(label => label.coder === "human" && label.round === "review").toArray() : [],
          db.consents.where("projectId").equals(projectId).toArray(),
        ]);
        return { ...state, activeBook, latestReport: reports.at(-1), reviews, consentedIds: consents.flatMap(record => record.rowIds) };
      });
    },
    subscribe(projectId, update, onError) {
      const subscription = liveQuery(() => read(projectId)).subscribe({ next: update, error: onError });
      return () => subscription.unsubscribe();
    },
    write(projectId, execute) {
      return db.transaction("rw", tables, async () => execute(await readState(projectId), {
        async putSample(sample) { await db.goldSamples.put(sample); },
        async addLabels(labels) { await db.labels.bulkAdd(labels); },
      }));
    },
    async saveConsent(record) { await db.consents.add(record); },
  };
}

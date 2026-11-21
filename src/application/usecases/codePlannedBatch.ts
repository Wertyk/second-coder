import { INVALID_CODE, OTHER } from "../../domain/codebook/types";
import { plannedText, splitBatch, type CodingBatch } from "../../domain/coding/plan";
import type { DemoText, SensitiveText } from "../../domain/privacy/brands";
import type { CodingItem, CodingOutput } from "../ports/coding";
import { CodingCapacityError, type CodingRunModels, type InvalidReason } from "../ports/codingRun";
import type { DatasetRow, Project } from "../ports/repositories";

type Prediction = Pick<CodingOutput, "rowId" | "code"> & Partial<Omit<CodingOutput, "rowId" | "code">> & {
  invalidReason?: InvalidReason;
};

async function classify<T extends string>(
  rows: CodingItem<T>[],
  attempt: (items: CodingItem<T>[], retry: boolean) => ReturnType<CodingRunModels["real"]>,
  signal: AbortSignal,
): Promise<Prediction[]> {
  async function code(items: CodingItem<T>[]): Promise<Prediction[]> {
    let result: Awaited<ReturnType<typeof attempt>>;
    try {
      signal.throwIfAborted();
      result = await attempt(items, false);
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof CodingCapacityError)) throw error;
      const halves = splitBatch(items);
      return halves
        ? [...await code(halves[0]), ...await code(halves[1])]
        : [{ rowId: items[0].rowId, code: INVALID_CODE, source: error.source, invalidReason: error.reason }];
    }

    const predictions = new Map(result.predictions.map(prediction => [prediction.rowId, prediction]));
    const completed: Prediction[] = [];
    for (const item of items) {
      const guess = predictions.get(item.rowId);
      if (guess && guess.code !== INVALID_CODE && !result.unresolved.has(item.rowId) && (items.length > 1 || result.validOutput)) {
        completed.push(guess);
        continue;
      }
      signal.throwIfAborted();
      try {
        const retry = await attempt([item], true);
        const candidate = retry.predictions.find(prediction => prediction.rowId === item.rowId);
        completed.push(retry.validOutput && candidate && candidate.code !== INVALID_CODE && !retry.unresolved.has(item.rowId)
          ? candidate
          : { rowId: item.rowId, code: INVALID_CODE, source: candidate?.source ?? guess?.source,
            model: candidate?.model ?? guess?.model, invalidReason: "invalid-output" });
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof CodingCapacityError)) throw error;
        completed.push({ rowId: item.rowId, code: INVALID_CODE, source: error.source ?? guess?.source,
          model: guess?.model, invalidReason: error.reason });
      }
    }
    return completed;
  }
  return code(rows);
}

export async function codePlannedBatch(
  batch: CodingBatch,
  rows: ReadonlyMap<string, DatasetRow>,
  kind: Project["kind"],
  real: (items: CodingItem<SensitiveText>[], retry: boolean) => ReturnType<CodingRunModels["real"]>,
  demo: (items: CodingItem<DemoText>[], retry: boolean) => ReturnType<CodingRunModels["demo"]>,
  signal: AbortSignal,
): Promise<Prediction[]> {
  if (batch.kind === "rule") return batch.rows.map(({ id: rowId }) => ({ rowId, code: OTHER, source: "rule" }));
  const realRows: CodingItem<SensitiveText>[] = [];
  const demoRows: CodingItem<DemoText>[] = [];
  for (const [idx, planned] of batch.rows.entries()) {
    const row = rows.get(planned.id);
    if (!row) throw new Error("A planned response is missing.");
    if (kind === "REAL" && !row.synthetic) {
      realRows.push({ idx, rowId: row.id, text: plannedText(row.text, planned) });
    } else if (kind === "DEMO" && row.synthetic) {
      demoRows.push({ idx, rowId: row.id, text: plannedText(row.text, planned) });
    } else {
      throw new Error("A response has the wrong privacy class for this project.");
    }
  }
  return kind === "REAL" ? classify(realRows, real, signal) : classify(demoRows, demo, signal);
}

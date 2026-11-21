import type { Codebook, SyntheticExample, SyntheticSplit } from "../../domain/codebook/types";
import { parseSyntheticId } from "../../domain/compile/identifiers";
import { stressSpecGrid, type GenerationSpec } from "../../domain/compile/specGrid";
import { labelSyntheticAnswer, mergeSyntheticItems, specsToRepair, summarizeSyntheticSplit } from "../../domain/compile/synthetic";
import { buildT1Prompt } from "../../domain/compile/teacherPrompts";
import { markCodebook } from "../../domain/privacy/brands";
import type { SyntheticCache, TeacherCallControl, TeacherPort } from "../ports/preflight";
import type { preflightSteps } from "./preflightSteps";

export async function loadStressSet(
  cache: SyntheticCache, teacher: TeacherPort, projectId: string, book: Codebook,
  runId: string, perClass: number, control: TeacherCallControl, onRows: (done: number, total: number) => void,
  runStep: ReturnType<typeof preflightSteps>, resumeGeneration: boolean,
) {
  const generatorVersion = `stress-v1-${Math.max(6, perClass)}`;
  const grid = stressSpecGrid(book, perClass, Number.parseInt(book.hash.slice(0, 8), 16));
  onRows(0, grid.length);
  const cached = await cache.get(projectId, book.hash, generatorVersion);
  // A resumed generation keeps its original inputs if another project populated the cache while it waited.
  if (cached && (!resumeGeneration || cached.id === runId)) {
    onRows(cached.train.length + cached.val.length, grid.length);
    if (cached.projectId === projectId) return cached;
    const reused = { ...cached, id: runId, projectId };
    control.signal?.throwIfAborted();
    await cache.save(reused);
    return reused;
  }

  async function request(split: SyntheticSplit, specs: GenerationSpec[], repair: boolean) {
    // Use request-local IDs for both splits. The held-out IDs are assigned only here.
    const aliases = specs.map((spec, i) => ({ ...spec, id: parseSyntheticId(`s${String(i + 1).padStart(3, "0")}`) }));
    const { systemInstruction, userPrompt } = buildT1Prompt(book, aliases, true);
    const key = repair ? `${split}/repair` : split;
    const response = await runStep("generation", key, async () => {
      await control.beforeAttempt?.();
      return teacher.generate({
        systemInstruction: markCodebook(systemInstruction), userPrompt: markCodebook(userPrompt),
        specIds: aliases.map(spec => spec.id), repair,
      }, control);
    }, "generate");
    const accepted = new Map(response.items.map(({ specId, text }) => [specId, text]));
    const items = aliases.flatMap(({ id }, i) => {
      const text = accepted.get(id);
      return text === undefined ? [] : [labelSyntheticAnswer(specs[i], book.hash, text)];
    });
    return { model: response.model, items, provenance: response.provenance ?? { models: [response.model] } };
  }

  async function generate(split: SyntheticSplit, train: SyntheticExample[] = []) {
    const specs = grid.filter(spec => spec.split === split);
    const first = await request(split, specs, false);
    const eligible = (rows: SyntheticExample[]) => rows.filter(row => row.text.length > 0 && row.text.length <= 1200);
    let items = mergeSyntheticItems(specs, [], eligible(first.items), train);
    onRows(train.length + items.filter(item => !item.excluded).length, grid.length);
    const missing = specsToRepair(specs, items);
    const requests = [first.provenance];
    let model = first.model;
    if (missing.length) {
      const repair = await request(split, missing, true);
      items = mergeSyntheticItems(specs, items, eligible(repair.items), train);
      model = repair.model;
      requests.push(repair.provenance);
    }
    if (!summarizeSyntheticSplit(specs, items).usable) {
      throw new Error(`The teacher returned too few usable ${split === "train" ? "training" : "validation"} answers. Run pre-flight again to regenerate the stress sets.`);
    }
    const kept = items.filter(item => !item.excluded);
    onRows(train.length + kept.length, grid.length);
    return { kept, model, requests };
  }

  const train = await generate("train");
  const val = await generate("val", train.kept);
  control.signal?.throwIfAborted();
  const set = {
    id: runId, projectId, codebookHash: book.hash, generatorVersion,
    train: train.kept, val: val.kept, teacherModels: { train: train.model, val: val.model },
    teacherRequests: [...train.requests, ...val.requests],
  };
  await cache.save(set);
  return set;
}

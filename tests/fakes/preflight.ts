import { allowCloud } from "./ai";
import { defaults } from "../../src/application/config/defaults";
import type { ConnectivityPort } from "../../src/application/ports/browser";
import type { CoderPort, CodingOutput } from "../../src/application/ports/coding";
import type { GenerationRequest, PreflightProgress, PreflightStores, RewriteRequest, TeacherPort } from "../../src/application/ports/preflight";
import { makeVersion } from "../../src/application/usecases/editCodebook";
import { compileCodebook } from "../../src/application/usecases/compileCodebook";
import type { CompiledSpec } from "../../src/domain/codebook/types";
import type { CompileResult, StressSet } from "../../src/domain/compile/report";
import { markSynthetic, type SyntheticText } from "../../src/domain/privacy/brands";
import { parseSyntheticId } from "../../src/domain/compile/identifiers";
import { stressSpecGrid, type GenerationSpec } from "../../src/domain/compile/specGrid";
import { book } from "./fixtures";
import { fakeData } from "./local";

type Evaluation = "baseline" | "improved" | "worse" | "perfect" | "val-only-weak";

export function fakePreflightStores(): PreflightStores {
  const sets: StressSet[] = [];
  const results: Pick<CompileResult, "report" | "selected">[] = [];
  const active = new Map<string, Pick<CompileResult, "report" | "selected">>();
  return {
    synthetic: {
      get: async (projectId, hash, version) => sets.find(set => set.projectId === projectId && set.codebookHash === hash && set.generatorVersion === version),
      async save(set) { sets.push(set); },
    },
    reports: {
      latest: async projectId => results.findLast(result => result.report.projectId === projectId)?.report ?? null,
      async save(result, activate) {
        results.push(result);
        if (activate) active.set(result.report.projectId, result);
      },
    },
    versions: {
      active: async projectId => active.get(projectId)?.selected ?? null,
      async activate(projectId, reportId) {
        const result = results.find(item => item.report.id === reportId && item.report.projectId === projectId);
        if (!result) throw new Error("Unknown report.");
        active.set(projectId, result);
      },
    },
  };
}

export async function preflightFixture(
  quality: Evaluation[],
  options: {
    onDevice?: boolean; leak?: boolean; stores?: PreflightStores;
    data?: Pick<ReturnType<typeof fakeData>, "projects" | "codebooks" | "hash">;
    connectivity?: ConnectivityPort;
  } = {},
) {
  const data = options.data ?? fakeData();
  const hash = await data.hash.sha256(book);
  if (!await data.projects.get("project")) {
    await data.projects.add({ id: "project", name: "Example project", kind: "REAL", activeCodebookId: null });
    await data.codebooks.append(makeVersion("project", book, 1, hash));
  }
  const fakeStore = options.stores ?? fakePreflightStores();
  const validationTexts: string[] = [];
  const trainingTexts: string[] = [];
  const generated: GenerationRequest[] = [];
  const rewrites: RewriteRequest[] = [];
  const byText = new Map<string, { code: string; position: number }>();
  const grid = stressSpecGrid(book, defaults.synth_per_class_per_split, Number.parseInt(hash.slice(0, 8), 16));
  const byId = new Map((["train", "val"] as const).flatMap(split =>
    grid.filter(spec => spec.split === split).map((spec, position) => [spec.id, { code: spec.code, position }] as const)));
  const progress: PreflightProgress[] = [];
  const source = options.onDevice ? "on_device" : "in_cloud";
  const teacher: TeacherPort = {
    async generate(request, control) {
      generated.push(request);
      const call = generated.length;
      control?.onAttempt?.(defaults.teacher_model);
      const inside = request.userPrompt.split("SPECS (JSONL):\n")[1];
      const specs = inside.split("\n").map(line => JSON.parse(line) as GenerationSpec);
      const items = specs.map((spec, i) => {
        const tag = call === 1 ? "Train" : "Val-only";
        const words = Array.from({ length: spec.words[0] }, (_, word) => `${tag}-${call}-${i}-${word}`);
        const text = call === 2 && i === 0 && options.leak ? trainingTexts[0] : words.join(" ");
        if (!(call === 2 && i === 0 && options.leak)) byText.set(text, { code: spec.code, position: i });
        (call === 1 ? trainingTexts : validationTexts).push(text);
        return { specId: parseSyntheticId(spec.id), text: markSynthetic(text) };
      });
      return { items, model: defaults.teacher_model };
    },
    async rewrite(request, control) {
      rewrites.push(request);
      control?.onAttempt?.(defaults.teacher_model);
      const current = request.userPrompt.split("CURRENT SPEC: ")[1].split("\n")[0];
      const spec: CompiledSpec = JSON.parse(current);
      spec.codes[0].definition = `Rewritten definition ${rewrites.length}`;
      spec.codes[2].definition = "Non-weak edit that must be ignored";
      return { spec, model: defaults.teacher_model };
    },
  };
  const coder: CoderPort<SyntheticText> = {
    async code(prompt, items, control) {
      const version = Number(prompt.id.split("-v").at(-1));
      const evaluation = quality[version] ?? "perfect";
      const train = items[0]?.rowId.startsWith("t");
      const output = items.map<CodingOutput>(({ rowId, text }) => {
        const { code, position: i } = (byText.get(text) ?? byId.get(rowId)!);
        const wrong = (evaluation === "val-only-weak" && !train && i < 2) || (evaluation === "baseline"
          ? i < 3 || (train ? i >= 6 && i < 8 : i >= 12 && i < 17)
          : evaluation === "improved" ? i >= 6 && i < 10 : evaluation === "worse");
        return {
          rowId, code: wrong ? "DD" : code, confidence: wrong ? "medium" as const : "high" as const, source, latencyMs: 1,
        };
      });
      control?.onCall?.({ source, model: "fixture-coder", items: items.length, finishedRows: items.length, latencyMs: 1 });
      return output;
    },
  };
  let online = true;
  let time = 1;
  const listeners = new Set<() => void>();
  const compile = compileCodebook({
    ...fakeStore, cloudAccess: allowCloud, codebooks: data.codebooks, ids: { next: () => `run-${time++}` },
    clock: { now: () => time++ }, config: { get: () => defaults, init: async () => ({ source: "default", warnings: [] }) },
    teacher, localCoder: coder, demoCoder: coder, device: { state: () => options.onDevice ? { kind: "ready", warm: true } : { kind: "unsupported" } },
    connectivity: options.connectivity ?? { isOnline: () => online, subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); } },
  });
  const start = (options?: { activate?: boolean }) => compile.start("project", { ...options, onProgress: event => progress.push(event) });
  return {
    compile, start, run: () => start().result, stores: fakeStore, teacher, coder, progress,
    generated, rewrites, validationTexts, trainingTexts,
    setOnline(value: boolean) { online = value; for (const listener of listeners) listener(); },
  };
}

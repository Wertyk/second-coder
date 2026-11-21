import { preflightProjectLock } from "../ports/projectDeletion";
import { validateCodebook } from "../../domain/codebook/editor";
import { codeIds, parseCodeId, type CompiledPrompt, type SyntheticExample } from "../../domain/codebook/types";
import { parseFewShotId } from "../../domain/compile/identifiers";
import { routingThreshold, validationWatchlist } from "../../domain/compile/metrics";
import { fitPrompt, PromptBudgetError } from "../../domain/compile/prompting/rewrite";
import { baselineSpec } from "../../domain/compile/prompting/system";
import { summarizeTeacherRequests, type CompileReport, type PromptVersion, type TeacherRequestProvenance } from "../../domain/compile/report";
import { selectBest, shouldStop } from "../../domain/compile/selection";
import { buildTargetedErrorSummary, mergeTargetedRewrite } from "../../domain/compile/targetedRewrite";
import { buildTargetedT2Prompt, codebookForTeacher } from "../../domain/compile/teacherPrompts";
import { markCodebook, markSynthetic, type SyntheticText } from "../../domain/privacy/brands";
import type { BrowserLockPort, ConnectivityPort } from "../ports/browser";
import type { CoderPort } from "../ports/coding";
import { CloudAccessRequiredError, type CloudAccess } from "../ports/cloudAccess";
import { teacherModelChain, type ConfigPort } from "../ports/config";
import type { DeviceModelPort } from "../ports/deviceModel";
import { CloudChainExhaustedError, QuotaRetryAfterError } from "../ports/inferenceErrors";
import { TeacherRequestError, type PreflightProgress, type PreflightStores, type RewriteRequest,
  type SavedPreflight, type TeacherCallControl, type TeacherPort } from "../ports/preflight";
import type { CodebookRepository } from "../ports/repositories";
import type { ClockPort, IdPort } from "../ports/runtime";
import { evaluatePreflight } from "./evaluatePreflight";
import { preflightControl } from "./preflightControl";
import { preflightSteps } from "./preflightSteps";
import { loadStressSet } from "./preflightStress";

interface Dependencies extends PreflightStores {
  codebooks: Pick<CodebookRepository, "head">;
  teacher: TeacherPort;
  localCoder: CoderPort<SyntheticText>;
  demoCoder: CoderPort<SyntheticText>;
  device: Pick<DeviceModelPort, "state">;
  config: ConfigPort;
  cloudAccess: CloudAccess;
  clock: ClockPort;
  ids: IdPort;
  connectivity: ConnectivityPort;
  lock?: BrowserLockPort;
}

interface RunOptions {
  activate?: boolean;
  onProgress?: (progress: PreflightProgress) => void;
}

class ValidationBlindnessError extends Error {}

function assertValidationBlind(request: RewriteRequest, val: readonly SyntheticExample[]) {
  const payload = [request.userPrompt, request.systemInstruction, JSON.stringify(request.fewShots)].join("\n");
  const tokens = new Set(payload.match(/[\w-]+/g));
  const normalize = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
  const normalized = normalize(payload);
  if (val.some(({ id, text }) => tokens.has(id) || normalized.includes(normalize(text)) ||
      normalized.includes(normalize(JSON.stringify(text).slice(1, -1))))) {
    throw new ValidationBlindnessError("The rewrite request contains held-out validation data.");
  }
}

export function compileCodebook(deps: Dependencies) {
  const running = new Set<string>();
  async function withProjectLock<T>(projectId: string, action: () => Promise<T>) {
    if (running.has(projectId)) throw new Error("Pre-flight is already running for this project.");
    running.add(projectId);
    try {
      if (!deps.lock) return await action();
      const result = await deps.lock.tryRun(preflightProjectLock(projectId), action);
      if (!result.acquired) throw new Error("Pre-flight is already running for this project.");
      return result.value;
    } finally {
      running.delete(projectId);
    }
  }

  return {
    teacherFallbackUntil() {
      const until = deps.teacher.circuit?.openUntil() ?? 0;
      return until > deps.clock.now() ? until : 0;
    },
    subscribeTeacherCircuit: (listener: () => void) => deps.teacher.circuit?.subscribe(listener) ?? (() => {}),
    latest: (projectId: string) => deps.reports.latest(projectId),
    active: (projectId: string) => deps.versions.active(projectId),
    activate: (projectId: string, reportId: string) => deps.versions.activate(projectId, reportId),
    async pending(projectId: string) {
      const saved = await deps.checkpoints?.load(projectId);
      if (saved) return { id: saved.id, codebookId: saved.codebookId, stage: saved.waiting?.stage };
    },
    discardSaved(projectId: string) {
      return withProjectLock(projectId, async () => {
        const saved = await deps.checkpoints?.load(projectId);
        if (saved) await deps.checkpoints?.discard(saved.id);
      });
    },
    start: (projectId: string, options: RunOptions = {}) => launch(projectId, options, false),
    resumeSaved: (projectId: string, options: Pick<RunOptions, "onProgress"> = {}) => launch(projectId, options, true),
  };

  function launch(projectId: string, options: RunOptions, resumeSaved: boolean) {
    let progress: PreflightProgress = {
      stage: "generate", rowsDone: 0, rowsTotal: 0, iteration: 0,
    };
    const update = (patch: Partial<PreflightProgress>) => {
      progress = { ...progress, ...patch };
      options.onProgress?.(progress);
    };
    const control = preflightControl(deps.connectivity, wait => update({ wait }));
    let saved: SavedPreflight | undefined;
    let discard = false;
    // Yield so the caller can store the controls before the first progress update.
    const result = Promise.resolve().then(() => withProjectLock(projectId, async () => {
      try {
        return await execute();
      } finally {
        if (discard && saved) await deps.checkpoints?.discard(saved.id);
      }
    }));

    async function execute(): Promise<CompileReport> {
      control.signal.throwIfAborted();
      if (!deps.cloudAccess.hasCloudAccess()) throw new CloudAccessRequiredError();
      const head = await deps.codebooks.head(projectId);
      if (!head || validateCodebook(head.json).length) throw new Error("Save a valid codebook before running pre-flight.");

      const checkpoints = deps.checkpoints;
      const previousRun = await checkpoints?.load(projectId);
      control.signal.throwIfAborted();
      if (resumeSaved) {
        if (!previousRun || previousRun.codebookId !== head.id) {
          throw new Error("The saved pre-flight no longer matches the active codebook.");
        }
        saved = previousRun;
      } else if (checkpoints) {
        if (previousRun?.codebookId === head.id) throw new Error("Resume or discard the saved pre-flight first.");
        if (previousRun) await checkpoints.discard(previousRun.id);
        saved = {
          id: deps.ids.next(), projectId, codebookId: head.id, config: deps.config.get(),
          activate: options.activate ?? true, results: { generation: {}, stress: {}, evaluation: {}, rewrite: {} },
        };
        await checkpoints.add(saved);
      }

      const config = saved?.config ?? deps.config.get();
      const id = saved?.id ?? deps.ids.next();
      const step = preflightSteps(checkpoints, saved, control.signal);
      const codebook = codebookForTeacher(head.json);
      const codes = codeIds(codebook).map(parseCodeId);
      const seed = Number.parseInt(head.hash.slice(0, 8), 16);
      const onDevice = deps.device.state().kind === "ready";
      const coder = onDevice ? deps.localCoder : deps.demoCoder;
      const teacherConfiguration = {
        initial: [...teacherModelChain(config)], changes: saved?.teacherConfigurationChanges?.slice() ?? [],
      };
      const teacherControl: TeacherCallControl = {
        projectId,
        signal: control.signal,
        beforeAttempt: () => control.checkpoint(true),
        async onConfigured(chain) {
          if ([teacherConfiguration.initial, ...teacherConfiguration.changes].some(known =>
            known.length === chain.length && known.every((model, index) => model === chain[index]))) return;
          teacherConfiguration.changes.push([...chain]);
          if (saved && checkpoints) {
            saved.teacherConfigurationChanges = teacherConfiguration.changes;
            await checkpoints.save(saved);
          }
        },
        onAttempt(model) {
          update({ model, source: "in_cloud", standIn: false });
        },
      };
      const build = (spec: CompiledPrompt["spec"], train: readonly SyntheticExample[], pool: ReadonlyMap<string, string>, mutableCodes?: string[]) =>
        fitPrompt(codebook, spec, train, pool, config.device_system_token_budget, { charsPerToken: config.chars_per_token, mutableCodes });

      const researcher = codebook.codes.flatMap(code => code.examples.map(example => ({ ...example, code: code.id })));
      const baseline = build(baselineSpec(codebook), [], new Map(researcher.map(({ id, code }) => [id, code])));
      update({ model: config.teacher_model });
      const resumeGeneration = !!saved && (saved.waiting?.stage === "generate" || Object.keys(saved.results.generation).length > 0);
      const stress = await step("stress", "set", () => loadStressSet(deps.synthetic, deps.teacher, projectId, codebook, id,
        config.synth_per_class_per_split, teacherControl, (rowsDone, rowsTotal) =>
          update({ rowsDone, rowsTotal }), step, resumeGeneration));
      let teacherModel = stress.teacherModels.val;
      const teacherRequests: TeacherRequestProvenance[] = [
        ...(stress.teacherRequests ?? Object.values(stress.teacherModels).map(model => ({ models: [model] }))),
        ...(saved?.failedTeacherRequests ?? []),
      ];
      const syntheticCount = stress.train.length + stress.val.length;

      const evaluate = (prompt: CompiledPrompt, ignoredChanges: string[]) =>
        step("evaluation", prompt.id, () => evaluatePreflight(prompt, ignoredChanges, stress, coder, {
          codeIds: codes, config, clock: deps.clock, seed, onDevice, update,
          control: { projectId, signal: control.signal, beforeAttempt: () => control.checkpoint(!onDevice) },
        }), onDevice ? undefined : prompt.version ? "recheck" : "code");

      let best = await evaluate({ ...baseline, id: `${id}-v0`, version: 0, author: "builder" }, []);
      best.iteration.accepted = true;
      const iterations = [best.iteration];
      let rejected = 0;
      let cloudError = false;
      let budgetOverage: number | undefined;
      function stop() {
        return shouldStop({
          iterationCount: iterations.length, weakCount: best.iteration.weak.length,
          bestAccuracy: best.iteration.val.accuracy ?? 0, rejected, cloudError,
        }, {
          maxIterations: config.compile_max_iterations, patience: config.compile_patience,
          targetAccuracy: config.compile_target_val_acc,
        });
      }

      let stopReason = stop();
      while (!stopReason) {
        const version = iterations.length;
        const previous = best.iteration.prompt;
        const weak = best.iteration.weak.map(item => item.code);
        const summary = buildTargetedErrorSummary(stress.train, best.trainOutput, weak, rejected > 0, previous.spec.fewShotIds);
        const currentIds = new Set(previous.spec.fewShotIds);
        const candidates = [...researcher, ...stress.train].filter(row => weak.includes(row.code) || currentIds.has(row.id));
        const pool = new Map(candidates.map(({ id, code }) => [id, code]));
        const { systemInstruction, userPrompt } = buildTargetedT2Prompt(codebook, previous.spec, summary, weak,
          candidates.map(({ id, code, text }) => ({ id, code, text })), config.device_system_token_budget);
        const request: RewriteRequest = {
          systemInstruction: markCodebook(systemInstruction), userPrompt: markSynthetic(userPrompt), codes,
          fewShots: candidates.map(({ id, code }) => ({ id: parseFewShotId(id), code: parseCodeId(code) })),
          trainingItems: new Set([
            ...candidates.filter(row => /^[tx]/.test(row.id)).map(row => row.id),
            ...summary.confusions.flatMap(pair => pair.examples.map(row => row.id)),
          ]).size,
        };
        update({ stage: "rewrite", iteration: version, rowsDone: 0, rowsTotal: 0, rowsPerSecond: undefined,
          source: undefined, standIn: false, model: config.teacher_model });
        const rewriteAndFit = async (attempt: RewriteRequest) => {
          assertValidationBlind(attempt, stress.val);
          const promptId = `${id}-v${version}`;
          const key = attempt.budgetOverage === undefined ? promptId : `${promptId}/repair`;
          const rewrite = await step("rewrite", key, async () => {
            await teacherControl.beforeAttempt?.();
            return deps.teacher.rewrite(attempt, teacherControl);
          }, "rewrite");
          control.signal.throwIfAborted();
          teacherModel = rewrite.model;
          teacherRequests.push(rewrite.provenance ?? { models: [rewrite.model] });
          update({ model: rewrite.model, source: "in_cloud" });
          const merged = mergeTargetedRewrite(previous.spec, rewrite.spec, weak, pool);
          const fitted = build(merged.spec, stress.train, pool, weak);
          const prompt: CompiledPrompt = {
            ...fitted, id: `${id}-v${version}`, parentId: previous.id, version, author: "teacher", teacherModel,
          };
          return { prompt, ignoredChanges: merged.ignoredChanges };
        };
        let next: Awaited<ReturnType<typeof rewriteAndFit>>;
        try {
          try {
            next = await rewriteAndFit(request);
          } catch (error) {
            if (!(error instanceof PromptBudgetError)) throw error;
            const overage = error.overBy;
            next = await rewriteAndFit({
              ...request,
              budgetOverage: overage,
              userPrompt: markSynthetic(`${request.userPrompt}\nThe previous rewrite was over by ${overage} estimated tokens after trimming. Shorten the editable parts to fit the budget.`),
            });
          }
        } catch (failure) {
          control.signal.throwIfAborted();
          let error = failure;
          if (failure instanceof TeacherRequestError) {
            teacherRequests.push(failure.provenance);
            error = failure.cause ?? failure;
          }
          if (error instanceof PromptBudgetError) {
            budgetOverage = error.overBy;
            stopReason = "PLATEAU";
            break;
          }
          if (error instanceof Error && "code" in error && error.code === "real-text-in-cloud-prompt") throw error;
          if (error instanceof ValidationBlindnessError || error instanceof CloudChainExhaustedError ||
              error instanceof QuotaRetryAfterError || error instanceof CloudAccessRequiredError) throw error;
          cloudError = true;
          stopReason = stop();
          continue;
        }
        const candidate = await evaluate(next.prompt, next.ignoredChanges);
        const winner = selectBest(best, candidate, config.compile_min_delta_items);
        candidate.iteration.accepted = winner === candidate;
        rejected = candidate.iteration.accepted ? 0 : rejected + 1;
        best = winner;
        iterations.push(candidate.iteration);
        stopReason = stop();
      }

      update({ stage: "threshold", rowsDone: 0, rowsTotal: 0, rowsPerSecond: undefined, source: undefined, standIn: false, model: undefined });
      await control.checkpoint();
      const { val, train, prompt } = best.iteration;
      const threshold = routingThreshold(val.calibration, val.n, config.route_min_accuracy);
      const cloud = iterations.some(item => item.inCloudCount > 0);
      const local = iterations.some(item => item.onDeviceCount > 0);
      const teacher = summarizeTeacherRequests(teacherRequests);
      const report: CompileReport = {
        id, projectId, codebookId: head.id, codebookHash: head.hash, createdAt: deps.clock.now(),
        stopReason, threshold, iterations, teacherModel, syntheticCount, selectedVersion: prompt.version,
        teacherConfiguration, teacherRequests,
        teacherModels: teacher.models,
        routeMinimumAccuracy: config.route_min_accuracy,
        teacherFallbackUsed: teacher.usedFallback,
        ...(budgetOverage !== undefined && { budgetOverage }),
        validationWatchlist: validationWatchlist(val, config.preflight_min_recall),
        deviceSource: cloud ? (local ? "mixed" : "in_cloud") : "on_device",
      };
      const selected: PromptVersion = {
        ...prompt, projectId, codebookId: head.id, codebookHash: head.hash, threshold,
        metrics: { valAccuracy: val.accuracy, trainAccuracy: train.accuracy, valKappa: val.kappa },
      };
      await deps.reports.save({ report, selected }, saved?.activate ?? options.activate ?? true);
      return report;
    }
    return {
      result, pause: control.pause, resume: control.resume,
      suspend: control.cancel,
      cancel() { discard = true; control.cancel(); },
    };
  }
}

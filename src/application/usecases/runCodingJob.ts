import { codingProjectLock } from "../ports/projectDeletion";
import { INVALID_CODE, parseCodeId } from "../../domain/codebook/types";
import { codingCoverage, planCoding, routeLabel } from "../../domain/coding/plan";
import { markCodebook } from "../../domain/privacy/brands";
import { routingPolicy } from "../../domain/privacy/routingPolicy";
import type { BrowserLockPort, ConnectivityPort, OfflineCloudQueue } from "../ports/browser";
import { CloudAccessRequiredError, demoCloudSignInMessage, type CloudAccess } from "../ports/cloudAccess";
import type { CodingOptions, CompiledPromptRef, Source } from "../ports/coding";
import type { CodingContext, CodingLabel, CodingRun, CodingRunModels, CodingRunStore } from "../ports/codingRun";
import type { ConfigPort } from "../ports/config";
import type { DeviceModelPort } from "../ports/deviceModel";
import type { ClockPort } from "../ports/runtime";
import { codePlannedBatch } from "./codePlannedBatch";
import { preflightControl } from "./preflightControl";

interface Dependencies {
  store: CodingRunStore;
  models: CodingRunModels | (() => Promise<CodingRunModels>);
  lock: BrowserLockPort;
  connectivity: ConnectivityPort;
  cloudQueue?: OfflineCloudQueue;
  device: Pick<DeviceModelPort, "check">;
  config: ConfigPort;
  cloudAccess: CloudAccess;
  clock: ClockPort;
}

export class CodingJobError extends Error {}

const LOCK = "coding-run";
const nanoRequired = "Nano must be ready to code real survey responses.";
const anotherTab = "A coding run is active in another tab";

function display(context: CodingContext) {
  const labels = new Map(context.labels.filter(label => label.round !== "review").map(label => [label.rowId, label]));
  const reviewed = new Map(context.labels.filter(label => label.round === "review").map(label => [label.rowId, label]));
  const results = context.rows.map(row => ({ row, suggestion: labels.get(row.id), review: reviewed.get(row.id) }));
  const queue = results.filter(item => item.suggestion?.routing === "review" && !item.review);
  const reviewedCount = results.filter(item => item.suggestion?.routing === "review" && item.review).length;
  const coded = labels.size;
  const auto = [...labels.values()].filter(label => label.routing === "auto").length;
  const elapsed = (context.run?.elapsedMs ?? 0) / 1_000;
  const rate = elapsed > 0 ? coded / elapsed : 0;
  const codes = context.prompt?.spec.codes.map(({ id, definition }) => ({ id, definition })) ?? [];
  return { ...context, results, queue, reviewedCount, coverage: codingCoverage(auto, coded), coded, rate, codes };
}

export type CodingSnapshot = ReturnType<typeof display>;
interface LiveRun {
  projectId: string;
  stage: "starting" | "running" | "waiting" | "pausing" | "cancelling";
}

export function runCodingJob({ store, models: modelProvider, lock, connectivity, device, config, cloudAccess, clock, cloudQueue }: Dependencies) {
  let live: LiveRun | null = null;
  let cancelActive: (() => void) | undefined;
  let batchInFlight = false;
  const listeners = new Set<() => void>();

  const isPausing = () => live?.stage === "pausing";
  const isCancelling = () => live?.stage === "cancelling";
  const stopAfterBatch = () => isPausing() || isCancelling();

  function publish(value: LiveRun | null) {
    live = value;
    for (const listener of listeners) listener();
  }

  function requestStop(projectId: string, stage: "pausing" | "cancelling") {
    publish({ projectId, stage });
    // A dispatched batch owns its remaining retries, including any wait for reconnect.
    if (!batchInFlight) cancelActive?.();
  }

  async function launch(projectId: string, action: "start" | "resume") {
    if (live) throw new CodingJobError("A coding run is active in this tab.");
    publish({ projectId, stage: "starting" });
    let runId: string;
    const control = preflightControl(connectivity, wait => {
      if (live?.stage === "running" || live?.stage === "waiting") {
        publish({ projectId, stage: wait === "offline" ? "waiting" : "running" });
      }
    }, cloudQueue && (signal => cloudQueue.wait("coding-demo", runId, signal, projectId)));
    cancelActive = control.cancel;

    try {
      const result = await lock.tryRun(codingProjectLock(projectId), () => lock.tryRun(LOCK, async () => {
        const { project, active, prompt, rows, run: previous } = await store.read(projectId);
        if (!project || (project.kind !== "REAL" && project.kind !== "DEMO")) throw new CodingJobError("Select a real or demo project.");
        const version = action === "resume" ? prompt : active;
        if (!version) throw new CodingJobError("Activate a pre-flight prompt before coding.");
        if (!rows.length) throw new CodingJobError("This project has no responses to code.");
        if (action === "resume" && (!previous || previous.status === "cancelled" || previous.status === "completed")) {
          throw new CodingJobError("There is no interrupted coding run to resume.");
        }
        if (action === "start" && previous && !["cancelled", "completed"].includes(previous.status)) {
          throw new CodingJobError("Resume or cancel the unfinished coding run first.");
        }

        const onDevice = (await device.check()).kind === "ready";
        control.signal.throwIfAborted();
        if (project.kind === "REAL" && !onDevice) throw new CodingJobError(nanoRequired);
        function demoUsesLocal() {
          const allowed = cloudAccess.hasCloudAccess();
          if (!onDevice && !allowed) throw new CloudAccessRequiredError(demoCloudSignInMessage);
          return onDevice && (!allowed || !connectivity.isOnline());
        }
        const local = project.kind === "REAL" || demoUsesLocal();
        routingPolicy.assertRoute(project.kind, local ? "only_on_device" : "prefer_on_device", local ? "localCoder" : "demoCoder");

        const settings = config.get();
        const ref: CompiledPromptRef = {
          id: version.id, systemPrompt: markCodebook(version.systemPrompt), codes: version.spec.codes.map(({ id }) => parseCodeId(id)),
        };
        const existing = previous?.promptVersionId === version.id ? previous : undefined;
        if (existing?.status === "completed") return;
        const models = typeof modelProvider === "function" ? await modelProvider() : modelProvider;
        control.signal.throwIfAborted();
        let run: CodingRun = existing ? { ...existing, status: "running" } : {
          id: JSON.stringify([projectId, version.id]), projectId, promptVersionId: version.id, status: "running",
          cursor: 0, batches: [], elapsedMs: 0, updatedAt: clock.now(),
          plan: planCoding(rows, ref.systemPrompt, {
            batchSize: settings.coder_batch_size, nanoTokenLimit: settings.nano_token_limit, tokenSafety: settings.token_safety,
            maxBatchInputTokens: settings.max_batch_input_tokens, nanoEvidence: true, charsPerToken: settings.chars_per_token,
          }, size => models.schemaTokens(ref, size, settings.chars_per_token)),
        };
        runId = run.id;
        if (existing) await store.setStatus(run.id, "running", clock.now());
        else await store.add(run);

        if (live?.stage === "starting") publish({ projectId, stage: "running" });
        const byId = new Map(rows.map(row => [row.id, row]));
        try {
          while (run.cursor < run.plan.length) {
            control.signal.throwIfAborted();
            if (stopAfterBatch()) break;
            const batch = run.plan[run.cursor];
            if (!onDevice && batch.kind === "model") await control.checkpoint(true);
            if (stopAfterBatch()) break;
            const started = clock.now();
            const sources = new Set<Source>();
            const options: CodingOptions = {
              projectId,
              signal: control.signal,
              onAttempt: () => { batchInFlight = true; },
              onCall: call => { sources.add(call.source); },
            };
            const demo = project.kind === "DEMO" && demoUsesLocal() ? models.localDemo : models.demo;
            const predictions = await codePlannedBatch(batch, byId, project.kind,
              (items, retry) => models.real(ref, items, settings, options, retry),
              (items, retry) => demo(ref, items, settings, {
                ...options, beforeAttempt: () => control.checkpoint(!onDevice),
              }, retry), control.signal);
            control.signal.throwIfAborted();
            if (project.kind === "REAL" && predictions.some(({ source }) => source === "in_cloud")) {
              throw new CodingJobError("Coding stopped because on-device inference could not be confirmed.");
            }
            const committedAt = clock.now();
            const labels = predictions.map(({ rowId, code, confidence, evidence, source, model, latencyMs, invalidReason }, index): CodingLabel => {
              if (source) sources.add(source);
              return {
                id: JSON.stringify([run.id, rowId, "coding"]), rowId, code, confidence, evidence, model, latencyMs, invalidReason,
                truncated: batch.rows[index].truncated, codebookHash: version.codebookHash, promptVersionId: version.id,
                coder: source === "rule" ? "rule" : "nano", round: "independent",
                inferenceSource: source === "rule" ? undefined : source, createdAt: committedAt,
                routing: routeLabel(code, confidence, version.threshold),
              };
            });
            run = {
              ...run, cursor: run.cursor + 1, updatedAt: committedAt,
              status: run.cursor + 1 === run.plan.length ? "completed" : isCancelling() ? "cancelled" : "running",
              elapsedMs: run.elapsedMs + Math.max(0, committedAt - started),
              batches: [...run.batches, { sources: [...sources], rows: labels.length }],
            };
            // Commit a completed batch even if Cancel arrives during the Dexie transaction.
            batchInFlight = true;
            await store.commitBatch(run, labels);
            batchInFlight = false;
          }
          if (run.cursor < run.plan.length && run.status !== "cancelled") {
            await store.setStatus(run.id, isCancelling() ? "cancelled" : "paused", clock.now());
          }
        } catch (error) {
          await store.setStatus(run.id, isPausing() ? "paused" : control.signal.aborted ? "cancelled" : "failed", clock.now());
          if (control.signal.aborted) return;
          if (error instanceof Error && "code" in error) {
            if (error.code === "no-prompt-api" || error.code === "device-not-ready") throw new CodingJobError(nanoRequired);
            if (error.code === "unexpected-inference-source") {
              throw new CodingJobError("Coding stopped because on-device inference could not be confirmed.");
            }
          }
          throw error;
        }
      }));
      if (!result.acquired || !result.value.acquired) throw new CodingJobError(anotherTab);
    } catch (error) {
      if (!control.signal.aborted) throw error;
    } finally {
      cancelActive = undefined;
      batchInFlight = false;
      publish(null);
    }
  }

  return {
    read: async (projectId: string) => display(await store.read(projectId)),
    subscribe: (projectId: string, update: (value: CodingSnapshot) => void, onError: () => void) =>
      store.subscribe(projectId, value => update(display(value)), onError),
    live: () => live,
    subscribeLive(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start: (projectId: string) => launch(projectId, "start"),
    resume: (projectId: string) => launch(projectId, "resume"),
    pause(projectId: string) {
      if (live?.projectId === projectId && (live.stage === "running" || live.stage === "waiting")) {
        requestStop(projectId, "pausing");
      }
    },
    async cancel(projectId: string) {
      if (live?.projectId === projectId) {
        requestStop(projectId, "cancelling");
        return;
      }
      const result = await lock.tryRun(LOCK, async () => {
        const { run } = await store.read(projectId);
        if (run && run.status !== "completed") await store.setStatus(run.id, "cancelled", clock.now());
      });
      if (!result.acquired) throw new CodingJobError(anotherTab);
    },
    async review(projectId: string, labelId: string, code?: string) {
      const { run, labels, prompt } = await store.read(projectId);
      const original = labels.find(label => label.id === labelId && label.routing === "review");
      if (!run || !original || !prompt) throw new CodingJobError("That response is no longer available for review.");
      const selected = code ?? original.code;
      if (selected === INVALID_CODE || !prompt.spec.codes.some(item => item.id === selected)) {
        throw new CodingJobError("Choose a valid code for this response.");
      }
      const resolution: CodingLabel = {
        id: JSON.stringify([run.id, original.rowId, "review"]), rowId: original.rowId, coder: "human", round: "review",
        codebookHash: original.codebookHash, promptVersionId: original.promptVersionId, code: selected,
        supersedes: original.id, resolution: selected === original.code ? "nano_right" : "other_code",
        routing: "reviewed", createdAt: clock.now(),
      };
      await store.saveReview(original, resolution);
    },
  };
}

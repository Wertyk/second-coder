import { AIError, AIErrorCode, FinishReason, InferenceSource, type AI, type GenerativeModel, type SchemaRequest, type SingleRequestOptions } from "firebase/ai";
import { REAL_DATA_LOCK, type BrowserLockPort, type ConnectivityPort } from "../../application/ports/browser";
import { CloudAccessRequiredError } from "../../application/ports/cloudAccess";
import type { CloudFailure } from "../../application/ports/diagnostics";
import type { LedgerPort } from "../../application/ports/ledger";
import type { ClockPort } from "../../application/ports/runtime";
import { ledgerResponseVerdict, type LedgerFinish, type LedgerWrite } from "../../domain/ledger/ledger";
import { auditPrompt, type AuditRelease } from "../../domain/privacy/auditRelease";
import { routingPolicy, RoutingError } from "../../domain/privacy/routingPolicy";
import { AppCheckAttestationError, CloudChainExhaustedError, FeatureDisabledError, QuotaRetryAfterError } from "../../application/ports/inferenceErrors";
import { serializeDeviceInference } from "./device/serialInference";
import { inferenceAccessDenial, isRequestTimeout } from "./errors";
import { CloudTripwireError, type CloudPayloadGuard } from "./guards/cloudTripwire";
import { assertOnDeviceReady, PrivacyGuardError } from "./guards/onDevice";
import { getCloudModel, type CloudTarget } from "./instances";
import { createLocalCoder } from "./localModel";
import { getResponseSchema, prepareResponse, type PreparedResponse, type ResponseFormat } from "./responseFormat";
import { waitForDelay } from "./rateLimiter";
import { quotaType } from "./quota";
import { MAX_BACKOFF_MS, MAX_RETRY_ATTEMPTS, retryDelayMs, withRetry, type RetryOptions } from "./retry";
import { checkSchemaConformance } from "./schemaConformance";

interface ModelResponse {
  text: string;
  inferenceSource: InferenceSource | null;
  latencyMs: number;
}

export interface InferenceResult extends ModelResponse {
  validOutput: boolean;
  finishReason?: FinishReason;
}

export type InferenceCall = Pick<LedgerWrite, "feature" | "instance" | "dataClass" | "items" | "projectId">;
export type CloudInferenceCall = Omit<InferenceCall, "dataClass"> & { dataClass: Exclude<InferenceCall["dataClass"], "REAL" | "REAL_CONSENTED"> };
/** Stateless verdict for each schema-conforming response, including late responses. */
export type OutputValidator = (text: string) => "ok" | "invalid";

export interface InferenceAudit {
  ledger: Pick<LedgerPort, "begin" | "recordDispatch" | "finish" | "reconcile">;
  lock: Pick<BrowserLockPort, "run">;
  clock: ClockPort;
  connectivity?: ConnectivityPort;
  assertCloudSafe: CloudPayloadGuard;
  cloudAccessAllowed(): boolean;
  recordCloudFailure?(failure: CloudFailure): void;
  acquireCloudPermit?(signal?: AbortSignal): Promise<void>;
}

export interface CloudDispatchPlan {
  models: readonly string[];
  select(model: string): {
    retry: RetryOptions;
    respond(result: InferenceResult): void;
    fail(error: unknown, dispatched: boolean): boolean;
  } | undefined;
  exhausted(lastError: unknown): unknown;
}

export interface InferenceOptions {
  validate?: OutputValidator;
  retry?: RetryOptions;
  plan?: CloudDispatchPlan;
  timeoutMs?: number;
  signal?: AbortSignal;
  beforeAttempt?(): Promise<void>;
  /** Live feature kill switch, read synchronously at the SDK boundary of every cloud-capable attempt. */
  featureEnabled?(): boolean;
  allowConcurrentDevice?: boolean;
  recoverUnreadableOutput?: boolean;
  onAttempt?: (attempt: number, model: string) => void;
  dispatchedModels?: Set<string>;
}

const localCoderBrand = Symbol("localCoder");
export type LocalCoderHandle = { readonly [localCoderBrand]: true };
const localCoders = new WeakMap<LocalCoderHandle, {
  response: PreparedResponse;
  create: () => GenerativeModel;
  model?: GenerativeModel;
}>();

export function prepareLocalCoder(systemPrompt: string, format: ResponseFormat, getClient?: () => AI): LocalCoderHandle {
  const handle: LocalCoderHandle = { [localCoderBrand]: true };
  const response = prepareResponse(format);
  localCoders.set(handle, { response, create: () => createLocalCoder(systemPrompt, response.schema ?? undefined, getClient?.()) });
  return handle;
}

function getPreparedCoder(handle: LocalCoderHandle) {
  const coder = localCoders.get(handle);
  if (!coder) throw new TypeError("Expected a prepared local coder handle.");
  return coder;
}

function getLocalModel(handle: LocalCoderHandle): GenerativeModel {
  const coder = getPreparedCoder(handle);
  return coder.model ??= coder.create();
}

interface AuditScope { release: AuditRelease; codebookFields: readonly string[] }
type Route = { local: LocalCoderHandle } | { cloud: CloudTarget; auditScope?: AuditScope };
interface ResponseReview {
  observeSource(source: InferenceSource | null): void;
  reviewOutput(source: InferenceSource | null, readText: () => string): Pick<InferenceResult, "text" | "validOutput">;
}
type Send<T> = (model: GenerativeModel, review: ResponseReview, requestOptions?: SingleRequestOptions) => Promise<T>;

type DeviceWait = "queue" | "recovery";
const MAX_DEVICE_RECOVERY_MS = 30_000;

class DeviceWaitTimeoutError extends Error {
  constructor(phase: DeviceWait) {
    super(phase === "queue" ? "Timed out waiting to dispatch on-device inference."
      : "Timed out waiting for this prompt's previous on-device transport to settle.");
    this.name = phase === "queue" ? "QueuedDeviceTimeoutError" : "DeviceRecoveryTimeoutError";
  }
}

class AttemptObserverError extends Error {
  constructor(cause: unknown) {
    super("Inference attempt observer failed.", { cause });
  }
}

function failureFields(error: unknown): Pick<LedgerFinish, "status" | "errorCode"> {
  if (error instanceof AppCheckAttestationError) return { status: "error", errorCode: AIErrorCode.ERROR };
  if (error instanceof QuotaRetryAfterError || error instanceof CloudChainExhaustedError) {
    return { status: "error", errorCode: error.code };
  }
  if (error instanceof AttemptObserverError) return { status: "error", errorCode: "observer-failed" };
  if (error instanceof FeatureDisabledError || error instanceof CloudAccessRequiredError) {
    return { status: "blocked", errorCode: error.code };
  }
  if (error instanceof PrivacyGuardError) {
    return { status: error.code === "unexpected-inference-source" ? "violation" : "blocked", errorCode: error.code };
  }
  if (error instanceof RoutingError || error instanceof CloudTripwireError) return { status: "blocked", errorCode: error.code };
  if (error instanceof DeviceWaitTimeoutError || (error instanceof Error && isRequestTimeout(error))) {
    return { status: "error", errorCode: "timeout" };
  }
  if (error instanceof AIError) {
    const status = error.customErrorData?.status;
    if (status === 429) return { status: "error", errorCode: "quota" };
    if (status !== undefined && status >= 500 && status < 600) return { status: "error", errorCode: "http-5xx" };
    if (Object.values(AIErrorCode).includes(error.code as AIErrorCode)) return { status: "error", errorCode: error.code };
  }
  return { status: "error" };
}

function validateOutput(text: string, schema: Readonly<SchemaRequest> | undefined, validate?: OutputValidator): boolean {
  try {
    if (schema && !checkSchemaConformance(JSON.parse(text), schema).valid) return false;
    return validate?.(text) !== "invalid";
  } catch {
    return false;
  }
}

function cloudCallBudget(timeoutMs: number, modelCount: number, retry?: RetryOptions) {
  const attempts = Math.min(retry?.maxAttempts ?? 1, MAX_RETRY_ATTEMPTS);
  let left = modelCount * (attempts * timeoutMs + (attempts - 1) * MAX_BACKOFF_MS);
  return {
    remaining: () => Math.max(0, left),
    async spend<T>(action: (remaining: () => number) => Promise<T>): Promise<T> {
      const started = performance.now();
      const elapsed = () => performance.now() - started;
      try {
        return await action(() => Math.max(0, left - elapsed()));
      } finally {
        left -= elapsed();
      }
    },
  };
}

async function invoke<T extends InferenceResult>(
  route: Route, prompt: string, call: InferenceCall, audit: InferenceAudit, send: Send<T>, options: InferenceOptions = {},
) {
  const start = performance.now();
  const { feature, instance, dataClass, items, projectId } = call;
  const mode = "local" in route ? "only_on_device" : route.cloud.mode;
  const plannedModel = "cloud" in route ? route.cloud.model : undefined;
  let lastDispatchedModel: string | undefined;
  let lastDispatchFailure: ReturnType<typeof failureFields> | undefined;
  const id = await audit.ledger.begin({ feature, instance, dataClass, items, mode,
    ts: audit.clock.now(), chars: prompt.length, ...(projectId !== undefined && { projectId }) });

  let outcome: Pick<LedgerFinish, "status" | "errorCode"> = { status: "ok" };
  let inferenceSource: InferenceSource | null = null;
  let lateSource: InferenceSource | null | undefined;
  let attempts = 0;
  let invalidResponses = 0;
  let sourceMismatch = false;
  let outstanding = 0;
  let ownDeviceTransport: Promise<void> | undefined;
  let ledgerWrite: Promise<void> | undefined;
  let dispatchWrite = Promise.resolve();
  let schema: Readonly<SchemaRequest> | undefined;
  let schemaFields: readonly string[] = [];

  const { signal, retry, plan, timeoutMs } = options;
  const budget = "cloud" in route && timeoutMs !== undefined
    ? cloudCallBudget(timeoutMs, plan?.models.length ?? 1, retry)
    : undefined;
  const spend = <R>(action: (remaining?: () => number) => Promise<R>) => budget ? budget.spend(action) : action();
  const serialize = mode !== "only_in_cloud" && !options.allowConcurrentDevice;
  const checkpoint = async () => {
    signal?.throwIfAborted();
    await options.beforeAttempt?.();
    signal?.throwIfAborted();
  };

  function reconcile() {
    if (!ledgerWrite) return;
    const patch = { inferenceSource, lateSource, awaitingSource: outstanding > 0, violation: sourceMismatch, invalidResponses };
    ledgerWrite = ledgerWrite.then(() => audit.ledger.reconcile(id, patch));
    // A late SDK response can arrive after the caller's promise settles.
    void ledgerWrite.catch(() => {});
  }

  function dispatchSdk(sdk: GenerativeModel, requestOptions?: SingleRequestOptions, startTransport?: () => void,
    model?: string, deviceOnly = false,
  ) {
    const attemptSignal = requestOptions?.signal;
    function observeSource(source: InferenceSource | null) {
      if (source === InferenceSource.IN_CLOUD || inferenceSource === null) inferenceSource = source;
      if ((deviceOnly || mode === "only_on_device" || dataClass === "REAL") && source !== InferenceSource.ON_DEVICE) sourceMismatch = true;
      if (attemptSignal?.aborted && (source === InferenceSource.IN_CLOUD || lateSource == null)) lateSource = source;
      reconcile();
    }

    function reviewOutput(source: InferenceSource | null, readText: () => string) {
      let validOutput: boolean | undefined;
      try {
        const text = readText();
        validOutput = validateOutput(text, schema, options.validate);
        return { text, validOutput };
      } finally {
        // A fulfilled structured SDK response can have no readable payload, e.g. after a safety block.
        if (validOutput === false || (validOutput === undefined && schema)) invalidResponses++;
        observeSource(source);
      }
    }

    try {
      options.onAttempt?.(attempts + 1, model ?? "Nano");
    } catch (error) {
      throw new AttemptObserverError(error);
    }
    attemptSignal?.throwIfAborted();
    startTransport?.();
    attemptSignal?.throwIfAborted();
    // Both send paths enter the SDK before their first await.
    const transport = send(sdk, { observeSource, reviewOutput }, requestOptions);
    const attempt = ++attempts;
    lastDispatchedModel = model;
    if (model !== undefined) options.dispatchedModels?.add(model);
    lastDispatchFailure = undefined;
    dispatchWrite = dispatchWrite.catch(() => {}).then(() => audit.ledger.recordDispatch(id, attempt, model));
    void dispatchWrite.catch(() => {}); // Finalization also persists the attempt count.
    outstanding++;
    const settle = () => {
      outstanding--;
      if (ownDeviceTransport === settled) ownDeviceTransport = undefined;
      reconcile();
    };
    const settled: Promise<void> = transport.then(settle, error => {
      settle();
      if (model && error instanceof AIError) {
        const status = error.customErrorData?.status;
        const accessDenial = inferenceAccessDenial(error);
        if (status !== undefined || error.code === AIErrorCode.FETCH_ERROR) {
          const retryAfterMs = accessDenial ? 0 : retryDelayMs(error);
          audit.recordCloudFailure?.({
            model, status, at: audit.clock.now(), accessDenial, quota: quotaType(error, model),
            ...(retryAfterMs > 0 && { retryAfterMs }),
          });
        }
      }
    });
    if (serialize) ownDeviceTransport = settled;
    return transport;
  }

  const network = audit.connectivity;
  const offline = Symbol("offline before cloud dispatch");

  function checkCloudPayload(target: CloudTarget) {
    const scope = "cloud" in route ? route.auditScope : undefined;
    const fields = [target.systemPrompt, ...schemaFields];
    if (!scope) return audit.assertCloudSafe([...fields, prompt]);
    const { release, codebookFields } = scope;
    return audit.assertCloudSafe([...fields, ...codebookFields], {
      release, fields: [prompt, ...release.rows.flatMap(row => [row.id, row.text])],
    });
  }

  async function waitForNetwork() {
    if (!network || network.isOnline()) return;
    await new Promise<void>((resolve, reject) => {
      const unsubscribe = network.subscribe(() => queueMicrotask(changed));
      function finish() {
        unsubscribe();
        signal?.removeEventListener("abort", aborted);
      }
      function aborted() {
        finish();
        reject(signal?.reason);
      }
      function changed() {
        if (!network?.isOnline()) return;
        finish();
        resolve();
      }
      signal?.addEventListener("abort", aborted, { once: true });
      if (signal?.aborted) aborted();
      else changed();
    });
  }

  async function attempt(target: Route, deviceOnly = false) {
    await checkpoint();
    if (ownDeviceTransport) {
      const pending = ownDeviceTransport;
      // Allow up to three transport windows for this prompt's own timed-out SDK call to drain.
      const recoveryMs = timeoutMs === undefined ? undefined : Math.min(3 * timeoutMs, MAX_DEVICE_RECOVERY_MS);
      await spend(remaining => withDeadline(() => pending, { signal, timeoutMs: recoveryMs }, "recovery", remaining));
      await checkpoint();
    }
    while (true) {
      if ("cloud" in target && !deviceOnly) {
        await waitForNetwork();
        const acquirePermit = audit.acquireCloudPermit;
        if (acquirePermit) {
          await spend(remaining => withDeadline(request => acquirePermit.call(audit, request?.signal), { signal }, undefined, remaining));
        }
        await checkpoint();
      }
      const previousAttempts = attempts;
      const result = await spend(remaining => withDeadline((requestOptions, startTransport) => {
        const attemptSignal = requestOptions?.signal;
        const dispatch = async (): Promise<T | typeof offline> => {
          attemptSignal?.throwIfAborted();
          if (sourceMismatch) throw new PrivacyGuardError("unexpected-inference-source");
          if ("local" in target) {
            await assertOnDeviceReady();
            attemptSignal?.throwIfAborted();
            return dispatchSdk(getLocalModel(target.local), requestOptions, startTransport);
          }
          const { cloud } = target;
          if (deviceOnly) {
            await assertOnDeviceReady();
            attemptSignal?.throwIfAborted();
            return dispatchSdk(createLocalCoder(cloud.systemPrompt, schema), requestOptions, startTransport, undefined, true);
          }
          const launched = await audit.lock.run(REAL_DATA_LOCK, { mode: "shared", signal: attemptSignal }, async () => {
            attemptSignal?.throwIfAborted();
            if (network && !network.isOnline()) return offline;
            await checkCloudPayload(cloud);
            if (network && !network.isOnline()) return offline;
            attemptSignal?.throwIfAborted();
            if (!audit.cloudAccessAllowed()) throw new CloudAccessRequiredError();
            if (options.featureEnabled?.() === false) throw new FeatureDisabledError();
            // Wrap the response promise so the lock is released at SDK entry.
            return { transport: dispatchSdk(getCloudModel(cloud), requestOptions, startTransport, cloud.model) };
          });
          return launched === offline ? offline : launched.transport;
        };
        return serialize ? serializeDeviceInference(dispatch, attemptSignal) : dispatch();
      }, options, serialize ? "queue" : undefined, remaining)).catch(error => {
        // Classify the actual attempt before retries or the circuit transform the error.
        if (attempts !== previousAttempts) lastDispatchFailure = failureFields(error);
        throw error;
      });
      if (result !== offline) return result;
      // The Nano lock and its deadline have ended. Let the caller queue or wait for this same attempt.
      await checkpoint();
    }
  }

  async function dispatch() {
    if ("local" in route) {
      const run = () => attempt(route);
      return retry ? withRetry(run, { ...retry, signal }) : run();
    }

    const { cloud } = route;
    const run = (target: CloudTarget, policy = retry) => policy
      ? withRetry(() => attempt({ cloud: target }), {
        ...policy, signal, model: target.model, remainingMs: budget?.remaining ?? policy.remainingMs,
        sleep: ms => spend(() => policy.sleep ? policy.sleep(ms) : waitForDelay(ms, signal)),
      })
      : attempt({ cloud: target });
    if (!plan) return run(cloud);

    let lastError: unknown;
    for (const model of plan.models) {
      signal?.throwIfAborted();
      const selected = plan.select(model);
      if (!selected) continue;
      const previousAttempts = attempts;
      try {
        const result = await run({ ...cloud, model }, selected.retry);
        selected.respond(result);
        return result;
      } catch (error) {
        const dispatched = previousAttempts !== attempts;
        if (dispatched && error instanceof Error && isRequestTimeout(error)) {
          audit.recordCloudFailure?.({ model, timeout: true, at: audit.clock.now() });
        }
        const tryNext = selected.fail(error, dispatched);
        signal?.throwIfAborted();
        if (!tryNext) throw error;
        lastError = error;
      }
    }
    // A hybrid prompt can still use Nano when every cloud model was skipped.
    if (attempts === 0 && cloud.mode === "prefer_on_device") {
      try {
        return await attempt(route, true);
      } catch (error) {
        if (!(error instanceof PrivacyGuardError) || error.code === "unexpected-inference-source") throw error;
      }
    }
    throw plan.exhausted(lastError);
  }

  try {
    if ("cloud" in route && mode !== "only_in_cloud" && mode !== "prefer_on_device") throw new RoutingError();
    routingPolicy.assertRoute(dataClass, mode, instance);
    const auditScope = "cloud" in route ? route.auditScope : undefined;
    if (instance === "auditor" && !auditScope) throw new RoutingError();
    if (auditScope) {
      const { release } = auditScope;
      if (!items || items !== release.rows.length || new Set(release.rows.map(row => row.id)).size !== items ||
          auditPrompt(release) !== prompt) throw new CloudTripwireError();
    }
    const response = "local" in route ? getPreparedCoder(route.local).response : route.cloud.response;
    schema = getResponseSchema(response, mode === "prefer_on_device" || !!auditScope);
    if ("cloud" in route && response.kind === "structured" && response.privacyFields) {
      const approvedIds = new Set(auditScope?.release.rows.map(row => row.id));
      const { checked, auditRowIds } = response.privacyFields;
      schemaFields = [...checked, ...auditRowIds.filter(rowId => !approvedIds.has(rowId))];
    }
    const result = await dispatch();
    if (sourceMismatch) throw new PrivacyGuardError("unexpected-inference-source");
    return { ...result, model: lastDispatchedModel ?? plannedModel, attempts, totalLatencyMs: performance.now() - start };
  } catch (cause) {
    const error = sourceMismatch ? new PrivacyGuardError("unexpected-inference-source") : cause;
    // A later failure before SDK entry leaves both the last model and its dispatch outcome intact.
    outcome = lastDispatchFailure ?? failureFields(error);
    if (inferenceAccessDenial(error) === "app-check") throw new AppCheckAttestationError("appCheck/request-rejected");
    throw error;
  } finally {
    const patch: LedgerFinish = {
      ...outcome, ...ledgerResponseVerdict(sourceMismatch, invalidResponses),
      model: lastDispatchedModel, attempts, inferenceSource, latencyMs: performance.now() - start,
      ...(outstanding > 0 && { awaitingSource: true }),
      ...(lateSource !== undefined && { lateSource }),
      ...(invalidResponses > 0 && { invalidResponses }),
    };
    ledgerWrite = dispatchWrite.catch(() => {}).then(() => audit.ledger.finish(id, patch));
    await ledgerWrite;
  }
}

async function generate(
  model: GenerativeModel, prompt: string, review: ResponseReview, options?: SingleRequestOptions,
  recoverUnreadableOutput = false,
): Promise<InferenceResult> {
  const start = performance.now();
  const { response } = await model.generateContent(prompt, options);
  const inferenceSource = response.inferenceSource ?? null;
  const finishReason = response.candidates?.[0]?.finishReason;
  const output = review.reviewOutput(inferenceSource, () => {
    if (finishReason && finishReason !== FinishReason.STOP) return "";
    try {
      return response.text();
    } catch (error) {
      if (recoverUnreadableOutput && error instanceof AIError && error.code === AIErrorCode.RESPONSE_ERROR) return "";
      throw error;
    }
  });
  return { ...output, inferenceSource, finishReason, latencyMs: performance.now() - start };
}

async function withDeadline<T>(
  run: (requestOptions?: SingleRequestOptions, startTransport?: () => void) => Promise<T>,
  { timeoutMs, signal }: Pick<InferenceOptions, "timeoutMs" | "signal">,
  deviceWait?: DeviceWait,
  remaining?: () => number,
) {
  if (timeoutMs === undefined && !signal && !remaining) return run();

  signal?.throwIfAborted();
  const timeLimit = () => Math.min(timeoutMs ?? Infinity, remaining?.() ?? Infinity);
  const timeoutError = () => deviceWait ? new DeviceWaitTimeoutError(deviceWait)
    : new DOMException("Inference timed out.", "TimeoutError");
  const initialLimit = timeLimit();
  if (initialLimit <= 0) throw timeoutError();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  let startTransport: (() => void) | undefined;
  // The Chrome SDK may ignore cancellation. Keep the Nano lock until the underlying call settles.
  const deadline = new Promise<never>((_, reject) => {
    const abort = (error: unknown) => {
      reject(error);
      controller.abort(error);
    };
    onAbort = () => abort(signal?.reason);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (Number.isFinite(initialLimit)) {
      const arm = () => {
        clearTimeout(timer);
        const limit = timeLimit();
        if (limit <= 0) abort(timeoutError());
        else timer = setTimeout(() => abort(timeoutError()), Math.ceil(limit));
      };
      if (deviceWait === "queue") {
        startTransport = () => {
          deviceWait = undefined;
          arm();
        };
      }
      arm();
    }
  });
  try {
    const timeout = Number.isFinite(initialLimit) ? Math.ceil(initialLimit) : undefined;
    return await Promise.race([deadline, run({ timeout, signal: controller.signal }, startTransport)]);
  } finally {
    if (onAbort) signal?.removeEventListener("abort", onAbort);
    clearTimeout(timer);
  }
}

async function generateStream(model: GenerativeModel, prompt: string, review: ResponseReview, options?: SingleRequestOptions) {
  const start = performance.now();
  const { stream, response } = await model.generateContentStream(prompt, options);
  const chunkSources: (InferenceSource | null)[] = [];
  const [final, chunks] = await Promise.allSettled([
    response.then(value => {
      const inferenceSource = value.inferenceSource ?? null;
      return { ...review.reviewOutput(inferenceSource, () => value.text()), inferenceSource };
    }),
    (async () => {
      for await (const chunk of stream) {
        const source = chunk.inferenceSource ?? null;
        chunkSources.push(source);
        review.observeSource(source);
      }
    })(),
  ]);
  if (final.status === "rejected") throw final.reason;
  if (chunks.status === "rejected") throw chunks.reason;
  return {
    ...final.value,
    latencyMs: performance.now() - start,
    chunkSources,
  };
}

export async function runInference(
  target: CloudTarget, prompt: string, call: CloudInferenceCall, audit: InferenceAudit, options: InferenceOptions = {},
) {
  const result = await invoke({ cloud: { ...target } }, prompt, call, audit,
    (model, review, requestOptions) => generate(model, prompt, review, requestOptions, options.recoverUnreadableOutput), options);
  return { ...result, model: result.model ?? target.model };
}

export async function runConsentedAudit(
  target: CloudTarget, prompt: string, release: AuditRelease, codebookFields: readonly string[], audit: InferenceAudit,
  options: InferenceOptions,
) {
  const scopedRelease = structuredClone(release);
  const result = await invoke({ cloud: { ...target }, auditScope: { release: scopedRelease, codebookFields: [...codebookFields] } }, prompt, {
    feature: "reliability/audit", instance: "auditor", dataClass: scopedRelease.dataClass, items: scopedRelease.rows.length, projectId: scopedRelease.projectId,
  }, audit, (model, review, requestOptions) => generate(model, prompt, review, requestOptions), options);
  return { ...result, model: result.model ?? target.model };
}

export function runStream(target: CloudTarget, prompt: string, call: CloudInferenceCall, audit: InferenceAudit, options: InferenceOptions = {}) {
  return invoke({ cloud: { ...target } }, prompt, call, audit,
    (model, review, requestOptions) => generateStream(model, prompt, review, requestOptions), options);
}

export function runGuardedLocal(
  coder: LocalCoderHandle, prompt: string, call: InferenceCall, audit: InferenceAudit,
  validate?: OutputValidator, options: Omit<InferenceOptions, "validate" | "plan"> = {},
) {
  return invoke({ local: coder }, prompt, call, audit,
    (model, review, requestOptions) => generate(model, prompt, review, requestOptions, options.recoverUnreadableOutput), { ...options, validate });
}

export function runGuardedLocalStream(
  coder: LocalCoderHandle, prompt: string, call: InferenceCall, audit: InferenceAudit, validate?: OutputValidator,
) {
  return invoke({ local: coder }, prompt, call, audit,
    (model, review) => generateStream(model, prompt, review), { validate });
}

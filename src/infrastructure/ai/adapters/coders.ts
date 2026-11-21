import { AIError, FinishReason, InferenceSource } from "firebase/ai";
import type { CoderPort, CodingItem, CodingOptions, CodingOutput, CompiledPromptRef } from "../../../application/ports/coding";
import { CodingCapacityError, type CapacityReason, type CodingRunModels } from "../../../application/ports/codingRun";
import type { AppConfig, ConfigPort } from "../../../application/ports/config";
import { splitBatch } from "../../../domain/coding/plan";
import { estimateTokens, packBatches, rowBudget } from "../../../domain/compile/prompting/batching";
import { buildUserPrompt, parseBatchOutput, type OutputSpec, type PromptRow } from "../../../domain/compile/prompting/output";
import type { DemoText, SensitiveText, SyntheticText } from "../../../domain/privacy/brands";
import { createCloudCircuit } from "../cloudCircuit";
import { runResilientCloud } from "../cloudResilience";
import { createDemoCoder } from "../instances";
import { prepareLocalCoder, runGuardedLocal, runInference, type InferenceAudit } from "../invoke";
import { mapOutputSchema } from "../schemaMapper";

type Route = { local: true; dataClass: "REAL" | "DEMO" | "SYNTHETIC" } |
  { local: false; dataClass: "DEMO" | "SYNTHETIC" };

function batchSchema(prompt: CompiledPromptRef, n: number) {
  const output: OutputSpec = { mode: "batch", codes: prompt.codes, n, evidence: true };
  const schema = mapOutputSchema(output);
  return { output, response: { kind: "structured", schema } as const };
}

function demoResilience(settings: AppConfig) {
  return {
    models: [settings.demo_cloud_model, settings.teacher_fallback_model, settings.cloud_last_resort_model] as const,
    openMs: settings.teacher_circuit_open_ms,
    timeoutMs: settings.teacher_timeout_ms, maxAttempts: settings.retry_max_attempts, baseDelayMs: settings.retry_base_delay_ms,
  };
}

function batchAdapter(audit: InferenceAudit, route: Route, featurePrefix: "preflight" | "coding",
  circuit: ReturnType<typeof createCloudCircuit>, liveConfig?: Pick<ConfigPort, "get">,
) {
  function buildConstraint(prompt: CompiledPromptRef, n: number) {
    const { output, response } = batchSchema(prompt, n);
    return { output, response, handle: route.local ? prepareLocalCoder(prompt.systemPrompt, response) : undefined };
  }

  let lastPrompt: CompiledPromptRef | undefined;
  const constraints = new Map<number, ReturnType<typeof buildConstraint>>();
  const bulk = featurePrefix === "coding";

  return async (prompt: CompiledPromptRef, batch: PromptRow[], settings: AppConfig, options: CodingOptions | undefined, retry: boolean, final = false) => {
    if (lastPrompt !== prompt) {
      constraints.clear();
      lastPrompt = prompt;
    }
    let constraint = constraints.get(batch.length);
    if (!constraint) {
      constraint = buildConstraint(prompt, batch.length);
      constraints.set(batch.length, constraint);
    }
    const { response, output, handle } = constraint;
    const userPrompt = buildUserPrompt(batch);
    const feature = `${featurePrefix}/code${retry ? "/retry" : ""}`;
    const validate = (text: string) => parseBatchOutput(text, batch, output).validOutput ? "ok" : "invalid";
    const controls = {
      signal: options?.signal,
      beforeAttempt: options?.beforeAttempt,
      onAttempt: (_attempt: number, model: string) => options?.onAttempt?.(model, route.local ? "on_device" : undefined),
      timeoutMs: settings.teacher_timeout_ms,
      retry: {
        maxAttempts: settings.retry_max_attempts, baseDelayMs: settings.retry_base_delay_ms,
        waitForOnline: route.local ? undefined : options?.beforeAttempt,
      },
      recoverUnreadableOutput: bulk,
    };
    const meta = { feature, items: batch.length, projectId: options?.projectId };

    async function dispatch() {
      if (route.local && handle) {
        return runGuardedLocal(handle, userPrompt, { ...meta, dataClass: route.dataClass, instance: "localCoder" }, audit, validate, controls);
      }
      if (route.local) throw new Error("Local coding model was not prepared.");
      return runResilientCloud(demoResilience(liveConfig?.get() ?? settings), (model, options) =>
        runInference(createDemoCoder(prompt.systemPrompt, response, model),
          userPrompt, { ...meta, dataClass: route.dataClass, instance: "demoCoder" }, audit, {
            ...options, recoverUnreadableOutput: bulk,
          }), { ...controls, validate }, circuit);
    }

    const result = await dispatch().catch((error: unknown) => {
      options?.signal?.throwIfAborted();
      const reason = bulk && capacityReason(error);
      if (reason) throw new CodingCapacityError(reason);
      throw error;
    });
    options?.signal?.throwIfAborted();
    const source = result.inferenceSource;
    if (source !== InferenceSource.ON_DEVICE && source !== InferenceSource.IN_CLOUD) {
      throw new Error("Firebase did not identify the inference source.");
    }
    const model = source === InferenceSource.ON_DEVICE ? "Nano" : result.model ?? settings.demo_cloud_model;
    if (bulk && result.finishReason === FinishReason.MAX_TOKENS) {
      options?.onCall?.({ model, source, items: batch.length, finishedRows: 0, latencyMs: result.latencyMs });
      throw new CodingCapacityError("context", source);
    }
    const answers = parseBatchOutput(result.text, batch, output);
    options?.onCall?.({
      model, source, items: batch.length, latencyMs: result.latencyMs,
      finishedRows: final ? batch.length : batch.length - answers.retry.length,
    });
    return {
      predictions: answers.items.map(answer => ({ ...answer, source, model: source === InferenceSource.IN_CLOUD ? model : undefined, latencyMs: result.latencyMs })),
      unresolved: new Set(answers.retry),
      validOutput: result.validOutput,
    };
  };
}

function capacityReason(error: unknown): CapacityReason | undefined {
  if (!(error instanceof Error)) return;
  if (error.name === "QuotaExceededError" || (error instanceof AIError && error.customErrorData?.status === 429)) return "quota";
  if (/^Context(?:Window|Length|Overflow|WindowExceeded|LengthExceeded)Error$/.test(error.name) ||
      /context (?:window|length|limit|overflow)|(?:input|prompt) (?:is too long|exceeds (?:the )?(?:maximum|token))/i.test(error.message)) {
    return "context";
  }
}

const toPromptRows = (items: CodingItem<string>[]) => items.map(item => ({ id: item.rowId, text: item.text }));

function schemaTokens(prompt: CompiledPromptRef, n: number, charsPerToken: number) {
  return estimateTokens(JSON.stringify(batchSchema(prompt, n).response.schema), charsPerToken);
}

export function codingRunModels(audit: InferenceAudit, circuit = createCloudCircuit(audit.clock), liveConfig?: Pick<ConfigPort, "get">): CodingRunModels {
  function coder<T extends SensitiveText | DemoText>(route: Route) {
    const call = batchAdapter(audit, route, "coding", circuit, liveConfig);
    return (prompt: CompiledPromptRef, items: CodingItem<T>[], settings: AppConfig, options: CodingOptions, retry: boolean) =>
      call(prompt, toPromptRows(items), settings, options, retry);
  }
  return {
    schemaTokens,
    real: coder<SensitiveText>({ local: true, dataClass: "REAL" }),
    localDemo: coder<DemoText>({ local: true, dataClass: "DEMO" }),
    demo: coder<DemoText>({ local: false, dataClass: "DEMO" }),
  };
}

export function preflightCoders(config: ConfigPort, audit: InferenceAudit, circuit = createCloudCircuit(audit.clock)) {
  function coder(local: boolean): CoderPort<SyntheticText> {
    const call = batchAdapter(audit, { local, dataClass: "SYNTHETIC" }, "preflight", circuit, config);
    return {
      async code(prompt, items, options) {
        const settings = config.get();
        const charsPerToken = settings.chars_per_token;
        const systemTokens = estimateTokens(prompt.systemPrompt, charsPerToken);
        const batches = packBatches(toPromptRows(items), settings.coder_batch_size, n => rowBudget({
          nanoTokenLimit: settings.nano_token_limit, tokenSafety: settings.token_safety,
          maxBatchInputTokens: settings.max_batch_input_tokens, nanoEvidence: true, charsPerToken,
        }, systemTokens, schemaTokens(prompt, n, charsPerToken), n), charsPerToken);

        async function classify(batch: PromptRow[], retry = false): Promise<CodingOutput[]> {
          let initial: Awaited<ReturnType<typeof call>>;
          try {
            initial = await call(prompt, batch, settings, options, retry);
          } catch (error) {
            const halves = error instanceof Error && error.name === "QuotaExceededError" && splitBatch(batch);
            if (!halves) throw error;
            return [...await classify(halves[0], true), ...await classify(halves[1], true)];
          }

          const predictions: CodingOutput[] = [];
          for (const [i, guess] of initial.predictions.entries()) {
            if (initial.unresolved.has(guess.rowId)) {
              const repeated = await call(prompt, [batch[i]], settings, options, true, true);
              predictions.push(repeated.predictions[0]);
            } else {
              predictions.push(guess);
            }
          }
          return predictions;
        }

        const predictions: CodingOutput[] = [];
        for (const batch of batches) predictions.push(...await classify(batch));
        return predictions;
      },
    };
  }

  return { localCoder: coder(true), demoCoder: coder(false) };
}

import { defaults } from "../../application/config/defaults";
import { codebookHash } from "../../domain/codebook/hash";
import { specGrid } from "../../domain/compile/specGrid";
import { describeError, type InferenceError } from "../../infrastructure/ai/errors";
import { demoCodebook } from "../demo/codebook";
import { requestT1, syntheticSeed } from "./synthetic";
import { teacherModels, type TeacherModel } from "./teacherModels";

export interface TeacherProbeResult {
  model: TeacherModel;
  status: "ok" | "error" | "timeout";
  latencyMs: number;
  attempts: number;
  error?: InferenceError;
}

export async function probeTeachers(onResult: (result: TeacherProbeResult) => void): Promise<void> {
  const requested = specGrid(demoCodebook, 4, syntheticSeed)
    .filter(spec => spec.split === "train" && spec.words[1] <= 15).slice(0, 2);
  const hash = await codebookHash(demoCodebook, crypto.subtle);
  for (const model of teacherModels) {
    const start = performance.now();
    let attempts = 0;
    let error: InferenceError | undefined;
    try {
      const result = await requestT1(requested, hash, {
        ...defaults, teacher_model: model, teacher_fallback_model: model, cloud_last_resort_model: undefined, retry_max_attempts: 1,
      }, { onAttempt: count => { attempts = count; } });
      if (!result.validOutput) throw new Error("Teacher probe returned an invalid batch.");
    } catch (cause) {
      error = describeError(cause);
    }
    const status = error?.code === "timeout" ? "timeout" : error ? "error" : "ok";
    onResult({ model, status, latencyMs: performance.now() - start, attempts, ...(error && { error }) });
  }
}

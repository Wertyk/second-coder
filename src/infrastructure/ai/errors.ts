import { AIError, AIErrorCode } from "firebase/ai";
import { CloudChainExhaustedError } from "../../application/ports/inferenceErrors";
import type { CloudFailure } from "../../application/ports/diagnostics";
import { PrivacyGuardError } from "./guards/onDevice";

export interface InferenceError {
  message: string;
  code?: string;
  status?: number;
}

export function isRequestTimeout(error: Error): boolean {
  return error.name === "TimeoutError" ||
    (error.name === "AbortError" && error.message === "Timeout has expired.");
}

export function describeError(error: unknown): InferenceError {
  if (error instanceof CloudChainExhaustedError) {
    return { ...describeError(error.cause), message: error.message };
  }
  if (error instanceof Error && isRequestTimeout(error)) return { message: error.message, code: "timeout" };
  if (error instanceof AIError) {
    return { message: error.message, code: error.code, status: error.customErrorData?.status };
  }
  if (error instanceof PrivacyGuardError) return { message: error.message, code: error.code };
  return { message: error instanceof Error ? error.message : String(error) };
}

export function inferenceAccessDenial(error: unknown): CloudFailure["accessDenial"] {
  if (!(error instanceof AIError) || error.code === AIErrorCode.API_NOT_ENABLED || error.customErrorData?.status !== 403) return;
  const details = error.customErrorData.errorDetails;
  const attestationRejected = Array.isArray(details) && details.some(detail => {
    const reason = detail?.reason;
    return typeof reason === "string" && (reason === "APP_CHECK_FAILED" || reason.startsWith("APP_CHECK_TOKEN_"));
  });
  return attestationRejected ? "app-check" : "model";
}

import { getGenerativeModel, InferenceMode, type SchemaRequest } from "firebase/ai";
import { getAIClient } from "./client";
import { onDeviceParams } from "./deviceIO";

export const CLOUD_SINK_BASE_URL = "https://on-device-only.invalid";

export function createLocalCoder(systemPrompt: string, schema: Readonly<SchemaRequest> | undefined, ai = getAIClient()) {
  return getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_ON_DEVICE,
    onDeviceParams: onDeviceParams(systemPrompt, schema),
  }, { baseUrl: CLOUD_SINK_BASE_URL });
}

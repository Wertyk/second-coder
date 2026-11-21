import { getGenerativeModel, InferenceMode, type AI, type ThinkingLevel } from "firebase/ai";
import { getAIClient } from "./client";
import { DEVICE_IO, onDeviceParams } from "./deviceIO";
import { prepareResponse, type PreparedResponse, type ResponseFormat, type StructuredResponse } from "./responseFormat";

export type CloudTarget = Readonly<{
  model: string;
  systemPrompt: string;
} & (
  { mode: "only_in_cloud"; response: PreparedResponse; temperature?: number; thinkingLevel?: ThinkingLevel } |
  { mode: "prefer_on_device"; response: Extract<PreparedResponse, { kind: "structured" }>; ai?: AI }
)>;

export function createDemoCoder(systemPrompt: string, format: StructuredResponse, cloudModel: string, ai?: AI): CloudTarget {
  const response = prepareResponse(format);
  return Object.freeze({ mode: InferenceMode.PREFER_ON_DEVICE, systemPrompt, response, model: cloudModel, ai });
}

export function createCloudModel(
  model: string, systemPrompt: string, format: ResponseFormat, temperature?: number, thinkingLevel?: ThinkingLevel,
): CloudTarget {
  const response = prepareResponse(format);
  return Object.freeze({ mode: InferenceMode.ONLY_IN_CLOUD, model, systemPrompt, response, temperature, thinkingLevel });
}

export function getCloudModel(target: CloudTarget) {
  const { model, systemPrompt } = target;
  const schema = target.response.kind === "structured" ? target.response.schema ?? undefined : undefined;
  if (target.mode === "prefer_on_device") {
    return getGenerativeModel(target.ai ?? getAIClient(), {
      mode: InferenceMode.PREFER_ON_DEVICE,
      onDeviceParams: onDeviceParams(systemPrompt, schema),
      inCloudParams: {
        model,
        systemInstruction: systemPrompt,
        generationConfig: { responseMimeType: "application/json", responseSchema: schema },
      },
    });
  }

  return getGenerativeModel(getAIClient(), {
    mode: InferenceMode.ONLY_IN_CLOUD,
    inCloudParams: {
      model,
      systemInstruction: systemPrompt,
      generationConfig: {
        ...(schema && { responseMimeType: "application/json", responseSchema: schema }),
        ...(target.temperature !== undefined && { temperature: target.temperature }),
        ...(target.thinkingLevel !== undefined && { thinkingConfig: { thinkingLevel: target.thinkingLevel } }),
      },
    },
  });
}

export function createDeviceProbe() {
  return getGenerativeModel(getAIClient(), {
    mode: InferenceMode.PREFER_ON_DEVICE,
    onDeviceParams: { createOptions: { ...DEVICE_IO } },
  });
}

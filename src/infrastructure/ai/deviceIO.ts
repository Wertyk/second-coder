import type { LanguageModelCreateCoreOptions, OnDeviceParams, SchemaRequest } from "firebase/ai";

export const DEVICE_IO = {
  expectedInputs: [{ type: "text", languages: ["en"] }],
  expectedOutputs: [{ type: "text", languages: ["en"] }],
} satisfies LanguageModelCreateCoreOptions;

export function onDeviceParams(systemPrompt: string, schema?: Readonly<SchemaRequest>): OnDeviceParams {
  return {
    createOptions: {
      ...DEVICE_IO,
      initialPrompts: [{ role: "system", content: [{ type: "text", value: systemPrompt }] }],
    },
    ...(schema && { promptOptions: { responseConstraint: schema } }),
  };
}

export type DeviceAvailability = "available" | "downloadable" | "downloading" | "unavailable";
type LanguageModelProvider = { availability(options: LanguageModelCreateCoreOptions): Promise<DeviceAvailability> };

export function getDeviceAvailability(): Promise<DeviceAvailability | "unsupported"> {
  const { LanguageModel: provider } = globalThis as { LanguageModel?: LanguageModelProvider };
  return typeof provider?.availability === "function" ? provider.availability(DEVICE_IO) : Promise.resolve("unsupported");
}

import { getDeviceAvailability } from "../deviceIO";

export class PrivacyGuardError extends Error {
  constructor(public readonly code: "no-prompt-api" | "device-not-ready" | "unexpected-inference-source") {
    super(code);
    this.name = "PrivacyGuardError";
  }
}

export async function assertOnDeviceReady(): Promise<void> {
  if (!("LanguageModel" in globalThis)) throw new PrivacyGuardError("no-prompt-api");
  if (await getDeviceAvailability() !== "available") throw new PrivacyGuardError("device-not-ready");
}

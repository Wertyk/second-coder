import type { QuotaType } from "./diagnostics";

export class AppCheckAttestationError extends Error {
  constructor(readonly attestationCode: string) {
    super("App Check could not verify this browser.");
    this.name = "AppCheckAttestationError";
  }
}

/** A feature kill switch was off when the request reached the SDK boundary; nothing was dispatched. */
export class FeatureDisabledError extends Error {
  readonly code = "feature-disabled";

  constructor() {
    super("This feature is turned off right now.");
    this.name = "FeatureDisabledError";
  }
}

export class QuotaRetryAfterError extends Error {
  readonly code = "quota-retry-after";

  constructor(readonly retryAfterMs: number, readonly model?: string, readonly quota?: QuotaType) {
    super("The cloud model is temporarily rate limited.");
    this.name = "QuotaRetryAfterError";
  }
}

export class CloudChainExhaustedError extends Error {
  readonly code = "cloud-chain-exhausted";

  constructor(readonly retryAfterMs: number, readonly model: string, readonly allQuota: boolean, cause?: unknown) {
    super("The configured cloud models are unavailable.", { cause });
    this.name = "CloudChainExhaustedError";
  }
}

export interface DiagnosticSnapshot<T> {
  state(): T;
  subscribe(listener: () => void): () => void;
}

export type AppCheckExchange = "standard" | "limited-use";

type AppCheckFailure = { at: number; code: string };

export type AppCheckOutcome =
  | { kind: "pending" }
  | { kind: "ok"; at: number }
  | ({ kind: "failed" } & AppCheckFailure);

export interface AppCheckStatus {
  provider: "debug" | "reCAPTCHA Enterprise";
  exchanges: Readonly<Record<AppCheckExchange, AppCheckOutcome>>;
  lastFailure?: AppCheckFailure & { exchange: AppCheckExchange };
}

export type QuotaType = "per minute" | "per day" | "tokens per minute" | "other";
export type ModelCooldown = { openUntil: number; quota?: QuotaType };

export interface CloudFailure {
  model: string;
  status?: number;
  timeout?: true;
  quota?: QuotaType;
  at: number;
  retryAfterMs?: number;
  accessDenial?: "app-check" | "model";
}

export interface CloudFailures {
  recent: readonly CloudFailure[];
  lastByModel: ReadonlyMap<string, CloudFailure>;
}

export interface InferenceDiagnostics {
  appCheck: DiagnosticSnapshot<AppCheckStatus>;
  cloudFailures: DiagnosticSnapshot<CloudFailures>;
  modelCircuits: DiagnosticSnapshot<ReadonlyMap<string, ModelCooldown>>;
}

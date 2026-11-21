import type { AppCheckExchange, AppCheckStatus } from "../../application/ports/diagnostics";
import { diagnosticSnapshot } from "../browser/diagnosticSnapshot";

const provider = import.meta.env.DEV ? "debug" : "reCAPTCHA Enterprise";

export const appCheckDiagnostics = diagnosticSnapshot<AppCheckStatus>({
  provider,
  exchanges: { standard: { kind: "pending" }, "limited-use": { kind: "pending" } },
});

function publishExchange(exchange: AppCheckExchange, code?: string) {
  const previous = appCheckDiagnostics.state();
  const at = Date.now();
  appCheckDiagnostics.publish({
    provider,
    exchanges: {
      ...previous.exchanges,
      [exchange]: code ? { kind: "failed", at, code } : { kind: "ok", at },
    },
    lastFailure: code ? { exchange, at, code } : previous.lastFailure,
  });
}

export function noteAppCheckSuccess(exchange: AppCheckExchange) {
  publishExchange(exchange);
}

export function noteAppCheckFailure(exchange: AppCheckExchange, error: unknown) {
  const code = error && typeof error === "object" && "code" in error && typeof error.code === "string" &&
    /^appCheck\/[a-z0-9-]+$/.test(error.code) ? error.code : "appCheck/attestation-failed";
  publishExchange(exchange, code);
  return code;
}

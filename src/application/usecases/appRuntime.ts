import type { JudgeAuthPort } from "../ports/auth";
import type { ConnectivityPort } from "../ports/browser";
import type { ConfigInitialization, ConfigPort } from "../ports/config";

type AuthState =
  | { kind: "pending" }
  | { kind: "signed-in"; uid: string; account: "anonymous" | "judge"; emailHint?: string }
  | { kind: "error"; code: string };

interface RuntimeStatus {
  config: ConfigInitialization;
  auth: AuthState;
}

function authErrorCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string" &&
      /^auth\/[a-z0-9-]+$/.test(error.code)) return error.code;
  return "auth/unavailable";
}

export function createAppRuntime({ config, auth, connectivity }: {
  config: ConfigPort; auth: JudgeAuthPort; connectivity: ConnectivityPort;
}) {
  let status: RuntimeStatus = { config: { source: "default", warnings: [] }, auth: { kind: "pending" } };
  let started = false;
  let signingIn = false;
  const listeners = new Set<() => void>();

  function update(change: Partial<RuntimeStatus>) {
    status = { ...status, ...change };
    for (const listener of listeners) listener();
  }

  function updateAccount(uid: string | null) {
    const account = auth.currentAccount();
    update({ auth: uid ? { kind: "signed-in", uid, account: account?.kind ?? "anonymous",
      ...(account?.kind === "judge" && account.emailHint && { emailHint: account.emailHint }) } : { kind: "pending" } });
  }

  async function signIn() {
    if (signingIn) return;
    signingIn = true;
    try {
      const { uid } = await auth.ensureSignedIn();
      updateAccount(auth.currentUid() ?? uid);
    } catch (error) {
      update({ auth: { kind: "error", code: authErrorCode(error) } });
    } finally {
      signingIn = false;
    }
  }

  async function initializeConfig() {
    const initial = status.config;
    try {
      const loaded = await config.init();
      if (status.config === initial) update({ config: loaded });
    } catch {
      if (status.config === initial) {
        update({ config: { source: "default", warnings: ["Remote Config could not be initialized."],
          fetch: { status: "failed", usingDefaults: true } } });
      }
    }
  }

  return {
    state: () => status,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start() {
      if (!started) {
        started = true;
        void initializeConfig();
        void signIn();
      }
      const stopConfig = config.subscribe?.(value => update({ config: value }));
      const stopAuth = auth.onChange(updateAccount);
      const stopNetwork = connectivity.subscribe(() => {
        if (connectivity.isOnline() && status.auth.kind !== "signed-in") void signIn();
      });
      return () => { stopConfig?.(); stopAuth(); stopNetwork(); };
    },
  };
}

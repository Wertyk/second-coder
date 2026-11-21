export interface AuthPort {
  ensureSignedIn(): Promise<{ uid: string }>;
  currentUid(): string | null;
  onChange(callback: (uid: string | null) => void): () => void;
}

export type AuthAccount = { kind: "anonymous"; uid: string } | { kind: "judge"; uid: string; emailHint?: string };

export interface JudgeAuthPort extends AuthPort {
  currentAccount(): AuthAccount | null;
  signInAsJudge(email: string, password: string): Promise<void>;
  signOutToAnonymous(): Promise<void>;
}

export type JudgeAuthFailure = "credentials" | "rate-limit" | "network" | "provider-disabled" | "unavailable";

export class JudgeAuthError extends Error {
  constructor(readonly kind: JudgeAuthFailure) {
    super("Judge sign-in could not finish.");
    this.name = "JudgeAuthError";
  }
}

import { useState, useSyncExternalStore, type FormEvent, type RefObject } from "react";
import { JudgeAuthError, type JudgeAuthFailure } from "../../application/ports/auth";
import { cloudSignInMessage } from "../../application/ports/cloudAccess";
import { useWorkspaceState } from "../state/workspace";
import { useServices } from "../viewmodels/context";
import { Button } from "./ui/button";
import { useModal } from "./useModal";

const messages: Record<JudgeAuthFailure, string> = {
  credentials: "Email or password is incorrect.",
  "rate-limit": "Too many sign-in attempts. Try again later.",
  network: "Could not reach sign-in. Check your connection and try again.",
  "provider-disabled": "Judge sign-in is disabled. Contact the workspace operator.",
  unavailable: "Judge sign-in is unavailable. Try again later.",
};

export function JudgeSignInPrompt({ detail }: { detail?: string }) {
  const setOpen = useWorkspaceState(state => state.setJudgeSignInOpen);
  return <div className="grid gap-2 cloud-panel rounded-xl border p-3 text-sm">
    <p role="status">{cloudSignInMessage}{detail && <> {detail}</>}</p>
    <Button variant="outline" className="w-fit" onClick={() => setOpen(true)}>Judge sign-in</Button>
  </div>;
}

export function JudgeAccountControl() {
  const { auth, runtime } = useServices();
  const { auth: account } = useSyncExternalStore(runtime.subscribe, runtime.state);
  const setOpen = useWorkspaceState(state => state.setJudgeSignInOpen);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function signOut() {
    setBusy(true);
    setError(false);
    try {
      await auth.signOutToAnonymous();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return <div className="flex flex-wrap items-center gap-2 text-sm">
    {account.kind === "signed-in" && account.account === "judge" ? <>
      <span role="status">Judge signed in</span>
      <Button variant="outline" className="rounded-full" disabled={busy} onClick={() => void signOut()}>Sign out</Button>
    </> : <Button variant="outline" className="rounded-full" onClick={() => setOpen(true)}>Judge sign-in</Button>}
    {error && <span role="alert" className="text-destructive">Could not return to an anonymous session. Reconnect or try again.</span>}
  </div>;
}

export function JudgeSignInDialog({ close, fallbackFocus }: { close(): void; fallbackFocus: RefObject<HTMLElement | null> }) {
  const { auth } = useServices();
  const { dialog, initialFocus, trapFocus } = useModal(fallbackFocus);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const email = String(fields.get("email") ?? "").trim();
    const password = String(fields.get("password") ?? "");
    form.reset();
    setBusy(true);
    setError("");
    try {
      await auth.signInAsJudge(email, password);
      close();
    } catch (cause) {
      setError(messages[cause instanceof JudgeAuthError ? cause.kind : "unavailable"]);
    } finally {
      setBusy(false);
    }
  }

  return <dialog ref={dialog} className="workspace-dialog" aria-labelledby="judge-sign-in-title"
    onKeyDown={trapFocus} onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <div className="flex items-start justify-between gap-3">
      <h2 id="judge-sign-in-title" className="font-display text-2xl font-semibold">Judge sign-in</h2>
      <Button ref={initialFocus} variant="ghost" disabled={busy} onClick={close}>Close sign-in</Button>
    </div>
    <p className="my-4 text-sm">Use the credentials from the Devpost testing instructions.</p>
    <form className="grid gap-4" onSubmit={event => void submit(event)}>
      <label className="grid gap-1 text-sm">Email
        <input className="w-full rounded-md border border-input bg-surface p-2" name="email" type="email" autoComplete="username" required disabled={busy} />
      </label>
      <label className="grid gap-1 text-sm">Password
        <input className="w-full rounded-md border border-input bg-surface p-2" name="password" type="password" autoComplete="current-password" required disabled={busy} />
      </label>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button className="w-fit" type="submit" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</Button>
    </form>
  </dialog>;
}

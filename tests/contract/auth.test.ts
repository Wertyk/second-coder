import type { FirebaseApp } from "firebase/app";
import type { Auth, User, UserCredential } from "firebase/auth";
import { expect, it, vi } from "vitest";
import { createAnonymousAuthPort } from "../../src/infrastructure/firebase/auth";

const app: FirebaseApp = { name: "fixture", options: {}, automaticDataCollectionEnabled: false };

function fixture() {
  const ready = vi.fn(async () => {});
  const auth = { currentUser: null as User | null, authStateReady: ready, app };
  const localPersistence = { type: "LOCAL" } as const;
  let observer: ((user: User | null) => void) | undefined;
  const unsubscribe = vi.fn(() => { observer = undefined; });
  const setUser = (uid: string | null, email?: string) => {
    auth.currentUser = uid === null ? null : { uid, isAnonymous: !email, email } as User;
    observer?.(auth.currentUser);
  };
  const sdk = {
    getAuth: vi.fn(() => auth as unknown as Auth),
    browserLocalPersistence: localPersistence,
    setPersistence: vi.fn(async () => {}),
    signInAnonymously: vi.fn(async () => {
      setUser("anonymous-owner");
      return { user: auth.currentUser } as UserCredential;
    }),
    signInWithEmailAndPassword: vi.fn(async (_: Auth, email: string) => {
      setUser("judge", email);
      return { user: auth.currentUser } as UserCredential;
    }),
    signOut: vi.fn(async () => { setUser(null); }),
    onAuthStateChanged: vi.fn((_: Auth, next: (user: User | null) => void) => {
      observer = next;
      return unsubscribe;
    }),
  };
  return { sdk, auth, ready, setUser, unsubscribe };
}

it("persists and coalesces overlapping anonymous sign-ins and reports auth changes", async () => {
  const { sdk, auth, setUser, unsubscribe } = fixture();
  let finishPersistence!: () => void;
  const persisted = new Promise<void>(resolve => { finishPersistence = resolve; });
  sdk.setPersistence.mockReturnValue(persisted);
  const port = createAnonymousAuthPort(app, sdk);
  const changes = vi.fn();
  const stop = port.onChange(changes);
  expect(port.currentUid()).toBeNull();

  const first = port.ensureSignedIn();
  expect(port.ensureSignedIn()).toBe(first);
  expect(sdk.getAuth).toHaveBeenCalledWith(app);
  expect(sdk.setPersistence).toHaveBeenCalledWith(auth, sdk.browserLocalPersistence);
  expect(sdk.signInAnonymously).not.toHaveBeenCalled();
  finishPersistence();
  await expect(first).resolves.toEqual({ uid: "anonymous-owner" });
  await expect(port.ensureSignedIn()).resolves.toEqual({ uid: "anonymous-owner" });
  expect(sdk.signInAnonymously).toHaveBeenCalledExactlyOnceWith(auth);
  expect(port.currentUid()).toBe("anonymous-owner");

  setUser(null);
  expect(changes.mock.calls).toEqual([["anonymous-owner"], [null]]);
  expect(port.currentUid()).toBeNull();
  stop();
  setUser("ignored");
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(changes).toHaveBeenCalledTimes(2);
});

it("reuses the previously persisted uid after Firebase finishes restoring auth state", async () => {
  const { sdk, ready, setUser } = fixture();
  ready.mockImplementation(async () => { setUser("restored-owner"); });
  const port = createAnonymousAuthPort(app, sdk);

  await expect(port.ensureSignedIn()).resolves.toEqual({ uid: "restored-owner" });
  expect(sdk.signInAnonymously).not.toHaveBeenCalled();
});

it("retries after failure without leaving a rejected promise in flight", async () => {
  const { sdk } = fixture();
  sdk.signInAnonymously.mockRejectedValueOnce(new Error("offline"));
  const port = createAnonymousAuthPort(app, sdk);

  await expect(port.ensureSignedIn()).rejects.toThrow("offline");
  await expect(port.ensureSignedIn()).resolves.toEqual({ uid: "anonymous-owner" });
  expect(sdk.signInAnonymously).toHaveBeenCalledTimes(2);
});

it("signs in through Firebase, masks account metadata, and restores a fresh anonymous session on sign-out", async () => {
  const { sdk, auth } = fixture();
  const port = createAnonymousAuthPort(app, sdk);
  await port.ensureSignedIn();
  expect(port.currentAccount()).toEqual({ kind: "anonymous", uid: "anonymous-owner" });
  const accountEmail = "judge@example.invalid";
  const fixturePassword = "auth-test-only";
  await port.signInAsJudge(accountEmail, fixturePassword);
  expect(sdk.signInWithEmailAndPassword).toHaveBeenCalledExactlyOnceWith(auth, accountEmail, fixturePassword);
  expect(port.currentAccount()).toEqual({ kind: "judge", uid: "judge", emailHint: "j***@…" });
  await port.signOutToAnonymous();
  expect(sdk.signOut).toHaveBeenCalledExactlyOnceWith(auth);
  expect(port.currentAccount()).toEqual({ kind: "anonymous", uid: "anonymous-owner" });
});

it.each([
  ["auth/invalid-credential", "credentials"], ["auth/too-many-requests", "rate-limit"],
  ["auth/network-request-failed", "network"], ["auth/operation-not-allowed", "provider-disabled"],
])("sanitizes judge sign-in errors from %s", async (code, kind) => {
  const { sdk } = fixture();
  const port = createAnonymousAuthPort(app, sdk);
  sdk.signInWithEmailAndPassword.mockRejectedValueOnce(Object.assign(new Error("private credential details"), { code }));
  const result = await port.signInAsJudge("judge@example.invalid", "auth-test-only").catch((error: unknown) => error);
  expect(result).toMatchObject({ name: "JudgeAuthError", kind });
  expect(String(result)).not.toContain("private credential details");
  expect(result).not.toHaveProperty("cause");
});

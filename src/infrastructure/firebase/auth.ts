import type { FirebaseApp } from "firebase/app";
import {
  browserLocalPersistence, getAuth, onAuthStateChanged, setPersistence, signInAnonymously,
  signInWithEmailAndPassword, signOut, type Auth, type User,
} from "firebase/auth";
import { JudgeAuthError, type AuthAccount, type JudgeAuthFailure, type JudgeAuthPort } from "../../application/ports/auth";

const firebaseSdk = { getAuth, browserLocalPersistence, setPersistence, signInAnonymously, onAuthStateChanged, signInWithEmailAndPassword, signOut };
type AuthSdk = Omit<typeof firebaseSdk, "onAuthStateChanged"> & {
  onAuthStateChanged(auth: Auth, next: (user: User | null) => void): () => void;
};

function judgeFailure(error: unknown): JudgeAuthFailure {
  const code = error instanceof Object && "code" in error ? error.code : undefined;
  switch (code) {
    case "auth/invalid-credential":
    case "auth/invalid-login-credentials":
    case "auth/invalid-email":
    case "auth/user-not-found":
    case "auth/wrong-password":
    case "auth/user-disabled": return "credentials";
    case "auth/too-many-requests": return "rate-limit";
    case "auth/network-request-failed": return "network";
    case "auth/operation-not-allowed": return "provider-disabled";
    default: return "unavailable";
  }
}

export function createAnonymousAuthPort(app: FirebaseApp | (() => FirebaseApp), sdk: AuthSdk = firebaseSdk): JudgeAuthPort {
  let auth: Auth | undefined;
  const getAuthInstance = () => (auth ??= sdk.getAuth(typeof app === "function" ? app() : app));
  let ready = false;
  let inFlight: Promise<{ uid: string }> | undefined;
  let transition: Promise<void> | undefined;

  // Serialize account transitions so a startup guest sign-in cannot replace a judge sign-in.
  function changeAccount<T>(action: () => Promise<T>) {
    const result = transition ? transition.then(action) : action();
    const settled = result.then(() => {}, () => {});
    transition = settled;
    void settled.then(() => { if (transition === settled) transition = undefined; });
    return result;
  }

  async function readyAuth(): Promise<Auth> {
    const auth = getAuthInstance();
    if (!ready) {
      await sdk.setPersistence(auth, sdk.browserLocalPersistence);
      await auth.authStateReady();
      ready = true;
    }

    return auth;
  }

  async function ensureAccount(): Promise<{ uid: string }> {
    const auth = await readyAuth();
    return { uid: (auth.currentUser ?? (await sdk.signInAnonymously(auth)).user).uid };
  }

  return {
    ensureSignedIn() {
      inFlight ??= changeAccount(ensureAccount).finally(() => { inFlight = undefined; });
      return inFlight;
    },
    currentUid: () => auth?.currentUser?.uid ?? null,
    currentAccount(): AuthAccount | null {
      const user = auth?.currentUser;
      if (!user) return null;
      if (user.isAnonymous) return { kind: "anonymous", uid: user.uid };
      const initial = /^[\p{L}\p{N}]/u.exec(user.email ?? "")?.[0];
      return { kind: "judge", uid: user.uid, ...(initial && { emailHint: `${initial}***@…` }) };
    },
    signInAsJudge: (email, password) => changeAccount(async () => {
      try {
        await sdk.signInWithEmailAndPassword(await readyAuth(), email, password);
      } catch (error) {
        throw new JudgeAuthError(judgeFailure(error));
      }
    }),
    signOutToAnonymous: () => changeAccount(async () => {
      const auth = await readyAuth();
      await sdk.signOut(auth);
      await sdk.signInAnonymously(auth);
    }),
    onChange: callback => sdk.onAuthStateChanged(getAuthInstance(), user => callback(user?.uid ?? null)),
  };
}

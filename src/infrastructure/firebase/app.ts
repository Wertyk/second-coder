import { initializeApp, type FirebaseApp } from "firebase/app";
import { initializeAppCheck, onTokenChanged, ReCaptchaEnterpriseProvider } from "firebase/app-check";
import { noteAppCheckFailure, noteAppCheckSuccess } from "./appCheckDiagnostics";

declare global {
  interface Window {
    FIREBASE_APPCHECK_DEBUG_TOKEN?: string | boolean;
  }
}

const requiredEnv = {
  VITE_FIREBASE_API_KEY: import.meta.env.VITE_FIREBASE_API_KEY,
  VITE_FIREBASE_AUTH_DOMAIN: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  VITE_FIREBASE_PROJECT_ID: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  VITE_FIREBASE_MESSAGING_SENDER_ID: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  VITE_FIREBASE_APP_ID: import.meta.env.VITE_FIREBASE_APP_ID,
  VITE_RECAPTCHA_ENTERPRISE_SITE_KEY: import.meta.env.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY,
};

export interface FirebaseStatus {
  configured: boolean;
  missingKeys: readonly string[];
}

const missingKeys = Object.entries(requiredEnv).filter(([, value]) => !value?.trim()).map(([key]) => key);
export const firebaseStatus: FirebaseStatus = { configured: missingKeys.length === 0, missingKeys };

let checkedApp: FirebaseApp | undefined;

export function getFirebaseApp(): FirebaseApp {
  if (checkedApp) return checkedApp;
  if (!firebaseStatus.configured) throw new Error(`Firebase config missing: ${missingKeys.join(", ")}`);

  const app = initializeApp({
    apiKey: requiredEnv.VITE_FIREBASE_API_KEY,
    authDomain: requiredEnv.VITE_FIREBASE_AUTH_DOMAIN,
    projectId: requiredEnv.VITE_FIREBASE_PROJECT_ID,
    messagingSenderId: requiredEnv.VITE_FIREBASE_MESSAGING_SENDER_ID,
    appId: requiredEnv.VITE_FIREBASE_APP_ID,
  });
  if (import.meta.env.DEV) {
    self.FIREBASE_APPCHECK_DEBUG_TOKEN = import.meta.env.VITE_APPCHECK_DEBUG_TOKEN || true;
  }
  const appCheck = initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProvider(requiredEnv.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY),
    isTokenAutoRefreshEnabled: true,
  });
  onTokenChanged(appCheck, result => {
    // Firebase 13.4 forwards a refresh failure here when the previous token is still valid.
    if ("internalError" in result && result.internalError) noteAppCheckFailure("standard", result.internalError);
    else noteAppCheckSuccess("standard");
  }, error => noteAppCheckFailure("standard", error));
  checkedApp = app;
  return checkedApp;
}

import { AIErrorCode, getAI, GoogleAIBackend, type AI } from "firebase/ai";
import { AppCheckAttestationError } from "../../application/ports/inferenceErrors";
import { getFirebaseApp } from "../firebase/app";
import { noteAppCheckFailure, noteAppCheckSuccess } from "../firebase/appCheckDiagnostics";

type AppCheckInterop = { getLimitedUseToken(): Promise<{ token: string }> };
type AIWithAppCheck = AI & { appCheck?: AppCheckInterop | null };
const observed = new WeakSet<AI>();

class LimitedUseExchangeError extends AppCheckAttestationError {
  // Firebase AI 3.1 preserves fetch errors thrown while building request headers.
  readonly code = AIErrorCode.FETCH_ERROR;
}

function observeLimitedUseExchange(client: AIWithAppCheck) {
  const appCheck = client.appCheck;
  if (!appCheck || observed.has(client)) return;
  observed.add(client);
  // The pinned AI service reads this interop property for both streaming and non-streaming calls.
  // Replace it on the AI instance only, preserving the shared App Check service for other SDKs.
  client.appCheck = {
    ...appCheck,
    async getLimitedUseToken() {
      try {
        const result = await appCheck.getLimitedUseToken();
        noteAppCheckSuccess("limited-use");
        return result;
      } catch (error) {
        throw new LimitedUseExchangeError(noteAppCheckFailure("limited-use", error));
      }
    },
  };
}

export function getAIClient(app = getFirebaseApp()) {
  const client = getAI(app, { backend: new GoogleAIBackend(), useLimitedUseAppCheckTokens: true });
  observeLimitedUseExchange(client);
  return client;
}

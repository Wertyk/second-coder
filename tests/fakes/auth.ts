import type { JudgeAuthPort } from "../../src/application/ports/auth";

export function fakeGuestAuth(ensureSignedIn: JudgeAuthPort["ensureSignedIn"] = async () => ({ uid: "fixture" })): JudgeAuthPort {
  return {
    ensureSignedIn, currentUid: () => null, currentAccount: () => null,
    onChange: () => () => {}, signInAsJudge: async () => {}, signOutToAnonymous: async () => {},
  };
}

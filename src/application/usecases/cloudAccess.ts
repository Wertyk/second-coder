import type { JudgeAuthPort } from "../ports/auth";
import type { CloudAccess } from "../ports/cloudAccess";
import type { ConfigPort } from "../ports/config";

export function createCloudAccess(auth: Pick<JudgeAuthPort, "currentAccount">, config: Pick<ConfigPort, "get">): CloudAccess {
  return {
    hasCloudAccess: () => config.get().feature_cloud_requires_sign_in === false || auth.currentAccount()?.kind === "judge",
  };
}

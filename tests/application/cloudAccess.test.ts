import { expect, it } from "vitest";
import { defaults } from "../../src/application/config/defaults";
import type { AuthAccount } from "../../src/application/ports/auth";
import { createCloudAccess } from "../../src/application/usecases/cloudAccess";

it("allows only a judge unless confirmed settings open cloud access", () => {
  let account: AuthAccount | null = null;
  let requiresSignIn: boolean = defaults.feature_cloud_requires_sign_in;
  const policy = createCloudAccess({ currentAccount: () => account }, {
    get: () => ({ ...defaults, feature_cloud_requires_sign_in: requiresSignIn }),
  });
  expect(requiresSignIn).toBe(true);
  expect(policy.hasCloudAccess()).toBe(false);
  account = { kind: "anonymous", uid: "local" };
  expect(policy.hasCloudAccess()).toBe(false);
  account = { kind: "judge", uid: "judge" };
  expect(policy.hasCloudAccess()).toBe(true);
  account = null;
  expect(policy.hasCloudAccess()).toBe(false);
  requiresSignIn = false;
  expect(policy.hasCloudAccess()).toBe(true);
});

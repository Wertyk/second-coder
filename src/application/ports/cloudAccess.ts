export interface CloudAccess {
  hasCloudAccess(): boolean;
}

export const cloudSignInMessage = "Sign in as a judge to use cloud features (protects the shared free-tier quota during judging).";
export const demoCloudSignInMessage = "Sign in as a judge to code the fictional demo with the cloud stand-in, or set up Nano.";

export class CloudAccessRequiredError extends Error {
  readonly code = "cloud-sign-in-required";

  constructor(message = cloudSignInMessage) {
    super(message);
    this.name = "CloudAccessRequiredError";
  }
}

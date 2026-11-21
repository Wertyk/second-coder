import { inProcessLocks } from "../../src/infrastructure/browser/webLocks";
import { fakeLedger } from "./local";

export const allowCloud = { hasCloudAccess: () => true };

export function fakeAudit() {
  return { ledger: fakeLedger(), lock: inProcessLocks(), clock: { now: () => 100 }, assertCloudSafe: async () => {},
    cloudAccessAllowed: allowCloud.hasCloudAccess };
}

export const cloudTestCall = { feature: "contract", instance: "teacher", dataClass: "SYNTHETIC", items: 0 } as const;
export const localTestCall = { ...cloudTestCall, instance: "localCoder", items: 1 } as const;

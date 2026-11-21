import type { AuthPort } from "../ports/auth";
import type { BrowserLockPort } from "../ports/browser";
import { auditProjectLock, codingProjectLock, preflightProjectLock, type ProjectDeletionOptions, type ProjectDeletionStore } from "../ports/projectDeletion";
import type { ClockPort } from "../ports/runtime";

export class ProjectDeletionBusyError extends Error {}

export function deleteProject({ store, lock, clock, auth, kick }: {
  store: ProjectDeletionStore; lock: BrowserLockPort; clock: ClockPort; auth: Pick<AuthPort, "currentUid">; kick(): void;
}) {
  async function hold<T>(name: string, operation: () => Promise<T>) {
    const result = await lock.tryRun(name, operation);
    if (!result.acquired) throw new ProjectDeletionBusyError("This project is busy. Finish its coding, pre-flight, or audit before deleting it.");
    return result.value;
  }

  return async (projectId: string, options: ProjectDeletionOptions) => {
    const erased = await hold(codingProjectLock(projectId), () => hold(preflightProjectLock(projectId), () =>
      hold(auditProjectLock(projectId), () => store.erase(projectId, options, { now: clock.now(), ownerUid: auth.currentUid() }))));
    if (erased && options.deleteCloudCopies) kick();
    return { cloudQueued: erased && options.deleteCloudCopies };
  };
}

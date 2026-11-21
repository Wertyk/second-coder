export interface ProjectDeletionOptions {
  clearLedger: boolean;
  deleteCloudCopies: boolean;
}

export interface ProjectDeletionStore {
  erase(projectId: string, options: ProjectDeletionOptions, metadata: { now: number; ownerUid: string | null }): Promise<boolean>;
}

export const codingProjectLock = (id: string) => `coding-project:${id}`;
export const preflightProjectLock = (id: string) => `preflight:${id}`;
export const auditProjectLock = (id: string) => `reliability-audit:${id}`;

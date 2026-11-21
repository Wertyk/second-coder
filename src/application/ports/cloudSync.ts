export type CloudSyncErrorCode =
  | "permission-denied" | "unauthenticated" | "invalid-argument" | "failed-precondition"
  | "real-text-in-cloud-prompt" | "unavailable" | "deadline-exceeded" | "resource-exhausted"
  | "network" | "unknown" | "cancelled" | "internal" | "aborted" | "not-found"
  | "already-exists" | "out-of-range" | "unimplemented" | "data-loss";

export interface CloudSyncJob {
  id: string;
  kind: "preflight-stress" | "preflight-report" | "interrupted-preflight" | "project-delete";
  status: "pending" | "completed" | "blocked";
  attempts: number;
  createdAt?: number;
  lastErrorCode?: CloudSyncErrorCode;
  lastAttemptAt?: number;
}

export interface CloudSyncDiagnostics {
  subscribe(update: (jobs: CloudSyncJob[]) => void, onError: () => void): () => void;
  retry(id: string): Promise<void>;
  dismiss(id: string): Promise<void>;
}

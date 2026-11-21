export interface ConnectivityPort {
  isOnline(): boolean;
  subscribe(listener: () => void): () => void;
}

export interface FileSinkPort {
  download(filename: string, content: string, mimeType: string): void;
}

export type LockResult<T> = { acquired: true; value: T } | { acquired: false };

export const REAL_DATA_LOCK = "real-data";

export interface BrowserLockOptions {
  mode: "shared" | "exclusive";
  signal?: AbortSignal;
}

export interface BrowserLockPort {
  run<T>(name: string, options: BrowserLockOptions, operation: () => Promise<T>): Promise<T>;
  tryRun<T>(name: string, operation: () => Promise<T>): Promise<LockResult<T>>;
}

export interface OfflineCloudQueue {
  wait(kind: "coding-demo", payloadRef: string, signal: AbortSignal, projectId?: string): Promise<void>;
}

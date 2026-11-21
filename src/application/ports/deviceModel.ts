export type NanoAvailability = "available" | "downloadable" | "downloading" | "unavailable" | "unsupported";
export type NanoIssue = { code: string; message: string };

export type NanoState =
  | { kind: "checking" | "unsupported" | "unavailable" | "downloadable" }
  | { kind: "downloading"; progress: number }
  | { kind: "ready"; warm: boolean }
  | { kind: "error"; message: string; code?: string };

export interface DeviceModelPort {
  state(): NanoState;
  subscribe(listener: () => void): () => void;
  check(): Promise<NanoState>;
  diagnostics?(): { availability?: NanoAvailability; lastError?: NanoIssue };
  requestDownload(): Promise<void>;
}

import type { ConsentedText, DemoText } from "./brands";

type ReleasedRow<Text> = { readonly id: string; readonly text: Text };

export type AuditRelease = { readonly projectId: string } & (
  | { readonly dataClass: "REAL_CONSENTED"; readonly rows: readonly ReleasedRow<ConsentedText>[] }
  | { readonly dataClass: "DEMO"; readonly rows: readonly ReleasedRow<DemoText>[] }
);

export function auditPrompt({ rows }: AuditRelease): string {
  return JSON.stringify(rows.map(({ id, text }) => ({ id, text })));
}

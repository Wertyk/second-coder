import { applyCodebookEdit, newCodebook, validateCodebook } from "../../domain/codebook/editor";
import type { Codebook } from "../../domain/codebook/types";
import type { CodebookJsonDecoder } from "../ports/codebookJson";
import type { CodebookVersion, LocalDataPorts } from "../ports/repositories";
import type { HashPort } from "../ports/runtime";

export function makeVersion(projectId: string, book: Codebook, version: number, hash: string): CodebookVersion {
  return { id: `${projectId}:v${version}`, projectId, version, hash, json: { ...book, version, hash } };
}

export function editCodebook({ projects, codebooks, transaction, hash, codebookJson }: Pick<LocalDataPorts, "projects" | "codebooks" | "transaction"> & {
  hash: HashPort;
  codebookJson: CodebookJsonDecoder;
}) {
  async function persist(projectId: string, draft: Codebook, expectedHeadId: string | null, alwaysCreateVersion = false) {
    const issues = validateCodebook(draft);
    if (issues.length) return { ok: false, error: "invalid-codebook", issues } as const;
    // Compute before opening the database transaction so Web Crypto cannot suspend it.
    const digest = await hash.sha256(draft);
    return transaction.run(async () => {
      if (!await projects.get(projectId)) return { ok: false, error: "project-not-found" } as const;
      const current = await codebooks.head(projectId);
      if (!alwaysCreateVersion && current?.hash === digest) return { ok: true, changed: false, head: current } as const;
      if ((current?.id ?? null) !== expectedHeadId) return { ok: false, error: "stale-codebook" } as const;
      const head = makeVersion(projectId, draft, (current?.version ?? 0) + 1, digest);
      await codebooks.append(head);
      return { ok: true, changed: true, head } as const;
    });
  }

  return {
    newDraft: newCodebook,
    edit: applyCodebookEdit,
    validate: validateCodebook,
    async load(projectId: string) {
      return transaction.run(async () => ({
        head: await codebooks.head(projectId),
        history: await codebooks.history(projectId),
      }));
    },
    save: (projectId: string, draft: Codebook, expectedHeadId: string | null) => persist(projectId, draft, expectedHeadId),

    async importJson(projectId: string, text: string, expectedHeadId: string | null) {
      let document: unknown;
      try {
        document = JSON.parse(text.replace(/^\uFEFF/, ""));
      } catch {
        return { ok: false, error: "invalid-json" } as const;
      }
      const decoded = codebookJson.decode(document);
      if (!decoded.ok) return { ok: false, error: "invalid-format", issues: decoded.issues } as const;
      const book = decoded.value;
      return persist(projectId, {
        ...book, settings: book.settings ?? { excludeExamplesFromTeacher: true },
      }, expectedHeadId, true);
    },

    async copy(projectId: string, sourceId: string, expectedHeadId: string | null) {
      const source = sourceId === projectId ? null : await codebooks.head(sourceId);
      if (!source) return { ok: false, error: "source-unavailable" } as const;
      return persist(projectId, source.json, expectedHeadId, true);
    },

    async exportJson(projectId: string) {
      const head = await codebooks.head(projectId);
      if (!head) return null;
      return { filename: `codebook-v${head.version}.json`, content: JSON.stringify(head.json, null, 2) + "\n" };
    },
  };
}

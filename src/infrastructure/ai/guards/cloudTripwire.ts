import type { AuditRelease } from "../../../domain/privacy/auditRelease";
import type { RowRepository, ProjectRepository } from "../../../application/ports/repositories";
import { fingerprintCloudText, matchesCloudText } from "../../../domain/privacy/cloudText";

interface ScopedCloudFields {
  release: AuditRelease;
  fields: readonly string[];
}

export type CloudPayloadGuard = (fields: readonly string[], scoped?: ScopedCloudFields) => Promise<void>;

export class CloudTripwireError extends Error {
  readonly code = "real-text-in-cloud-prompt";

  constructor() {
    super("The cloud request matched text from a local survey row.");
  }
}

export function cloudTripwire(projects: ProjectRepository, rows: RowRepository): CloudPayloadGuard {
  const byProject = new Map<string, { count: number; index: Promise<ReturnType<typeof fingerprintCloudText>> }>();

  return async (fields, scoped) => {
    const release = scoped?.release;
    // Imports append immutable rows under a new project ID. A row-count change also invalidates the index.
    const realIds = new Set((await projects.list()).filter(project => project.kind === "REAL").map(project => project.id));
    let releasedIndex: ReturnType<typeof fingerprintCloudText> | undefined;
    if (release?.dataClass === "REAL_CONSENTED" && realIds.has(release.projectId)) {
      const entries = await rows.list(release.projectId);
      const allowed = new Map<string, string>(release.rows.map(row => [row.id, row.text]));
      const unconsented = entries.filter(row => allowed.get(row.id) !== row.text);
      if (entries.length - unconsented.length !== allowed.size) throw new CloudTripwireError();
      releasedIndex = fingerprintCloudText(unconsented.map(row => row.text));
    }
    for (const id of byProject.keys()) if (!realIds.has(id)) byProject.delete(id);
    const indexes = await Promise.all([...realIds].map(async id => {
      if (id === release?.projectId && releasedIndex) return releasedIndex;
      const count = await rows.count(id);
      const cached = byProject.get(id);
      if (cached?.count === count) return cached.index;
      const entry = { count, index: rows.list(id).then(entries => fingerprintCloudText(entries.map(row => row.text))) };
      byProject.set(id, entry);
      return entry.index.catch(error => {
        if (byProject.get(id) === entry) byProject.delete(id);
        throw error;
      });
    }));
    // The same project snapshot is used for strict fields and the audit's approved payload.
    const strictIndexes = release && releasedIndex
      ? [...indexes, fingerprintCloudText(release.rows.map(row => row.text))]
      : indexes;
    if (matchesCloudText(fields, strictIndexes) || (scoped && matchesCloudText(scoped.fields, indexes))) {
      throw new CloudTripwireError();
    }
  };
}

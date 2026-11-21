import { auditProjectLock } from "../ports/projectDeletion";
import { codeIds, CONFIDENCES } from "../../domain/codebook/types";
import { buildSystemPrompt } from "../../domain/compile/prompting/system";
import type { AuditRelease } from "../../domain/privacy/auditRelease";
import type { ConsentedText } from "../../domain/privacy/brands";
import type { BrowserLockPort, ConnectivityPort } from "../ports/browser";
import { CloudAccessRequiredError, type CloudAccess } from "../ports/cloudAccess";
import type { ConfigPort } from "../ports/config";
import type { ReliabilityAuditor, ReliabilityStore } from "../ports/reliability";
import type { DatasetRow, Project } from "../ports/repositories";
import type { ClockPort, IdPort } from "../ports/runtime";

export class ReliabilityError extends Error {}

export interface AuditConfirmation {
  consent: boolean;
  preview: readonly { readonly id: string; readonly text: string }[];
}

function releaseConsent({ id: projectId, kind }: Project, rows: readonly DatasetRow[]): AuditRelease {
  if (kind === "DEMO") {
    return Object.freeze({ projectId, dataClass: "DEMO", rows: Object.freeze(rows.map(row => {
      if (!row.synthetic) throw new ReliabilityError("The selected responses changed. Preview them again before sending.");
      return Object.freeze({ id: row.id, text: row.text });
    })) });
  }
  return Object.freeze({
    projectId, dataClass: "REAL_CONSENTED",
    rows: Object.freeze(rows.map(row => {
      if (row.synthetic) throw new ReliabilityError("The selected responses changed. Preview them again before sending.");
      return Object.freeze({ id: row.id, text: row.text as string as ConsentedText });
    })),
  });
}

export function requestAudit({ store, auditor, config, cloudAccess, ids, clock, lock, connectivity }: {
  store: ReliabilityStore;
  auditor: ReliabilityAuditor;
  config: ConfigPort;
  cloudAccess: CloudAccess;
  ids: IdPort;
  clock: ClockPort;
  lock: BrowserLockPort;
  connectivity: ConnectivityPort;
}) {
  return async (projectId: string, { consent, preview }: AuditConfirmation) => {
    if (!consent) throw new ReliabilityError("Confirm consent to send the displayed responses.");
    const selection = preview.map(row => ({ ...row }));
    const result = await lock.tryRun(auditProjectLock(projectId), async () => {
      if (!cloudAccess.hasCloudAccess()) throw new CloudAccessRequiredError();
      const settings = config.get();
      if (!settings.feature_auditor_enabled) throw new ReliabilityError("Cloud audit is disabled.");
      if (!connectivity.isOnline()) throw new ReliabilityError("Connect to the internet to run the cloud audit.");

      const { project, rows, sample, book } = await store.read(projectId);
      if (!project || !sample?.frozen || !book) throw new ReliabilityError("Submit the independent gold round before running an audit.");
      if (!selection.length || selection.length > settings.audit_max_sample ||
          new Set(selection.map(row => row.id)).size !== selection.length) {
        throw new ReliabilityError("Choose a valid audit sample.");
      }

      const members = new Set(sample.rowIds);
      const byId = new Map(rows.map(row => [row.id, row]));
      const approved = selection.map(({ id, text }) => {
        const row = byId.get(id);
        if (!members.has(id) || !row || row.text !== text) {
          throw new ReliabilityError("The selected responses changed. Preview them again before sending.");
        }
        return row;
      });
      const release = releaseConsent(project, approved);
      const id = ids.next();
      if (!cloudAccess.hasCloudAccess()) throw new CloudAccessRequiredError();
      await store.saveConsent({ id, projectId, rowIds: approved.map(row => row.id), grantedAt: clock.now() });
      const codes = codeIds(book.json);
      const { question, codes: definitions } = book.json;
      // The v0 renderer JSON-quotes these fields. Check the underlying strings as well.
      const codebookFields = [question, ...definitions.flatMap(code => code.examples.slice(0, 1).map(example => example.text))];
      const { model, items } = await auditor.code({
        release, codes, codebookFields, settings,
        async beforeAttempt() {
          if (!connectivity.isOnline()) throw new ReliabilityError("Connect to the internet to run the cloud audit.");
        },
        // Re-read the live switch at the SDK boundary: it may turn off while the request waits.
        featureEnabled: () => config.get().feature_auditor_enabled,
        systemPrompt: buildSystemPrompt(book.json, undefined, [], "audit"),
      });
      const returned = new Set(items.map(item => item.id));
      if (items.length !== approved.length || returned.size !== approved.length || approved.some(row => !returned.has(row.id)) ||
          items.some(item => !codes.includes(item.code) || !CONFIDENCES.includes(item.confidence))) {
        throw new ReliabilityError("The auditor returned an invalid response.");
      }
      await store.write(projectId, async (_state, writes) => {
        const createdAt = clock.now();
        await writes.addLabels(items.map(item => ({
          id: JSON.stringify([id, item.id, "auditor"]), rowId: item.id, codebookHash: book.hash, code: item.code,
          coder: "auditor", confidence: item.confidence, inferenceSource: "in_cloud", model, auditId: id, createdAt,
        })));
      });
    });
    if (!result.acquired) throw new ReliabilityError("An audit is already running for this project.");
  };
}

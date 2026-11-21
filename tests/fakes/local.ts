import type { DeviceModelPort, NanoState } from "../../src/application/ports/deviceModel";
import type { LedgerPort } from "../../src/application/ports/ledger";
import type { CodebookVersion, DatasetRow, LocalDataPorts, Project } from "../../src/application/ports/repositories";
import type { HashPort, IdPort } from "../../src/application/ports/runtime";
import { codebookHash } from "../../src/domain/codebook/hash";
import { reconciledLedgerFields, type LedgerEntry } from "../../src/domain/ledger/ledger";
import { inProcessLocks } from "../../src/infrastructure/browser/webLocks";

export function fakeData(): LocalDataPorts & { ids: IdPort; hash: HashPort; lock: BrowserLockPort } {
  let nextId = 0;
  const projects = new Map<string, Project>();
  const rows: DatasetRow[] = [];
  const versions: CodebookVersion[] = [];
  return {
    lock: inProcessLocks(),
    ids: { next: () => `project-${++nextId}` },
    hash: { sha256: book => codebookHash(book, crypto.subtle) },
    transaction: { run: async operation => operation() },
    projects: {
      async add(project) { projects.set(project.id, structuredClone(project)); },
      async get(id) { return structuredClone(projects.get(id)); },
      async list() { return structuredClone([...projects.values()]); },
    },
    rows: {
      async addMany(values) { rows.push(...structuredClone(values)); },
      async list(projectId) { return structuredClone(rows.filter(row => row.projectId === projectId)); },
      async count(projectId) { return rows.filter(row => row.projectId === projectId).length; },
    },
    codebooks: {
      async head(projectId) { return structuredClone(versions.find(version => version.id === projects.get(projectId)?.activeCodebookId) ?? null); },
      async history(projectId) { return structuredClone(versions.filter(version => version.projectId === projectId).reverse()); },
      async append(version) {
        versions.push(structuredClone(version));
        const project = projects.get(version.projectId);
        if (!project) throw new Error("Project missing.");
        project.activeCodebookId = version.id;
      },
    },
  };
}

export function fakeLedger(initial: LedgerEntry[] = []): LedgerPort {
  const entries = [...initial];
  const listeners = new Set<(items: LedgerEntry[]) => void>();
  let nextId = Math.max(0, ...entries.map(entry => entry.id));
  const notify = () => { for (const listener of listeners) listener([...entries]); };
  return {
    async list() { return [...entries]; },
    async begin(record) {
      const id = ++nextId;
      entries.push({ ...record, id, status: "pending", inferenceSource: null, latencyMs: 0, attempts: 0 });
      notify();
      return id;
    },
    async recordDispatch(id, attempts, model) {
      const index = entries.findIndex(item => item.id === id && item.status === "pending");
      if (index === -1) return;
      entries[index] = { ...entries[index], attempts, ...(model !== undefined && { model }) };
      notify();
    },
    async finish(id, patch) {
      const index = entries.findIndex(entry => entry.id === id && entry.status === "pending");
      if (index === -1) throw new Error("The ledger entry is no longer pending.");
      entries[index] = { ...entries[index], ...patch };
      notify();
    },
    async reconcile(id, patch) {
      const index = entries.findIndex(entry => entry.id === id && entry.awaitingSource === true);
      if (index === -1) throw new Error("The ledger entry is no longer awaiting a source.");
      entries[index] = { ...entries[index], ...reconciledLedgerFields(entries[index], patch) };
      notify();
    },
    async append(record) {
      entries.push({ ...record, id: ++nextId });
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      listener([...entries]);
      return () => { listeners.delete(listener); };
    },
  };
}

export function fakeDevice(initial: NanoState): DeviceModelPort {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    state: () => state,
    check: async () => state,
    async requestDownload() {
      state = { kind: "downloading", progress: 0 };
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
import type { BrowserLockPort } from "../../src/application/ports/browser";

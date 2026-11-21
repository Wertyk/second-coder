import { version as appVersion } from "../../package.json";
import { exportResults } from "../application/usecases/exportResults";
import { generateMethods } from "../application/usecases/generateMethods";
import { reportEnvironment } from "../infrastructure/browser/reportEnvironment";
import { loadRecordedPreflight } from "../infrastructure/io/recordedPreflight";
import { deleteProject } from "../application/usecases/deleteProject";
import { dexieProjectDeletion } from "../infrastructure/persistence/dexie/projectDeletion";
import { reliability } from "../application/usecases/reliability";
import { requestAudit } from "../application/usecases/requestAudit";
import { dexieReliability } from "../infrastructure/persistence/dexie/reliability";
import type { CloudFailures } from "../application/ports/diagnostics";
import { diagnosticSnapshot } from "../infrastructure/browser/diagnosticSnapshot";
import { appCheckDiagnostics } from "../infrastructure/firebase/appCheckDiagnostics";
import { createCloudCircuit } from "../infrastructure/ai/cloudCircuit";
import type { ConnectivityPort } from "../application/ports/browser";
import { compileCodebook } from "../application/usecases/compileCodebook";
import { createAppRuntime } from "../application/usecases/appRuntime";
import type { AppServices } from "../application/services";
import { editCodebook } from "../application/usecases/editCodebook";
import { getLedgerSummary } from "../application/usecases/getLedgerSummary";
import { importDataset } from "../application/usecases/importDataset";
import { listProjects } from "../application/usecases/listProjects";
import { loadDemoDataset } from "../application/usecases/loadDemoDataset";
import { runCodingJob } from "../application/usecases/runCodingJob";
import { prepareDeviceModel } from "../application/usecases/prepareDeviceModel";
import { codebookHash } from "../domain/codebook/hash";
import { cloudRateLimiter } from "../infrastructure/ai/rateLimiter";
import { nanoMachine } from "../infrastructure/ai/device/nanoMachine";
import { cloudTripwire } from "../infrastructure/ai/guards/cloudTripwire";
import type { InferenceAudit } from "../infrastructure/ai/invoke";
import { firestoreDocumentWriter } from "../infrastructure/firebase/firestore/client";
import { firestorePreflight } from "../infrastructure/firebase/firestore/preflightStores";
import { createPreflightSync } from "../infrastructure/firebase/firestore/preflightSync";
import { createRemoteConfigPort } from "../infrastructure/firebase/remoteConfig";
import { JudgeAuthError, type JudgeAuthPort } from "../application/ports/auth";
import { createCloudAccess } from "../application/usecases/cloudAccess";
import { codebookJson } from "../infrastructure/io/codebookJson";
import { browserFileSink } from "../infrastructure/io/browserFileSink";
import { demoFiles, loadDemoGold } from "../infrastructure/io/demoFiles";
import { papaparseCsv } from "../infrastructure/io/papaparseCsv";
import { webLocks } from "../infrastructure/browser/webLocks";
import { dexieCloudWait } from "../infrastructure/persistence/dexie/cloudWait";
import { dexieCodingRuns } from "../infrastructure/persistence/dexie/codingRuns";
import { LocalDatabase } from "../infrastructure/persistence/dexie/db";
import { dexiePreflight, dexiePreflightQueue } from "../infrastructure/persistence/dexie/preflight";
import { dexieRepositories } from "../infrastructure/persistence/dexie/repositories";

const getFirebaseApp = async () => (await import("../infrastructure/firebase/app")).getFirebaseApp();
const config = createRemoteConfigPort(getFirebaseApp);
const db = new LocalDatabase(undefined, config.get);
const repositories = dexieRepositories(db);
const ids = { next: () => crypto.randomUUID() };
const hash = { sha256: (book: Parameters<typeof codebookHash>[0]) => codebookHash(book, crypto.subtle) };
const ports = { ...repositories, ids, hash, csv: papaparseCsv };

const connectivity: ConnectivityPort = {
  isOnline: () => navigator.onLine,
  subscribe(listener) {
    window.addEventListener("online", listener);
    window.addEventListener("offline", listener);
    return () => {
      window.removeEventListener("online", listener);
      window.removeEventListener("offline", listener);
    };
  },
};
let authClient: JudgeAuthPort | undefined;
async function loadAuth() {
  if (authClient) return authClient;
  const [{ createAnonymousAuthPort }, firebase] = await Promise.all([import("../infrastructure/firebase/auth"), getFirebaseApp()]);
  return authClient ??= createAnonymousAuthPort(firebase);
}

const auth: JudgeAuthPort = {
  ensureSignedIn: async () => (await loadAuth()).ensureSignedIn(),
  currentUid: () => authClient?.currentUid() ?? null,
  currentAccount: () => authClient?.currentAccount() ?? null,
  async signInAsJudge(email, password) {
    const client = await loadAuth().catch(() => { throw new JudgeAuthError("unavailable"); });
    await client.signInAsJudge(email, password);
  },
  signOutToAnonymous: async () => (await loadAuth()).signOutToAnonymous(),
  onChange(callback) {
    let active = true;
    let unsubscribe: (() => void) | undefined;
    void loadAuth().then(client => {
      if (active) unsubscribe = client.onChange(callback);
    }).catch(() => {});
    return () => { active = false; unsubscribe?.(); };
  },
};
const cloudAccess = createCloudAccess(auth, config);
export const cloudWait = dexieCloudWait(db, connectivity);

const clock = { now: () => Date.now() };
const nano = prepareDeviceModel(nanoMachine());
const assertCloudSafe = cloudTripwire(ports.projects, ports.rows);

const cloudFailures = diagnosticSnapshot<CloudFailures>({ recent: [], lastByModel: new Map() });
const circuit = createCloudCircuit(clock);

export const inferenceAudit: InferenceAudit = {
  ledger: ports.ledger,
  lock: webLocks,
  clock,
  connectivity,
  assertCloudSafe,
  cloudAccessAllowed: cloudAccess.hasCloudAccess,
  recordCloudFailure(failure) {
    const { recent, lastByModel } = cloudFailures.state();
    cloudFailures.publish({ recent: [...recent, failure].slice(-200), lastByModel: new Map(lastByModel).set(failure.model, failure) });
  },
  acquireCloudPermit: cloudRateLimiter(() => config.get().cloud_max_rpm, clock),
};

let models: Promise<ReturnType<typeof import("./inference")["createInferenceAdapters"]>> | undefined;
const inference = () => models ??= import("./inference").then(({ createInferenceAdapters }) =>
  createInferenceAdapters(config, inferenceAudit, circuit)).catch(error => {
  models = undefined;
  throw error;
});

const remotePreflight = firestorePreflight(firestoreDocumentWriter(getFirebaseApp), auth, assertCloudSafe, cloudAccess);
export const preflightSync = createPreflightSync(dexiePreflightQueue(db), remotePreflight, connectivity, cloudAccess);

const reliabilityStore = dexieReliability(db);
const preflightStore = dexiePreflight(db, preflightSync.kick);

export const appServices: AppServices = {
  config,
  auth,
  cloudAccess,
  diagnostics: {
    appCheck: appCheckDiagnostics,
    cloudFailures,
    modelCircuits: circuit,
  },
  runtime: createAppRuntime({ config, auth, connectivity }),
  fileSink: browserFileSink,
  connectivity,
  datasets: importDataset({ ...ports, lock: webLocks }),
  demo: loadDemoDataset({ ...ports, demo: demoFiles }),
  projects: listProjects(ports.projects, ports.rows),
  deleteProject: deleteProject({ store: dexieProjectDeletion(db), lock: webLocks, clock, auth, kick: preflightSync.kick }),
  codebook: editCodebook({ ...ports, codebookJson }),
  nano,
  preflight: compileCodebook({
    ...preflightStore,
    localCoder: { code: async (...args) => (await inference()).localCoder.code(...args) },
    demoCoder: { code: async (...args) => (await inference()).demoCoder.code(...args) },
    teacher: {
      generate: async (...args) => (await inference()).teacher.generate(...args),
      rewrite: async (...args) => (await inference()).teacher.rewrite(...args),
      circuit: {
        openUntil: () => circuit.openUntil(config.get().teacher_model),
        subscribe(listener) {
          const stopCircuit = circuit.subscribe(listener);
          const stopConfig = config.subscribe(listener);
          return () => { stopCircuit(); stopConfig(); };
        },
      },
    },
    codebooks: ports.codebooks,
    device: nano, config, cloudAccess, clock, ids, connectivity, lock: webLocks,
  }),
  coding: runCodingJob({ store: dexieCodingRuns(db), models: async () => (await inference()).coding, lock: webLocks, connectivity, device: nano, config, cloudAccess, clock, cloudQueue: cloudWait }),
  reliability: reliability({
    store: reliabilityStore, clock, config, device: nano, demo: { loadGold: loadDemoGold }, csv: papaparseCsv,
    newSeed: () => crypto.getRandomValues(new Uint32Array(1))[0],
  }),
  requestAudit: requestAudit({ store: reliabilityStore, auditor: { code: async request => (await inference()).auditor.code(request) }, config, cloudAccess, ids, clock, lock: webLocks, connectivity }),
  ledger: getLedgerSummary(ports.ledger),
  results: exportResults({ store: reliabilityStore, ledger: ports.ledger, clock, sink: browserFileSink, appVersion, environment: reportEnvironment }),
  methods: generateMethods({ store: reliabilityStore, ledger: ports.ledger, config, cloudAccess, writer: { polish: async request => (await inference()).writer.polish(request) },
    appVersion, chromeMajor: () => reportEnvironment().chromeMajor }),
  recordedPreflight: { load: loadRecordedPreflight, useRecorded: preflightStore.useRecorded },
  cloudSync: preflightSync,
};

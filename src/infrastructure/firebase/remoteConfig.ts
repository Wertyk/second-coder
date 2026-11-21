import type { FirebaseApp } from "firebase/app";
import type { RemoteConfig } from "firebase/remote-config";
import {
  defaults,
  parseConfig,
  type AppConfig,
  type ConfigInitialization,
  type ConfigInput,
  type ConfigPort,
} from "../../application/ports/config";

type Sdk = typeof import("firebase/remote-config");
type RemoteConfigSdk = Pick<Sdk, "getRemoteConfig" | "ensureInitialized" | "fetchAndActivate" | "getValue"> &
  Partial<Pick<Sdk, "onConfigUpdate" | "activate">>;
const timeoutMillis = 3_000;
const maxInitBackoffMillis = 30_000;
type Source = ConfigInitialization["source"];
type Snapshot = { source: Source; values: ConfigInput };
type Client = { sdk: RemoteConfigSdk; remoteConfig: RemoteConfig };
type FetchOutcome = Omit<NonNullable<ConfigInitialization["fetch"]>, "usingDefaults">;
type Realtime = NonNullable<ConfigInitialization["realtime"]>;
type ApplyOptions = {
  warning?: string;
  realtime?: Realtime;
  activatedConfig?: RemoteConfig;
  cacheErrorCode?: ConfigInitialization["cacheErrorCode"];
};
const configKeys = Object.keys(defaults) as (keyof AppConfig)[];
const invalidBackups = new Set<string>();

/** Kill switches stay off and the sign-in requirement stays on until configuration is confirmed. */
function withFeaturesDisabled(values: AppConfig): AppConfig {
  return Object.fromEntries(Object.entries(values)
    .map(([key, value]) => [key, key === "feature_cloud_requires_sign_in" || (!key.startsWith("feature_") && value)])) as AppConfig;
}
const safeErrorClasses = new Set([
  "fetch-client-network", "fetch-client-parse", "fetch-status", "fetch-throttle", "fetch-timeout",
  "storage-open", "storage-get", "storage-set", "storage-delete",
]);

function failedFetch(error: unknown): FetchOutcome {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  const errorClass = typeof code === "string" && code.startsWith("remoteconfig/") ? code.slice("remoteconfig/".length) : "";
  return { status: "failed", at: Date.now(), errorCode: `remote-config/${safeErrorClasses.has(errorClass) ? errorClass : "failed"}` };
}

function backupKey({ name, options }: FirebaseApp): string {
  return `second-coder:remote-config:v2:${JSON.stringify([options.projectId, options.appId, name])}`;
}

function readBackup(app: FirebaseApp, fetchedAt: number): Snapshot | undefined {
  try {
    const key = backupKey(app);
    if (!(fetchedAt > 0) || invalidBackups.has(key)) return;
    const raw = globalThis.localStorage?.getItem(key);
    if (raw == null) return;
    const record: unknown = JSON.parse(raw);
    if (!record || typeof record !== "object" || !("fetchedAt" in record) || record.fetchedAt !== fetchedAt ||
        !("values" in record)) return;
    const { values } = record;
    if (typeof values !== "object" || values === null || Array.isArray(values)) return;
    const keys = Object.keys(values);
    if (keys.some(key => !Object.hasOwn(defaults, key)) || parseConfig(values).warnings.length) return;
    return { source: keys.length ? "cached" : "default", values };
  } catch {
    // This copy is optional when storage is blocked.
  }
}

function saveBackup({ app, fetchTimeMillis: fetchedAt }: RemoteConfig, values: ConfigInput) {
  const key = backupKey(app);
  try {
    globalThis.localStorage?.setItem(key, fetchedAt > 0 ? JSON.stringify({ fetchedAt, values }) : "null");
    invalidBackups.delete(key);
  } catch {
    invalidBackups.add(key);
    try {
      globalThis.localStorage?.removeItem(key);
    } catch {
      try {
        globalThis.localStorage?.setItem(key, "null");
      } catch {
        // The in-memory guard and fetch timestamp still protect recovery.
      }
    }
  }
}

export function createRemoteConfigPort(app: FirebaseApp | (() => FirebaseApp | Promise<FirebaseApp>), adapter?: RemoteConfigSdk)
: ConfigPort & Required<Pick<ConfigPort, "subscribe">> {
  // Fail closed: no feature is enabled until a configuration snapshot is confirmed.
  let config: AppConfig = Object.freeze(withFeaturesDisabled(defaults));
  let confirmed = false;
  let configWarnings: string[] = [];
  let status: ConfigInitialization | undefined;
  let initialization: Promise<ConfigInitialization> | undefined;
  const listeners = new Set<(status: ConfigInitialization) => void>();

  function publish(next: ConfigInitialization) {
    status = next;
    for (const listener of listeners) listener(next);
    return next;
  }

  function readSnapshot({ sdk, remoteConfig }: Client, source: "remote" | "cached"): Snapshot {
    const values: ConfigInput = {};
    for (const key of configKeys) {
      const value = sdk.getValue(remoteConfig, key);
      if (value.getSource() === "remote") values[key] = value.asString();
    }
    return { values, source: Object.keys(values).length > 0 ? source : "default" };
  }

  function apply(snapshot: Snapshot, fetch: FetchOutcome, {
    warning, realtime = status?.realtime ?? { status: "connecting" }, activatedConfig, cacheErrorCode,
  }: ApplyOptions = {}) {
    const parsed = parseConfig(snapshot.values, status ? config : undefined);
    // A snapshot is confirmed when its values come from the SDK cache, a validated copy or the server,
    // or when a successful fetch shows the template sets nothing. Until then every kill switch stays off.
    confirmed = !cacheErrorCode && (snapshot.source !== "default" || fetch.status === "ok");
    config = Object.freeze(confirmed ? parsed.config : withFeaturesDisabled(parsed.config));
    configWarnings = parsed.warnings;
    const activeValues: ConfigInput = {};
    for (const key of configKeys) {
      if (!Object.hasOwn(snapshot.values, key)) continue;
      if (config[key] === defaults[key] && parsed.warnings.some(message => message.startsWith(`${key} `))) continue;
      activeValues[key] = config[key];
    }
    if (activatedConfig) saveBackup(activatedConfig, activeValues);
    return publish({
      source: snapshot.source, realtime,
      ...(cacheErrorCode && { cacheErrorCode }),
      fetch: { ...fetch, usingDefaults: Object.keys(activeValues).length < configKeys.length },
      warnings: [...(warning ? [warning] : []), ...parsed.warnings],
    });
  }

  function subscribeToUpdates(client: Client) {
    const { sdk, remoteConfig } = client;
    const interval = remoteConfig.settings.minimumFetchIntervalMillis;
    let polling = false;
    let unsubscribe: (() => void) | undefined;
    let activation = Promise.resolve();

    function realtime(next: NonNullable<ConfigInitialization["realtime"]>) {
      if (status) publish({ ...status, realtime: { ...status.realtime, ...next } });
    }

    function activateSnapshot() {
      apply(readSnapshot(client, "remote"), {
        status: "ok", at: remoteConfig.fetchTimeMillis > 0 ? remoteConfig.fetchTimeMillis : Date.now(),
      }, { activatedConfig: remoteConfig });
    }

    function reportPoll(fetch: FetchOutcome, changed = false) {
      if (changed) {
        apply(readSnapshot(client, "remote"), fetch, {
          realtime: { status: "fallback-polling", lastUpdateAt: fetch.at }, activatedConfig: remoteConfig,
        });
      } else if (fetch.status === "ok" && !confirmed && !status?.cacheErrorCode) {
        // A successful unchanged poll confirms the active template, including an empty one. Unreadable active
        // values (cacheErrorCode) stay unconfirmed so the switches remain off.
        apply(readSnapshot(client, "cached"), fetch, { realtime: { status: "fallback-polling" } });
      } else if (status?.fetch) {
        publish({ ...status, fetch: { ...fetch, usingDefaults: status.fetch.usingDefaults }, warnings: configWarnings });
      }
    }

    function fallback() {
      if (polling) return;
      polling = true;
      unsubscribe?.();
      // Use the existing minimum fetch interval even if the stream repeatedly fails.
      const poll = async () => {
        try {
          const changed = await sdk.fetchAndActivate(remoteConfig);
          reportPoll({ status: "ok", at: Date.now() }, changed);
        } catch (error) {
          reportPoll(failedFetch(error));
        } finally {
          setTimeout(() => void poll(), interval);
        }
      };
      setTimeout(() => void poll(), interval);
      realtime({ status: "fallback-polling" });
    }

    if (!sdk.onConfigUpdate || !sdk.activate || typeof ReadableStream === "undefined") {
      fallback();
      return;
    }
    try {
      const activate = sdk.activate;
      realtime({ status: "connecting" });
      unsubscribe = sdk.onConfigUpdate(remoteConfig, {
        next() {
          activation = activation.then(async () => {
            if (polling) return;
            const changed = await activate(remoteConfig);
            if (polling) return;
            if (changed) activateSnapshot();
            realtime({ status: "connected", ...(changed && { lastUpdateAt: Date.now() }) });
          }).catch(fallback);
        },
        error: fallback, complete: fallback,
      });
      if (polling) unsubscribe();
    } catch {
      fallback();
    }
  }

  async function initialize(): Promise<ConfigInitialization> {
    let snapshot: Snapshot = { source: "default", values: {} };
    let hydrationFetchTime = -1;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function connect(backoff: number, recoveryClient?: Client): Promise<ConfigInitialization> {
      let client = recoveryClient;
      function retry(error: unknown, warning: string, cacheErrorCode?: ConfigInitialization["cacheErrorCode"]) {
        setTimeout(() => void connect(Math.min(backoff * 2, maxInitBackoffMillis), client), backoff);
        return apply(snapshot, failedFetch(error), { warning, cacheErrorCode });
      }
      try {
        if (!client) {
          const [sdk, firebase] = await Promise.all([adapter ?? import("firebase/remote-config"),
            typeof app === "function" ? Promise.resolve().then(app) : app]);
          const remoteConfig = sdk.getRemoteConfig(firebase);
          remoteConfig.defaultConfig = { ...defaults };
          remoteConfig.settings.minimumFetchIntervalMillis = import.meta.env.DEV ? 10_000 : 3_600_000;
          remoteConfig.settings.fetchTimeoutMillis = timeoutMillis;
          client = { sdk, remoteConfig };
          await sdk.ensureInitialized(remoteConfig);
          snapshot = readSnapshot(client, "cached");
        }
      } catch (error) {
        let cacheErrorCode: ConfigInitialization["cacheErrorCode"];
        if (client) {
          hydrationFetchTime = client.remoteConfig.fetchTimeMillis;
          const backup = readBackup(client.remoteConfig.app, hydrationFetchTime);
          if (backup) snapshot = backup;
          else cacheErrorCode = "remote-config/cache-unavailable";
        }
        return retry(error, "Remote Config could not be initialized.", cacheErrorCode);
      }

      const { sdk, remoteConfig } = client;
      let activatedConfig = recoveryClient ? undefined : remoteConfig;
      let cacheErrorCode: ConfigInitialization["cacheErrorCode"];
      let fetch: FetchOutcome;
      let warning: string | undefined;
      try {
        // The SDK memoizes cache hydration, including rejection. This path uses fresh storage operations.
        const changed = await sdk.fetchAndActivate(remoteConfig);
        if (changed) {
          snapshot = readSnapshot(client, "remote");
          activatedConfig = remoteConfig;
        } else if (recoveryClient) {
          // A matching ETag is a no-op in the SDK, even if its active config never loaded.
          const cached = readSnapshot(client, "cached");
          const restored = cached.source === "cached" ? cached : readBackup(remoteConfig.app, hydrationFetchTime);
          snapshot = restored ?? cached;
          if (!restored) cacheErrorCode = "remote-config/cache-unavailable";
        }
        fetch = { status: "ok", at: remoteConfig.fetchTimeMillis > 0 ? remoteConfig.fetchTimeMillis : Date.now() };
      } catch (error) {
        warning = "Remote Config could not be fetched.";
        if (recoveryClient) return retry(error, warning, status?.cacheErrorCode);
        fetch = failedFetch(error);
      }
      const initial = apply(snapshot, fetch, { warning, activatedConfig, cacheErrorCode });
      subscribeToUpdates(client);
      return status ?? initial;
    }

    const deadline = new Promise<ConfigInitialization>(resolve => {
      timer = setTimeout(() => resolve(apply(snapshot, { status: "timeout", at: Date.now() },
        { warning: "Remote Config timed out after 3 seconds." })), timeoutMillis);
    });

    try {
      // The deadline bounds the first snapshot. The connection still publishes any later results.
      return await Promise.race([connect(1_000), deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    init: () => (initialization ??= initialize()),
    get: () => config,
    subscribe(listener) {
      listeners.add(listener);
      if (status) listener(status);
      return () => { listeners.delete(listener); };
    },
  };
}

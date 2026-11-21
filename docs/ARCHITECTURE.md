# Architecture

Second Coder runs as a static React application. Vite builds the page, lazy workspace routes, a CSV worker and the offline shell. Dexie stores projects and survey responses in browser IndexedDB. Production inference uses the Firebase AI Logic Web SDK.

```mermaid
flowchart TB
    M["main · composition root"] --> P["presentation · React routes and view models"]
    M --> A["application · use cases and ports"]
    M --> I["infrastructure · implements ports"]
    P --> A
    P -. display types .-> D["domain · pure policies and values"]
    A --> D
    I --> A
    I --> D
    I --> L["IndexedDB · Web Locks · Chrome"]
    I --> F["Firebase AI Logic · Auth · App Check · Firestore · Remote Config"]
```

| Layer | Allowed dependencies and responsibilities |
| --- | --- |
| `src/domain` | Domain only. Owns routing, codebooks, prompt recipes, confidence calibration and κ. Callers supply time, randomness and cryptography. |
| `src/application` | Domain and application. Use cases orchestrate operations through typed ports. |
| `src/infrastructure` | Domain, application ports, infrastructure and adapter SDKs. Firebase stays here, with `firebase/ai` confined to the AI adapter directory. Dexie lives under persistence and Papa Parse under I/O. |
| `src/presentation` | Presentation, application, domain display types and React UI libraries. Local UI state lives here. |
| `src/main` | Wires the production layers together. A single lazy route loads development tooling behind `import.meta.env.DEV`. |
| `src/dev` | All layers. Contains the spike and fictional dataset generator. |

The composition root builds browser and Firebase adapters in [container.ts](../src/main/container.ts) and binds the inference ports in [inference.ts](../src/main/inference.ts). `pnpm lint` enforces dependency direction using [dependency-cruiser](../.dependency-cruiser.cjs). [Architecture tests](../tests/arch/boundaries.test.ts) also enforce the AI SDK boundary and the REAL brand entry point.

## Architecture decisions

### Firebase provides the backend

Hosting serves the SPA. Firebase Auth starts an anonymous session and scopes Firestore access to the active account UID. Firestore keeps immutable prompt versions, synthetic sets and pre-flight reports. Remote Config supplies clamped settings with local defaults. App Check attests web clients. AI Logic supplies cloud and on-device inference from the same SDK. Survey rows, row labels and coding cursors live in IndexedDB. A service worker caches the shell and lazy route assets for offline reload. [Composition root](../src/main/container.ts) · [Pre-flight storage](PREFLIGHT_STORAGE.md)

### Judge sign-in protects the shared quota

`CloudAccess` grants access to non-anonymous Firebase users while `feature_cloud_requires_sign_in` is true. The requirement defaults to true and stays true while configuration is unconfirmed. The auditor and writer kill switches default off in that state. An owner can set the requirement to false in a confirmed Remote Config template to allow guests.

Pre-flight, consented audit, draft generation, and fictional cloud coding check access in their use cases. Guest demo coding uses the guarded `ONLY_ON_DEVICE` route when Nano is ready. The dispatcher checks live access immediately before each cloud-capable SDK invocation and records an undispatched denial as `blocked` with `cloud-sign-in-required`. Firestore sync of cloud pre-flight artifacts waits for access, and manual retries require it. Recorded calibration creates no sync job. Firestore still authorizes operations by UID. AI Logic does not check Firebase Auth. The client gate protects quota in the app, and App Check provides service-side attestation. [Cloud access policy](../src/application/usecases/cloudAccess.ts) · [Dispatcher](../src/infrastructure/ai/invoke.ts) · [Firestore sync](../src/infrastructure/firebase/firestore/preflightSync.ts)

### One private dispatcher owns the ledger

The adapter ports supply a role, a data class, a target and the expected output. The dispatcher checks the route, persists pending metadata, records attempts, verifies the observed inference source and validates structured responses against the dispatched schema. Re-asks for invalid output use a new `/retry` entry. Recovering rows from an invalid batch leaves the batch ledger status `invalid`. [Dispatcher](../src/infrastructure/ai/invoke.ts) · [Ledger](../src/domain/ledger/ledger.ts)

### Cloud retry hints open the circuit

The teacher, auditor, demo stand-in and Methods writer each try an ordered list of up to three cloud models. The judging defaults are `gemini-3.5-flash-lite`, `gemini-4-hydrogen` and `gemini-3.8-flash`, in that order. The writer and demo each have their own primary key and share `teacher_fallback_model`. All four roles share `cloud_last_resort_model`. Duplicate IDs collapse in order. A model's cooldown follows the ID across roles and live config changes in the same tab. The recorded run used `gemini-4-hydrogen` as its teacher.

Each model gets up to four attempts, a 120-second transport deadline per attempt and up to three retry sleeps of at most 30 seconds. A server hint above 30 seconds or above the prompt's remaining active budget moves directly to the next model. Each degraded model stays open for the longer of its configured cooldown and the server hint, capped at 24 hours. The dispatcher skips open models and permits one half-open probe per model after cooldown. When the chain is exhausted by quota, the error reports the earliest retry time. A hybrid prompt can still use the guarded Nano route when every cloud model is skipped.

The upper bound for a logical prompt is `3 × (4 × 120 s + 3 × 30 s) = 28 minutes 30 seconds` of active time. Rate permits, dispatch, device waits and retry sleeps share that budget. Offline reconnect and user pauses can extend elapsed time separately. Firestore sync uses its own scheduled backoff. The ledger keeps one entry for the prompt across all attempts and records the last model that dispatched and its outcome. The caller receives the error that ended the logical call. [Retry policy](../src/infrastructure/ai/retry.ts) · [Dispatcher budget](../src/infrastructure/ai/invoke.ts) · [Circuit policy](../src/infrastructure/ai/cloudCircuit.ts)

### Remote Config updates apply at prompt boundaries

Startup waits up to three seconds for Remote Config and uses cached values where available. The client continues initializing and fetching in the background. Initialization failures retry from one second with backoff capped at 30 seconds. After a cache-read failure, recovery uses `fetchAndActivate`, which opens new storage transactions independently of the SDK's memoized initialization. The Firebase Web SDK's `onConfigUpdate` observer activates subsequent templates and publishes parsed snapshots to `ConfigPort` subscribers. Invalid overrides keep their previous values, and numeric limits still use the existing clamps. Diagnostics shows **Connecting** until the app observes a realtime update, then **Connected** with the last activation time. If the stream is unsupported or fails, Diagnostics shows **Fallback polling** once a poll is scheduled at the existing interval of one hour in production or ten seconds in development. Every completed poll reports its outcome separately from the last template activation time. Each new prompt snapshots its ordered chain before dispatch. [Remote Config adapter](../src/infrastructure/firebase/remoteConfig.ts) · [Firebase realtime behavior](https://firebase.google.com/docs/remote-config/web/real-time)

The SDK can report an unchanged template after cache hydration fails because a matching ETag skips activation. Second Coder keeps a versioned `localStorage` copy of the validated active overrides scoped to the Firebase app. Recovery revalidates the copy and checks its timestamp against the SDK's last fetch time from hydration. A failed replacement removes or invalidates the previous copy. If recovery cannot verify a copy, Diagnostics reports that defaults are in use with `remote-config/cache-unavailable`. The cloud auditor and Methods draft writer stay off from the first read until a configuration snapshot is confirmed by the SDK cache, a validated copy or a successful fetch. The separate sign-in requirement stays on during that period. This covers a slow startup, a failed client load and an unverifiable cache alike. A successful unchanged poll confirms the active template, including an empty one. The cloud dispatcher re-reads the live switch at the SDK boundary of every attempt, so a request that queued before a switch turned off is never sent.

Kill switches are operational controls, not a security boundary. No privacy guarantee depends on them: the auditor only ever receives rows released by an explicit per-audit consent, and the writer only ever receives aggregate text. They are consistent within one configuration update per tab. Known limitations, accepted by the owner on 2026-11-20:
- **Cross-tab propagation.** When one tab activates a new template, another open tab follows on its own realtime notification or its next poll. Until that tab confirms the new snapshot, it can still start a feature that the new template turns off.
- **Partial storage failures.** If the SDK persists a new template only partially and a later load fails to read the active cache, the local copy can briefly restore the previous settings until the next successful fetch.
- **Validation warnings.** After recovery from a validated copy, warnings about invalid values in the original template may not be shown. The effective settings are correct.
- **Report evidence.** After a resumed pre-flight, the exported report can omit a generation request that exhausted every model. The ledger keeps it, and the exact Methods names only the configured chain. Recovery preserves effective settings from a valid copy. Validation warnings shown for the original template may disappear because the copy stores validated values. [Recovery adapter](../src/infrastructure/firebase/remoteConfig.ts)

### Cloud payloads get a second check

A span-aware tripwire checks cloud inference prompts, system prompts and serialized response schemas at SDK entry. The Firestore writer applies the same matcher to outgoing string values, including decoded JSON fields. The guard can catch accidental verbatim copies in data with otherwise cloud-safe types. [Privacy policy](PRIVACY.md#cloud-tripwire)

### Web Locks coordinate tabs

The final tripwire check through SDK invocation takes a shared `real-data` lock via `run`. A REAL import takes that lock exclusively via `run` while committing its text. Cross-tab coordination requires browser Web Locks, available in all supported Chrome versions. Without the API, `run` coordinates within a single tab. A separate device queue serializes Nano calls. Project locks coordinate coding, pre-flight and audit with deletion. The coding run and other operations that use `tryRun` fail closed when Web Locks are unavailable. [Web Locks adapter](../src/infrastructure/browser/webLocks.ts) · [REAL import](../src/application/usecases/importDataset.ts)

### Stress testing and selective coding followed the spike

Two early prompt rewrites failed to improve the strong baseline. The app now targets confusing boundaries and OTHER cases. Cloud generation uses separate train and validation requests with temporary spec IDs. The rewrite uses train errors and weak codes, with a single previous rejection bit from validation. Local evaluation selects a version and calibrates the confidence threshold per level. The review queue handles suggestions below that threshold. [Spike results](SPIKE_NOTES.md) · [Compile use case](../src/application/usecases/compileCodebook.ts)

### Methods disclosures are locked

**Copy Methods** always copies the deterministic paragraph. The teacher-model field in the doc-2 §5 Methods policy describes the chain configured at the start of pre-flight and lists the configured models seen during the run if that chain changed. Recorded calibration uses its historical configured teacher. The exported pre-flight report and ledger retain dispatch evidence. Source and audit disclosures, reference provenance and limitations render verbatim. The writer sees only the descriptive aggregate portion. Its optional draft undergoes content checks and appears with a word-level diff and a separate copy action. The exact template is the only verified Methods output. [Methods use case](../src/application/usecases/generateMethods.ts) · [Export UI](../src/presentation/routes/ExportPage.tsx)

### Demo reference labels disclose their provenance

An AI reference coder labeled the 60 demo reference rows blind to Nano and the generator intent. The author accepted the labels. The UI, certificate and Methods identify the comparison as model-to-model agreement. The REAL workflow supports a researcher’s blind labeling round before adjudication. [Data card](../public/demo/remote-work-wellbeing/DATA_CARD.md) · [Certificate](../src/domain/reliability/certificate.ts)

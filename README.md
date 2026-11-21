# Second Coder

**Second Coder helps qualitative researchers code open-ended survey responses in Chrome while keeping imported response text on the device by default.**

A Firebase AI Logic cloud teacher generates fictional stress cases from a codebook, and Gemini Nano scores them in the browser. Nano then codes survey responses locally and routes uncertain suggestions to a researcher. The workspace reports Cohen’s κ, supports an optional consented cloud audit, and exports results and a reproducible Methods paragraph.

[Hosted app](https://second-coder.web.app) · [Demo video](https://youtu.be/xZZxI0FnqOs) · [Hybrid inference screenshot](docs/screenshots/spike-on-device-and-cloud.jpg) · [App Check screenshot](docs/screenshots/spike-appcheck-403-without-debug-token.jpg)

## Problem and audience

Qualitative researchers assign codes to open-ended responses by reading each answer, checking ambiguous cases against a codebook, and resolving disagreements. That work grows with the sample, and IRB protocols or GDPR-related data-handling requirements can prohibit sending the responses to cloud LLMs. When a study depends on consistent coding, measuring inter-coder reliability is mandatory for defending that claim. Cohen’s κ measures agreement after accounting for agreement expected by chance. Second Coder displays the sample size, confidence interval and coverage so readers can interpret κ in context.

## How it works

**The cloud teaches, the device codes.**

```mermaid
flowchart LR
    A[Researcher defines codebook] --> B[Cloud teacher generates synthetic stress cases]
    B --> C[Nano scores train and held-out validation on device]
    C -->|Training errors| B
    C --> D[Accepted prompt and confidence threshold]
    E[Imported survey CSV in browser] --> F[Nano codes survey rows on device]
    D --> F
    F --> G[Auto-accept or route to researcher]
    G --> H[Independent sample and Cohen's κ certificate]
    H --> I[Optional cloud audit of explicitly approved rows]
    H --> J[Exports and exact Methods]
    I --> J
```

Pre-flight targets boundary cases and the OTHER category. The rewrite teacher receives training errors and only the previous rejection bit from validation. The accepted prompt sets the confidence threshold for local coding. Reliability freezes the independent comparison before adjudication and reports κ across the sample and within the auto-accepted subset.

## Hybrid inference map

<!-- AI-CALLS:BEGIN -->
| Role / instance | Inference mode | Data classes | Model key | Why this mode | File:line |
| --- | --- | --- | --- | --- | --- |
| Shared client | All modes | — | — | Initialize after App Check and request limited-use tokens. | [src/infrastructure/ai/client.ts:36](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/client.ts#L36) |
| localCoder | ONLY_ON_DEVICE | REAL / DEMO / SYNTHETIC / AGGREGATE (guarded writer) | Nano | Code imported rows and score stress examples locally. Keep hybrid prompts on device during a cloud cooldown. | [src/infrastructure/ai/adapters/coders.ts:37](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/adapters/coders.ts#L37)<br>[src/infrastructure/ai/adapters/coders.ts:73](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/adapters/coders.ts#L73)<br>[src/infrastructure/ai/adapters/coders.ts:127](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/adapters/coders.ts#L127)<br>[src/infrastructure/ai/invoke.ts:86](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/invoke.ts#L86)<br>[src/infrastructure/ai/invoke.ts:355](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/invoke.ts#L355)<br>[src/infrastructure/ai/localModel.ts:8](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/localModel.ts#L8)<br>[src/main/inference.ts:12](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/main/inference.ts#L12) |
| demoCoder | PREFER_ON_DEVICE | DEMO / SYNTHETIC | demo_cloud_model → teacher_fallback_model → cloud_last_resort_model | Prefer Nano and let judges try fictional data without it. | [src/infrastructure/ai/adapters/coders.ts:77](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/adapters/coders.ts#L77) |
| teacher | ONLY_IN_CLOUD | CODEBOOK / SYNTHETIC | teacher_model → teacher_fallback_model → cloud_last_resort_model | Generate stress sets and rewrite from training errors. | [src/infrastructure/ai/adapters/teacher.ts:24](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/adapters/teacher.ts#L24)<br>[src/infrastructure/ai/adapters/teacher.ts:30](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/adapters/teacher.ts#L30)<br>[src/infrastructure/ai/adapters/teacher.ts:47](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/adapters/teacher.ts#L47)<br>[src/infrastructure/ai/teacher.ts:63](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/teacher.ts#L63)<br>[src/main/inference.ts:13](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/main/inference.ts#L13) |
| auditor | ONLY_IN_CLOUD | REAL_CONSENTED / DEMO | auditor_model → auditor_fallback_model → cloud_last_resort_model | Measure agreement on approved rows. The ledger records imported rows as REAL_CONSENTED and fictional rows as DEMO. | [src/infrastructure/ai/adapters/auditor.ts:18](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/adapters/auditor.ts#L18)<br>[src/infrastructure/ai/adapters/auditor.ts:44](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/adapters/auditor.ts#L44)<br>[src/infrastructure/ai/adapters/auditor.ts:45](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/adapters/auditor.ts#L45)<br>[src/main/inference.ts:14](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/main/inference.ts#L14) |
| writer | PREFER_ON_DEVICE | AGGREGATE | writer_cloud_model → teacher_fallback_model → cloud_last_resort_model | Stream a draft from the descriptive Methods text even without Nano. | [src/infrastructure/ai/adapters/writer.ts:8](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/adapters/writer.ts#L8)<br>[src/infrastructure/ai/adapters/writer.ts:27](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/adapters/writer.ts#L27)<br>[src/main/inference.ts:15](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/main/inference.ts#L15) |
| Pre-flight coder adapters | ONLY_ON_DEVICE / PREFER_ON_DEVICE | SYNTHETIC | Nano / demo_cloud_model → teacher_fallback_model → cloud_last_resort_model | Score stress sets locally or explicitly use the cloud stand-in. | [src/infrastructure/ai/adapters/coders.ts:141](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/adapters/coders.ts#L141)<br>[src/main/inference.ts:11](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/main/inference.ts#L11) |
| Shared hybrid factory | PREFER_ON_DEVICE | DEMO / SYNTHETIC / AGGREGATE | Nano / demo_cloud_model → teacher_fallback_model → cloud_last_resort_model / writer_cloud_model → teacher_fallback_model → cloud_last_resort_model | Apply the prompt and schema to both backends. | [src/infrastructure/ai/instances.ts:14](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/instances.ts#L14)<br>[src/infrastructure/ai/instances.ts:30](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/instances.ts#L30) |
| Shared cloud factory | ONLY_IN_CLOUD | CODEBOOK / SYNTHETIC / DEMO / REAL_CONSENTED | teacher_model → teacher_fallback_model → cloud_last_resort_model / auditor_model → auditor_fallback_model → cloud_last_resort_model | Construct cloud-only requests after privacy checks. | [src/infrastructure/ai/instances.ts:19](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/instances.ts#L19)<br>[src/infrastructure/ai/instances.ts:41](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/instances.ts#L41) |
| deviceProbe / download | PREFER_ON_DEVICE | — | Nano | Initialize the browser model through Firebase after a user gesture. | [src/infrastructure/ai/device/nanoMachine.ts:40](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/device/nanoMachine.ts#L40)<br>[src/infrastructure/ai/instances.ts:56](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/instances.ts#L56) |
| Device availability | Chrome Prompt API check | — | Nano | Require available English text I/O for guarded coding. | [src/infrastructure/ai/deviceIO.ts:23](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/deviceIO.ts#L23)<br>[src/infrastructure/ai/guards/onDevice.ts:12](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/guards/onDevice.ts#L12) |
| Private dispatch | All modes | REAL / CODEBOOK / SYNTHETIC / DEMO / REAL_CONSENTED / AGGREGATE | By target | Centralize routing, schema validation, ledger and SDK invocation. | [src/dev/spike/SpikePage.tsx:263](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/dev/spike/SpikePage.tsx#L263)<br>[src/dev/spike/SpikePage.tsx:270](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/dev/spike/SpikePage.tsx#L270)<br>[src/infrastructure/ai/invoke.ts:366](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/invoke.ts#L366)<br>[src/infrastructure/ai/invoke.ts:473](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/invoke.ts#L473) |
| Private streaming dispatch | All modes | AGGREGATE / SYNTHETIC | By target | Check chunk sources and validate the final structured output. | [src/infrastructure/ai/invoke.ts:541](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/infrastructure/ai/invoke.ts#L541) |
| DEV spike / local probe | ONLY_ON_DEVICE | SYNTHETIC / fixed probes | Nano | Measure structured output and on-device source. | [src/dev/spike/SpikePage.tsx:261](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/dev/spike/SpikePage.tsx#L261)<br>[src/dev/spike/SpikePage.tsx:275](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/dev/spike/SpikePage.tsx#L275)<br>[src/dev/spike/evaluate.ts:107](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/dev/spike/evaluate.ts#L107)<br>[src/dev/spike/evaluate.ts:109](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/dev/spike/evaluate.ts#L109) |
| DEV spike / cloud probe | ONLY_IN_CLOUD | CODEBOOK / SYNTHETIC / fixed probes | teacher_model → teacher_fallback_model → cloud_last_resort_model / demo_cloud_model / probe override | Measure cloud reachability and teacher behavior. | [src/dev/spike/SpikePage.tsx:263](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/dev/spike/SpikePage.tsx#L263)<br>[src/dev/spike/SpikePage.tsx:277](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/dev/spike/SpikePage.tsx#L277)<br>[src/dev/spike/rewrite.ts:28](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/dev/spike/rewrite.ts#L28)<br>[src/dev/spike/synthetic.ts:129](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/dev/spike/synthetic.ts#L129) |
| DEV spike / hybrid probe | PREFER_ON_DEVICE | SYNTHETIC | demo_cloud_model | Exercise safe fallback with a fictional row. | [src/dev/spike/SpikePage.tsx:266](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/dev/spike/SpikePage.tsx#L266) |
| DEV demo generator | ONLY_IN_CLOUD | CODEBOOK / SYNTHETIC | demo_generator_model → demo_generator_fallback_model | Create the fictional dataset with a separate model from the teacher. | [src/dev/generateDemo/request.ts:28](https://github.com/Wertyk/second-coder/blob/v1.0-submission/src/dev/generateDemo/request.ts#L28) |
<!-- AI-CALLS:END -->

**Teacher.** Cloud models generate stress cases and propose targeted prompt rewrites from the codebook and synthetic training examples. Validation scores and held-out text stay outside the rewrite requests.

**Local coder.** Gemini Nano codes imported responses, including the reliability sample, and scores synthetic stress cases. The private dispatcher only permits the guarded on-device route for imported response text.

**Demo coder.** The hybrid route prefers Nano and can use a labeled cloud stand-in for fictional demo rows or synthetic stress answers. The recorded Nano calibration is available to demo users without Nano.

**Auditor.** A cloud model gives a second set of labels for a specific sample. An exact-text preview and explicit consent gate every audit submission.

**Writer.** The hybrid streaming route uses only the aggregate descriptive Methods paragraph. The exact template carries the locked disclosures, including the configured cloud teacher chain. The exported pre-flight report and ledger retain dispatch evidence. The separate draft includes a word-level diff and its own copy control.

**Device setup.** Chrome’s Prompt API only checks availability directly. Firebase AI Logic initializes the model download in the click handler.

**Judging defaults.** All four cloud roles use `gemini-3.5-flash-lite` → `gemini-4-hydrogen` → `gemini-3.8-flash`. The writer and demo use their own primary keys and share `teacher_fallback_model`. The last slot comes from `cloud_last_resort_model`. The recorded pre-flight used `gemini-4-hydrogen` as the teacher.

The owner can switch models live in the Remote Config console during judging. New prompts use the activated settings, and in-flight prompts keep their original chain. Watch **Ledger → Diagnostics → Quota and resilience** for model state and quota type. The deployment guide lists the project-level quota and monitoring views. [Judging operations](docs/DEPLOY.md#judging-operations)

## Privacy guarantees

- **Data classes and routing.** The importer brands real response text as `SensitiveText`. Typed ports and the runtime routing policy restrict where REAL, DEMO, SYNTHETIC, CODEBOOK, AGGREGATE and REAL_CONSENTED may go. [Brands](src/domain/privacy/brands.ts) · [Routing policy](src/domain/privacy/routingPolicy.ts)
- **Guarded local inference.** The private dispatcher checks English text Prompt API availability immediately before local inference, uses `https://on-device-only.invalid` as the SDK’s cloud sink, and checks for `InferenceSource.ON_DEVICE` on the result. [Dispatcher](src/infrastructure/ai/invoke.ts) · [Local model](src/infrastructure/ai/localModel.ts)
- **Cloud tripwire.** After network, permit, checkpoint and device-queue waits, the dispatcher checks the exact prompt and schema string values against normalized verbatim spans of imported rows. The shared `real-data` Web Lock covers the final check through SDK invocation. REAL imports take the same lock exclusively. Firestore writes also check string fields. [Tripwire policy](docs/PRIVACY.md#cloud-tripwire)
- **Ledger and counter.** Every prompt gets a pending metadata entry before dispatch. Transport retries update its attempt count. A new prompt gets a separate entry. The header counts unconsented real rows on cloud or unknown-source cloud-capable calls and counts observed cloud violations on local calls. The separate consented audit counter includes approved fictional and imported rows. [Ledger accounting](src/domain/ledger/ledger.ts)
- **Consent and deletion.** An audit releases only the exact approved row IDs and text. Delete project erases local project data, offers deletion of ledger metadata, and can queue Firestore copy removal. [Consent release](src/domain/privacy/auditRelease.ts) · [Deletion](src/application/usecases/deleteProject.ts)

### SDK fallback finding

With `firebase@13.4.0` and installed `@firebase/ai@3.1.0`, a missing `LanguageModel` global leaves the Chrome adapter unset (`@firebase/ai/dist/esm/index.esm.js:1224–1231`). The dispatch path reaches the cloud before the mode switch even for `ONLY_ON_DEVICE` (`@firebase/ai/dist/esm/index.esm.js:2561–2569`). The short line at **2564** is `response: await inCloudCall(),`. Resolve the installed package from `firebase/package.json` with Node’s `createRequire` to find it in pnpm’s dependency tree. The availability check, invalid sink and source check enforce the app’s route around this SDK behavior. [SDK contract test](tests/contract/ai.test.ts) · [Full privacy model](docs/PRIVACY.md)

## Firebase products

| Product | Why it is used |
| --- | --- |
| AI Logic | Gemini Nano via `ONLY_ON_DEVICE`, Nano-first hybrid via `PREFER_ON_DEVICE`, and cloud Gemini via `ONLY_IN_CLOUD`. The client uses limited-use App Check tokens. |
| App Check | reCAPTCHA Enterprise attestation for AI Logic and Firestore; AI Logic requests use limited-use tokens. Enforcement, AI Logic replay protection and API key restrictions are console settings listed in the [release checklist](docs/DEPLOY.md). |
| Firebase Auth | Starts an anonymous session for local visitors. Optional Email/Password judge sign-in opens cloud features and supplies the owner UID for synced pre-flight artifacts. |
| Firestore | Stores immutable prompt versions and synthetic pre-flight artifacts under owner-scoped rules covered by 107 emulator tests. Imported responses and row labels stay in the browser. |
| Remote Config | Supplies model IDs, thresholds, limits and feature kill switches. Open tabs activate updates via real-time Remote Config and poll if the stream is unavailable. |
| Hosting | Serves the single-page app with a content security policy and versioned asset caching. |

## Results

These are measurements from Chrome 157 on an Apple M4 Pro, using fictional data. An AI reference coder labeled the 60 demo reference rows blind to Nano and the generator intent. The author accepted those labels. The reported reference and audit κ values measure **model-to-model agreement**. [Data card](public/demo/remote-work-wellbeing/DATA_CARD.md) · [Live run evidence](docs/MANUAL_QA.md#recorded-demo-and-reliability-evidence)

| Measurement | Observed result |
| --- | --- |
| On-device throughput | **1.36–1.39 rows/s** across the 240-row demo and a 200-row fictional fixture imported as REAL. |
| REAL route egress | **0** rows in the header and **0** AI inference endpoint requests during coding in the 200-row run. |
| Demo pre-flight | Held-out synthetic accuracy **88% → 90% → 94%**. v1 was rejected at +1/50 and v2 was accepted at +3/50 over v0. |
| Demo v2 coverage | **90%** auto-accepted (216/240). |
| Demo v2 reference agreement | **κ = 0.88** (95% CI **0.79–0.97**, n = 60), **κ = 0.91** for the auto-accepted subset (n = 53). |
| Demo v2 consented audit | Nano vs auditor **κ = 0.96**. Auditor vs AI reference **κ = 1.00** (n = 30 each). |

The initial spike was **RED** under its rewrite criterion. The two rewrites gained −1 and 0 correct answers against a strong baseline. The project pivoted to targeted pre-flight stress tests and selective coding with a human review queue. The later synthetic validation gains did not transfer to demo reference κ. v2 scored 0.88 versus 0.92 for v0, a difference within the reported interval. [Spike](docs/SPIKE_NOTES.md) · [Recorded pre-flight report](public/demo/remote-work-wellbeing/compile_report.json)

## Judging-criteria map

| Criterion | Evidence |
| --- | --- |
| **Technological Implementation** | [Hybrid inference map](#hybrid-inference-map), [dispatch guard contracts](tests/contract/ai.test.ts), [Nano and cloud screenshot](docs/screenshots/spike-on-device-and-cloud.jpg), [production Hosting test](tests/e2e/hosting.spec.ts). |
| **Design** | [Keyboard onboarding and review](tests/e2e/workspace.spec.ts), [source badges and diagnostics](src/presentation/components/InferenceBadge.tsx), [exact-text audit preview](src/presentation/components/reliability/CloudAudit.tsx). |
| **Potential Impact** | [200-row offline coding and zero-egress check](docs/MANUAL_QA.md), [independent κ verification](analysis/README.md), [export contracts](tests/contract/exportResults.test.ts). |
| **Quality of the Idea** | [Cloud teacher with held-out evaluation](src/application/usecases/compileCodebook.ts), [confidence routing evidence](docs/SPIKE_NOTES.md), [recorded boundary stress test](public/demo/remote-work-wellbeing/compile_report.json). |

## Try it and test it

Open the hosted app in Chrome 157 or newer. Guests can code with Nano once the project has an active prompt. A fresh project imported as REAL requires judge sign-in for its first pre-flight. The one-click **Use recorded calibration** option is available only for the fictional demo. Guests can also use κ certificates, exports, and exact Methods. For cloud pre-flight, the fictional cloud stand-in, consented audit, or a Methods draft, select **Judge sign-in** and use the credentials in the Devpost testing instructions. The repository contains no judge credentials. [Hosted app](https://second-coder.web.app)

For Nano, enable **Gemma 4 for Built-in AI** at `chrome://flags/#gemma4-for-built-in-ai` if the Prompt API is unavailable, restart Chrome, then inspect **Broker State** in `chrome://on-device-internals`. Open **Nano setup** and click **Download Nano** if offered. Chrome lists 22 GB of free space on the profile volume and either more than 4 GB of VRAM or at least 16 GB of RAM and four CPU cores. Use an unmetered connection for the first download. The recorded run used an M4 Pro with 24 GB unified memory. [Chrome hardware and model requirements](https://developer.chrome.com/docs/ai/get-started)

**Five-minute judge path**

1. In **Data**, click **Try the demo** and continue through **Codebook** to **Pre-flight**.
2. Review the recorded v0–v2 run and click **Use recorded calibration**. Sign in as a judge to run a fresh pre-flight.
3. In **Coding**, click **Start coding**. Check source badges, coverage and the review queue. Guests code on Nano. Without Nano, judges can use the fictional cloud stand-in. Imported REAL coding requires Nano.
4. In **Reliability**, draw the gold sample and submit the independent round. Read the AI-reference disclosure and κ certificate. The optional audit shows exact text before asking for consent.
5. In **Export**, download the certificate and labels and use **Copy Methods**. Open **Ledger** to inspect the inference sources and privacy counts.

**Verify zero response egress.** Follow the real-Nano QA with an approved fixture imported as REAL. Wait for pre-flight to finish, then clear DevTools Network, enable **Preserve log**, and apply `/firebasevertexai|generativelanguage/`. Run **Coding** and check for zero matching requests and **Real rows that left this device: 0**. [Manual QA](docs/MANUAL_QA.md)

For local development, use Node from `.nvmrc` and pnpm from `package.json`. Run `pnpm install --frozen-lockfile`, copy `.env.example` to `.env.local` and fill in your own development Firebase values, then run `pnpm dev`. All checks can use fixtures or local emulators. [Testing prerequisites](docs/TESTING.md)

```sh
pnpm verify
pnpm verify:analysis
pnpm e2e
```

## Built during the submission period

Second Coder was built from scratch within the #BuildHybridAI submission period (November 11–30, 2026). Development started on November 19, 2026. Work on November 19–20 covered the Firebase hybrid spike, local workspace and CSV import, synthetic pre-flight and confidence routing, the κ certificate and consented audit, the export, Methods and independent verification workflows, onboarding and accessibility, Hosting hardening, judge sign-in for the cloud features, judge-facing documentation and the final visual design. The demo video was recorded on the hosted app on November 21, 2026. The submission incorporates no other pre-existing project code.

Direct JavaScript and Python libraries and their licenses are listed in the dependency inventory. [Third-party notices](THIRD_PARTY_NOTICES.md)

## License

[Apache-2.0](LICENSE) · [NOTICE](NOTICE)

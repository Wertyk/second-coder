# Firebase release checklist

The owner approves the release and configures the consoles. The reviewer deploys from this directory and verifies the hosted app. The expected primary URL is [second-coder.web.app](https://second-coder.web.app).

## Owner setup

- [ ] In **Firebase → Project settings → General**, confirm the production web app and Hosting project. Enable **Anonymous** in **Authentication → Sign-in method**. Confirm Firestore and Firebase AI Logic with the Gemini Developer API provider are configured.
- [ ] In **Google Cloud → reCAPTCHA**, edit the web score-based Enterprise key used for App Check. Keep domain verification enabled and add `second-coder.web.app` and `second-coder.firebaseapp.com` plus any approved custom domain. Add `localhost` only to a development key that needs live reCAPTCHA. In **Firebase → Security → App Check → Apps**, register the production web app using its Enterprise site key. [App Check web setup](https://firebase.google.com/docs/app-check/web/recaptcha-enterprise-provider)
- [ ] In **Firebase → Security → App Check → APIs**, open **Cloud Firestore** and select **Enforce**. Open **Firebase AI Logic → Set up**, set **Baseline protection** to **Enforced**, then set **Replay protection** to **Enforced** and confirm. The web SDK already requests limited-use tokens for AI Logic. Firestore uses standard App Check tokens. [AI Logic enforcement](https://firebase.google.com/docs/ai-logic/app-check) · [Firestore enforcement](https://firebase.google.com/docs/app-check/enable-enforcement)
- [ ] In **Google Cloud → APIs & Services → Credentials**, select the Firebase browser API key. Set **Application restrictions → Websites**. Add `https://second-coder.web.app/*`, `https://second-coder.firebaseapp.com/*` and any approved custom Hosting origin. Allow `http://localhost:5173/*` for development on the development key, or on the shared key if it serves both environments. Use the actual development port if it differs.
- [ ] Set **API restrictions → Restrict key** and select the APIs used by the web app: Firebase AI Logic (`firebasevertexai.googleapis.com`), Firebase App Check (`firebaseappcheck.googleapis.com`), Identity Toolkit (`identitytoolkit.googleapis.com`), Token Service (`securetoken.googleapis.com`), Firebase Installations (`firebaseinstallations.googleapis.com`), Firebase Remote Config (`firebaseremoteconfig.googleapis.com`), Firebase Remote Config Realtime (`firebaseremoteconfigrealtime.googleapis.com`) and Cloud Firestore (`firestore.googleapis.com`). The Gemini Developer API key is managed for the Firebase AI Logic backend. Keep it out of the app and repo. [Firebase API key allowlist](https://firebase.google.com/docs/projects/api-keys#api-allowlist)
- [ ] In **App Check → Apps → web app menu → Manage debug tokens**, revoke the old local token and add a replacement labeled for its developer or machine. Provide it through the approved private channel for `VITE_APPCHECK_DEBUG_TOKEN` in local development. Keep it out of source control, shared logs and production build inputs. Verify the new token in a fresh dev browser profile. [Debug provider setup](https://firebase.google.com/docs/app-check/web/debug-provider)

## Judging operations

### Judge account owner checklist

- [ ] In **Firebase → Authentication → Sign-in method**, enable **Email/Password**. Keep **Anonymous** enabled for guest sessions.
- [ ] In **Authentication → Users**, create the judge account with a strong, unique password.
- [ ] Put the credentials only in the **Devpost testing instructions**. Keep them out of the repository and other submission fields.
- [ ] Keep `feature_cloud_requires_sign_in` set to `true` for judging. Confirm guest Nano coding and recorded calibration are available, and use **Judge sign-in** to verify cloud pre-flight, demo coding, consented audit and Methods drafts. Check that **Sign out** returns to an anonymous account.
- [ ] After judging, delete the judge account to retire access, or publish `feature_cloud_requires_sign_in=false` in Remote Config to open the cloud features to guests. The separate audit and writer kill switches still control those features.

### Configuration and quota

- [ ] Confirm **Firebase Remote Config Realtime API** is enabled in the project. The pinned Web SDK opens an HTTPS stream to `firebaseremoteconfigrealtime.googleapis.com`, which is allowed by the Hosting CSP. [Firebase Web setup](https://firebase.google.com/docs/remote-config/web/get-started#listen_for_updates_in_real_time)
- [ ] Confirm judging values against the checked-in template. Each role defaults to `gemini-3.5-flash-lite` → `gemini-4-hydrogen` → `gemini-3.8-flash`. Teacher and auditor have explicit primary and fallback keys. Demo and writer have their own primary keys and reuse `teacher_fallback_model`. Every role uses `cloud_last_resort_model` last. The recorded run retains its original teacher.
- [ ] During judging, the owner can edit the model parameters in **Firebase → Remote Config** and publish an approved template change. In an open tab, verify the active models and last update in **Ledger → Diagnostics → Remote Config**. Start a fresh prompt to exercise the new chain. An in-flight prompt keeps its original chain. An unavailable stream falls back to periodic fetching. [Realtime Remote Config](https://firebase.google.com/docs/remote-config/web/real-time)
- Watch **Ledger → Diagnostics → Quota and resilience** for per-model quota type, cooldown and last error. In **Google AI Studio**, select the project and open **Usage** and **Rate limits**. In **Google Cloud Console → APIs & Services → Generative Language API**, check **Quotas & System Limits** and **Metrics**. In **Firebase → AI Logic → AI monitoring**, review request counts and errors if monitoring is already enabled. Sampled traces can contain input and output, so review the project's data-handling policy before enabling capture. [Gemini rate limits](https://ai.google.dev/gemini-api/docs/rate-limits) · [Firebase monitoring](https://firebase.google.com/docs/ai-logic/monitoring)

## Reviewer validation and release

- [ ] Install with `pnpm install --frozen-lockfile`. Set the six production `VITE_` Firebase and reCAPTCHA values listed in [`.env.example`](../.env.example) through the reviewer’s private build environment. Confirm the target project ID in Firebase. Sign in using `pnpm exec firebase login` and confirm project access with `pnpm exec firebase projects:list`.
- [ ] Run [the local gates](TESTING.md). With an authorized CLI session and owner approval, run the deployment validation below. For an unauthenticated sandbox, run the local build and inventory check and defer the CLI step. Firebase CLI 15.36.0 can enable target APIs and create an unreleased Hosting version during dry-run preparation. It skips the release stages.

```sh
pnpm deploy:check --project <project-id>
```

- [ ] After approval, use the combined deployment command below. Use the explicit `run` form because pnpm also provides a built-in command called `deploy`. The script publishes the built `dist/`, [the Remote Config template](../firebase/remoteconfig.template.json), and the Firestore rules and indexes configured in [firebase.json](../firebase.json).

```sh
pnpm run deploy --project <project-id>
```

- [ ] If the reviewer releases one target at a time, run the equivalent commands below. The Remote Config target publishes the checked-in template. Compare it against active parameters first. The rules-only form is `--only firestore:rules` when the separate rules review calls for that scope.

```sh
pnpm exec firebase deploy --only remoteconfig --project <project-id>
pnpm exec firebase deploy --only firestore --project <project-id>
pnpm exec firebase deploy --only hosting --project <project-id>
```

## Hosted verification

- [ ] Open the primary URL in incognito and on a second machine. In each, confirm anonymous sign-in and the demo path. Reload `/coding` directly. Confirm the service worker controls the page after activation.
- [ ] Inspect response headers at `/`, `/coding`, `/index.html` and `/coding-offline.js`. Expect the security headers and `Cache-Control: no-cache`. Inspect a hashed JS asset for immutable caching and the demo JSON and CSV for the declared MIME types.
- [ ] In DevTools, confirm reCAPTCHA Enterprise scripts and frames load with the configured CSP and `same-origin-allow-popups` and that the console shows zero CSP violations. In **Ledger**, verify successful standard and limited-use attestations, Remote Config fetch and Firestore health. Sign in as a judge and run a synthetic pre-flight to exercise the Firestore sync queue. Confirm cloud-demo coding and a consented fictional audit succeed with enforcement enabled. The local browser test uses mocked Firebase and reCAPTCHA endpoints. [CSP allowlist guidance](https://docs.cloud.google.com/recaptcha/docs/faq#content-security-policy)
- [ ] Confirm the owner sees enforced baseline and replay protection for AI Logic and enforcement for Firestore. Confirm the API key and reCAPTCHA domains in their respective consoles and a successful request through the restricted Hosting origin. Check that dev access works with the rotated token.
- [ ] Follow the [real-Nano QA](MANUAL_QA.md) with an approved fixture. Capture source badges, the zero REAL count and zero AI endpoint requests during coding. In a profile without Nano, confirm judge sign-in makes the fictional cloud stand-in available and imported REAL coding is blocked.
- [ ] For submission, confirm the public repository and `v1.0-submission` tag resolve the README links. Replace the video placeholder once the video is available.

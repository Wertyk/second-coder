# Testing

## One command

Use the Node version in `.nvmrc` and the pnpm version in `package.json`.

```sh
pnpm install --frozen-lockfile
pnpm verify
```

`pnpm verify` is the project's only quality gate; there is no hosted CI. It runs these checks in order and stops at the first failure:
1. lint (ESLint + dependency-cruiser layer rules);
2. unit and contract tests;
3. the production build, which includes the typecheck and the bundle check;
4. the README AI-call inventory freshness check;
5. 107 Firestore rules tests on the emulator;
6. secret scanning of the working tree and tracked history.

It needs Java 21 or newer (for the emulator) and [gitleaks](https://github.com/gitleaks/gitleaks) on `PATH`.

## Individual checks

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm docs:ai-calls --check
```

`pnpm test` runs unit and SDK contract tests. `pnpm test:watch` reruns them as files change. These checks run without a Firebase login, local Firebase environment variables or Nano. Run `pnpm docs:ai-calls` after editing the inference call sites. The check uses the submission tag as its default permalink base.

## Firestore rules

Install Java 21 or newer and make sure `java -version` reports the intended JDK. Run the suite with the pinned Firebase CLI installed by pnpm.

```sh
pnpm test:rules
```

The command runs Vitest against the local Firestore emulator on port 8080 and stops it afterward. The `demo-second-coder` project ID keeps requests local and requires no Firebase account. The CLI downloads the emulator JAR on first use and caches it in `~/.cache/firebase/emulators`.

When working with a real Firebase project outside the emulator suite, run `pnpm exec firebase use --add` to select the project and save its alias in your ignored `.firebaserc`. Run `pnpm exec firebase use <alias>` to switch projects. Enable the Anonymous sign-in provider in that project's Firebase Authentication settings before testing sign-in against the hosted service.

## Remote Config

Edit defaults in `src/application/config/defaults.ts`, then regenerate the checked-in template.

```sh
pnpm gen:rc
pnpm test tests/config/remoteConfigTemplate.test.ts
```

The test compares the checked-in template with the generator's in-memory output. The regular unit suite (and therefore `pnpm verify`) also runs this check.

## Secret scanning

```sh
pnpm secrets
```

This command runs gitleaks twice with `.gitleaks.toml` (the default rules plus an allowlist for git-ignored local paths such as `.env.local`, `node_modules/`, `analysis/.venv/` and `dist/`):
- on the working tree, so new and uncommitted files are checked;
- in Git mode, to scan the history of this directory. The `-- .` pathspec scopes it to this directory when the code lives inside a larger repository.

## Independent reliability verification

```sh
pnpm verify:analysis
```

This separate check uses uv and the Python version pinned in `analysis/.python-version`. It checks the κ golden fixture without modifying it, runs the tampered-certificate regression tests, compares the application export fixture with scikit-learn, and executes the verification notebook headless. The regular `pnpm verify` gate stays Node-only and checks that the TypeScript export fixture is current.

When changing the export format, regenerate the fixture with `pnpm export:fixture` and review both files in `tests/fixtures/export-sample/`. When changing the analysis inputs or dependencies, regenerate the κ fixture with `pnpm kappa:golden`. See [analysis/README.md](../analysis/README.md) for commands to verify your own exports.

## Methods draft

On Export, the exact Methods paragraph is the source of truth. **Copy Methods** copies that paragraph before and after draft generation. **Generate draft** sends only the descriptive text to the writer. An accepted draft appears in a separate panel with a word-level diff and the original locked disclosures. The badge says **AI draft · numbers checked** or **AI draft (cloud) · numbers checked**, depending on the observed inference source. **Copy draft** copies the draft wording and locked disclosures as plain text.

The draft checks cover numbers, symbols, names and selected formatting and claim patterns. Draft wording can still change the meaning. After both attempts fail the content checks, the draft panel shows the rejection message and the exact paragraph remains available. Unit and contract tests cover the filter, the diff and the separate clipboard actions.

## Browser flows

Install the pinned Chromium build once, then run the suite locally.

```sh
pnpm exec playwright install chromium
pnpm e2e
```

The suite uses a production-style build in `dist-e2e/` and Vite Preview on loopback. The e2e mode disables dotenv loading and injects a dummy Firebase configuration. Its preview uses the real Firebase AI Logic, Auth, App Check and Remote Config clients with fixture responses. Playwright installs an available, downloadable or absent Chrome `LanguageModel` before page scripts run. The e2e build aliases the Firestore SDK to a fixture transport, so the production document writer, privacy checks and IndexedDB sync queue still run.

The page-level request handler matches Google/Firebase fixtures and the preview origin by exact scheme, host, and port. A context-level catch-all also blocks external HTTP requests from other pages. Before navigation, the context intercepts and closes every WebSocket without connecting to the server. An unmatched HTTP request or WebSocket fails the test. Service workers are disabled in the browser suite so they cannot bypass interception. The offline shell contract separately checks that an offline Coding reload serves the shell and its lazy route asset.

The suite covers keyboard onboarding, REAL coding without cloud inference, offline reconnect, the no-Nano demo through certificate and audit, downloads, the exact Methods clipboard action, and axe scans of each empty and populated workspace route. The cloud responses in the browser tests are deterministic. The production privacy rules are exercised by the app and the SDK contract tests.

For a restricted local shell that cannot launch Chromium's child processes, set `SECOND_CODER_SINGLE_PROCESS=1`. In shells where the browser cache is read-only, set `PLAYWRIGHT_BROWSERS_PATH` to a writable path for both Chromium installation and `pnpm e2e`.

## Production Hosting and CSP

The e2e gate also builds a release-mode bundle into an isolated temporary `dist/` with fixture configuration and the real Firestore SDK. It serves the directory with the same static server used by the Firebase Hosting emulator, using the headers and rewrites from [firebase.json](../firebase.json). The test checks cache and MIME headers, then drives the demo through the worker-backed CSV import, cloud stand-in, consented audit, blob download and streaming Methods draft. It asserts zero CSP violations. The JSON parsers configure Zod in jitless mode for this policy. Firebase requests in this flow are intercepted and fulfilled by fixtures. The hosted reCAPTCHA verification is in the [deployment checklist](DEPLOY.md#hosted-verification).

Run just these cases with `pnpm e2e tests/e2e/hosting.spec.ts`.

## Test with real Nano

Use the [five-minute judge path](../README.md#try-it-and-test-it) for hosted testing. The recorded demo works without Nano and needs no account setup. For on-device coding, use Chrome 157 or newer and an approved fixture imported as REAL. The [manual runbook](MANUAL_QA.md) covers timing, DevTools Network, the header counter, offline continuation and a resume check, with the recorded reviewer observations. Use a production preview or the hosted site to exercise the service worker during an offline reload.

## Build without local Firebase configuration

Set `SECOND_CODER_SKIP_LOCAL_ENV=1` for a local quality-gate run that must avoid dotenv files. The production bundle check still scans every emitted file for App Check debug assignments and values supplied through the process environment. It also enforces a 200,000-byte gzip budget for the entry scripts referenced by `dist/index.html`. A normal local build also checks the debug token value configured in its local environment file.

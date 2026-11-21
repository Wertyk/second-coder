# Manual QA for on-device coding

Use an approved 200-response CSV on the test machine. Keep survey text, CSV files, and screenshots containing responses out of the evidence you share. The demo project exercises a different route, so import the CSV as a REAL project.

1. Open the production build in a supported Chrome profile while online. For a local run, serve the configured build with `pnpm build` and `pnpm preview`. Check the Chrome version in `chrome://version` and the on-device model version in `chrome://on-device-internals`. In the workspace header, open **Nano setup** and download Nano if needed. Wait for **Nano Ready**.
2. In **Data**, select the CSV, choose the response column, and import. Confirm 200 responses were imported, with no empty rows dropped. Use 200 nonempty responses with at least two word characters and avoid placeholder-only answers such as “none” if every row should reach Nano.
3. In **Codebook**, save a valid codebook using definitions and examples approved for pre-flight. Run **Pre-flight** while online and activate the selected prompt, or use the current active prompt. Open **Coding** and confirm the prompt version, the calibrated threshold, and the 200-row total. Wait for the production service worker to show it has activated and controls the page in DevTools **Application → Service Workers**.
4. Open DevTools **Network**. Turn on **Preserve log**, leave recording enabled, and clear the log after pre-flight inference has finished. Enter the regex filter `/firebasevertexai|generativelanguage/`. Start a timer and click **Start coding**. Confirm the coded count increases and the completed batches show **On-device · Nano**.
5. While rows are still being coded, turn Wi-Fi off using the operating system. Note the coded count when the app reports **Offline** and again after at least two more batches land. Keep DevTools recording. Re-enable Wi-Fi and confirm the indicator returns to **Online**.
6. With work still remaining, note the last completed batch and reload the Coding page. Confirm the same prompt and committed count are displayed. Click **Resume** and verify the count advances from the saved cursor. For an offline reload check, reload again after disabling Wi-Fi, while the app is controlled by the service worker, then resume before restoring Wi-Fi. Use a normal reload so Chrome can use the cached app shell. An interrupted batch may be repeated.
7. At **200 / 200 rows coded**, stop the timer. Confirm the Network filter shows zero matching requests throughout coding and the header says **Real rows that left this device: 0**. Check **Ledger** for REAL coding calls in `only_on_device` mode with on-device results. Check that review items display their suggestion and evidence. Resolve one with the keyboard and confirm it is marked **Reviewed**, the source becomes **Human**, and the coverage and privacy counter stay the same.
8. Fill in the evidence below. Calculate throughput as 200 divided by duration in seconds. Record elapsed time spent on manual interruptions if it is included. If there was insufficient work left for a check, import the same approved fixture into a fresh REAL project and repeat the applicable steps.

## Reviewer evidence

| Date | Chrome version | Model version | Rows | Duration | Rows/s | firebasevertexai requests | generativelanguage requests | Offline observations | Reload and resume observations |
| --- | --- | --- | ---: | --- | ---: | ---: | ---: | --- | --- |
| 2026-11-20 | 157.0.0.0 (stable) | `gemma4_component` 2026.8.7.929 (manifest 1.20261018.2) | 200 | about 144 s of coding plus manual interruptions | 1.39 (app meter) | 0 | 0 | DevTools Network **Offline** at 100/200: `navigator.onLine = false`, header **Offline**, banner shown; rows 100→200 coded offline (105, 115, 125, 130, 140, 150 … 200 sampled every 6 s) | Page reloaded at about 25/200 → **Interrupted**, 35/200 committed; **Resume** continued from the saved cursor; 200 rows labeled exactly once (0 duplicates) |

### Run notes (2026-11-20)
- **Setup:**
  - fixture: 200 fictional responses imported as a **REAL** project, with the codebook copied from the demo project (v1 `b04b32bb`);
  - pre-flight selected prompt v0 (val 92%) with the threshold `high + medium` (96% coverage on the stress set).
- **Coding results:**
  - 99% auto-accepted, 2 rows routed to review, 0 `__INVALID__`;
  - an off-topic answer that Nano tagged WORKLOAD with `low` confidence was routed to review and resolved to OTHER with the keyboard: source **Human**, **Reviewed**, coverage and privacy counter unchanged.
- **Ledger** (REAL): 41 entries, all `coding/code` in `only_on_device` mode with 5 items each.
  - 39 `ok`, `on_device`.
  - 1 `invalid`, `on_device`: the batch response violated its schema, but all 5 answers were recoverable, so no `/retry` was needed and no row became `__INVALID__`.
  - 1 `pending` → interrupted: the batch cut by the reload, recoded after Resume.
  - Total: 40 committed batches; the 205 items are the 200 rows plus 5 from the interrupted batch.
  - **Real rows that left this device: 0**.
- **Network:** The browser-extension network capture started before coding and recorded 0 requests to `firebasevertexai` and 0 to `generativelanguage` during coding. Only the Firestore listen channel appeared.
- **Queued cloud step, drained after reconnect:**
  - with the tab Offline, a pre-flight stress-set sync job stayed `pending` with **0 attempts** for 15 s;
  - after switching back Online, it completed within seconds (one transient attempt during reconnection, then success).
- **Deviations from the procedure above:**
  - the run used the Vite dev server instead of `pnpm preview`, so the offline **reload** path through the service worker was not exercised live; it is covered by the contract test that precaches the shell and serves an offline Coding reload;
  - "Wi-Fi off" was emulated with DevTools Network **Offline** on the app tab, so that the reviewer session stayed connected;
  - the throughput figure is the app's meter; wall time included a manual pause and the hand-off for the offline toggle.

## Recorded demo and reliability evidence

The reviewer ran the fictional 240-row demo on November 20, 2026 in Chrome 157 on an Apple M4 Pro (24 GB unified memory). The [recorded pre-flight artifact](../public/demo/remote-work-wellbeing/compile_report.json) preserves the real Nano run and its environment. Its validation results were 44/50 (v0), 45/50 (v1, rejected) and 47/50 (v2, accepted). The selected threshold was high confidence only.

| Check | Live observation |
| --- | --- |
| v2 coding | 240/240 rows on-device at 1.36 rows/s. 216 auto-accepted (90%) and 24 routed to review. |
| Independent demo reference | v2 κ = 0.8827 (n = 60, 95% CI 0.79–0.97). v0 κ = 0.92 (95% CI 0.85–1.00). |
| Auto-accepted demo reference | v2 κ = 0.9108 (n = 53). |
| Consented cloud audit | 30 fictional rows approved via exact-text preview. The ledger observed `in_cloud` on `gemini-4-hydrogen` in one attempt (51 s). Nano vs auditor κ = 0.9601. Auditor vs the AI reference κ = 1.00. |
| Privacy header | **Real rows that left this device: 0**. The separately retained audit ledger included 90 consented row dispatches across runs. |
| Export verification | The reviewer recomputed agreement from the live demo exports with [the independent scikit-learn verifier](../analysis/verify_kappa.py). |

An AI reference coder labeled the 60 demo reference rows blind to Nano and the generator intent. The author accepted the labels, so these comparisons measure model-to-model agreement. The gain on synthetic pre-flight validation did not transfer to the reference comparison. [Data card](../public/demo/remote-work-wellbeing/DATA_CARD.md)

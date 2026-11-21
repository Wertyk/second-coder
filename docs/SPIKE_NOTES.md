# Hybrid inference spike notes

Run on 2026-11-19 (local time evening, results JSON timestamp 2026-11-19T20:43Z) against the real Firebase project with App Check enforced. Raw data: [`docs/spike/results-2026-11-19.json`](spike/results-2026-11-19.json) (per-call records, predictions with kind/confidence/evidence) and the fictional dataset [`docs/spike/synthetic-2026-11-19.json`](spike/synthetic-2026-11-19.json).

## Environment

| Field | Value |
| --- | --- |
| Date and time | 2026-11-19, S1–S8 between 20:3x and 20:42 UTC (S8 started 20:40:49 and took 108 s) |
| Hardware and OS | Apple M4 Pro, 24 GB unified memory, macOS |
| Chrome version | 157.0.0.0 (stable) |
| On-device model (`chrome://on-device-internals` → Broker State, read by the owner on 2026-11-20) | Manifest `1.20261018.2`, broker `ManifestBrokerState`, performance class **VeryHigh** (18,186 MiB VRAM available, 3,000 required), model crash count 0/3. Ready assets: **`gemma4_component` 2026.8.7.929** (`gemma4_gpu_high_tier_model`, 2,373.62 MiB, GPU highest quality) and `nano_v3_gpu_component` 2025.8.8.1141 (`nano_v3_gpu_high_tier_model`, 4,072.13 MiB). Use cases `prompt_api` and `prompt_api_gemma4`: Available; `prompt_api_gemma4_4b` / `prompt_api_gemma4_12b`: Pending Usage (assets not installed). The page does not show which asset served a given call; with `#gemma4-for-built-in-ai` enabled the Gemma 4 asset is the expected one |
| Flags and English text availability | Only `#gemma4-for-built-in-ai` = Enabled. `LanguageModel.availability(text/en in+out)`: `downloadable` → after **Download Nano** (≈7 min, progress events 0→100%) → `available` |
| Firebase AI Logic App Check mode | Basic: **Enforced**. Replay protection: **Off** (enforcement planned for M7 hardening) |
| Results JSON | `docs/spike/results-2026-11-19.json` |
| Screenshots | `docs/screenshots/spike-on-device-and-cloud.jpg`, `docs/screenshots/spike-appcheck-403-without-debug-token.jpg` |

Setup before S1: Download Nano (no inference), cloud-only synthetic generation and a teacher probe. S1 was the first on-device inference of the Chrome process.

## Synthetic data used

| Split | Valid / total | Excluded | Generator | Attempts | Total latency |
| --- | --- | --- | --- | --- | --- |
| Train | 31 / 32 | 1 (length) | gemini-3.8-flash (+1 repair) | 4 | 659,870 ms |
| Validation | 32 / 32 | — | gemini-4-hydrogen | 1 | 31,010 ms |

8 classes (7 codes + OTHER), 4 specs per class per split: typical, hard_positive, 2 × boundary (OTHER: vague/off_topic/boundary).

## Teacher probe (2-spec T1, one attempt each, 120 s deadline)

| Model | Status | Latency |
| --- | --- | --- |
| gemini-3.8-flash | timeout | 120,007 ms |
| gemini-4-hydrogen | ok | 7,097 ms |
| gemini-3.5-flash-lite | ok | 1,942 ms |

Earlier the same day gemini-3.8-flash returned HTTP 500 "experiencing high demand" and needed 161 s for a 32-item T1 call; one request stayed pending > 5 min (fixed by the 120 s client deadline + retry + fallback). T2 rewrites with gemini-4-hydrogen took 25–37 s.

## S1–S8 (all on-device rows report `inferenceSource = on_device`)

| Step | Condition | Correct | Accuracy | κ | Valid JSON | Invalid | Rows/s |
| --- | --- | --- | --- | --- | --- | --- | --- |
| S1 | 1 cold + 9 warm calls, B=1 JSON, 914 sys tokens | 10/10 | 100% | — | 100% | 0 | 0.63 |
| S2 | B=1 enum, train, 873 sys tokens | 30/31 | 96.8% | 0.96 | 100% | 0 | 1.17 |
| S2 | B=1 enum, validation | 30/32 | 93.8% | 0.93 | 100% | 0 | 1.17 |
| S3 | B=1 JSON + evidence, validation | 27/32 | 84.4% | 0.82 | 100% | 0 | 0.78 |
| S4 | B=5 JSON + evidence, validation | 29/32 | 90.6% | 0.89 | 100% | 0 | 1.26 |
| S5 | 10 rows, 600 sys tokens | 9/10 | 90% | 0.88 | 100% | 0 | 0.87 |
| S5 | same rows, 2,400 sys tokens | 9/10 | 90% | 0.88 | 100% | 0 | 0.62 |
| S6 | S4 rerun, same rows/order | 28/32 | 87.5% | 0.86 | 100% | 0 | 1.19 |
| S7 | rewrite attempt 1 (hydrogen), B=5, 2,021 sys tokens | 28/32 | 87.5% | 0.86 | 100% | 0 | 1.27 |
| S7 | rewrite attempt 2 (hydrogen), B=5, 1,967 sys tokens | 29/32 | 90.6% | 0.89 | 100% | 0 | 1.25 |
| S8 | two B=5 calls with concurrency 2 | 5/10 | 50% | 0.44 | 50% | 5 | 0.09 |

| Measurement | Value |
| --- | --- |
| S1 cold / warm median / warm p90 | 4,274 ms / 1,319 ms / 1,427 ms |
| S4 accuracy by batch position a1…a5 | 100% (7), 85.7% (7), 100% (6), 83.3% (6), 83.3% (6) — no systematic position effect |
| S5 prefill cost | +453 ms median per call for +1,800 estimated system tokens ≈ 0.25 ms/token (re-prefill per call confirmed, cheap) |
| S6 test–retest | agreement 93.75% (2 flips of 32) → `compile_min_delta_items = ceil(2 × 1.5) = 3` |
| S7 v0 → v1 | 29 → 28 (Δ −1), 29 → 29 (Δ 0). Change notes: concrete positive definitions, ordered "If … then CODE" rules for comparative statements, 14 boundary few-shots |
| S8 | 108 s wall clock for 2 calls; one call returned no valid output (source `unknown`). **Nano concurrency must be 1.** |

### Where errors are (validation, S4/S6/S7)
- `OTHER` is under-used: the off-topic answer was coded FLEXIBILITY/WORKLOAD in every JSON run; one OTHER boundary answer → WORKLOAD.
- `MEETINGS_COMMS` boundary → WORKLOAD; `BOUNDARIES` hard_positive → HOME_SETUP.
- Accuracy by kind (S4): typical 100%, hard_positive 100%, boundary 86.7%, off_topic 0/1, vague 100%.

### Confidence is informative (S4/S6/S7 pooled)
| Confidence | S4 | S6 | S7 #1 | S7 #2 | Pooled |
| --- | --- | --- | --- | --- | --- |
| `high` | 25/26 | 25/26 | 26/27 | 26/29 | **102/108 = 94.4%** |
| `medium` | 2/3 | 2/5 | 2/4 | 3/3 | 9/15 = 60.0% |
| `low` | 2/3 | 1/1 | 0/1 | — | 3/5 = 60.0% |

Self-reported confidence separates likely errors well enough for routing `medium`/`low` rows to a human: 108 of the 128 pooled predictions (84.4%) were `high`, and 102 of those 108 (94.4%) were correct, vs 12 of 20 (60%) for the rest (small n).

## Open questions

| Question | Result |
| --- | --- |
| Does text-only English IO require the multimodal flag? | **No.** Only "Gemma 4 for Built-in AI" was enabled; availability, download and all on-device calls worked with text-only `expectedInputs/expectedOutputs`. |
| Do limited-use App Check tokens work with the debug provider? | **Yes** with Basic enforcement: with `useLimitedUseAppCheckTokens: true` and the registered debug token, no cloud call was rejected by App Check. The only failures were HTTP 500 "high demand" responses and requests that hit the 120 s client deadline, all on `gemini-3.8-flash`. Replay protection is still Off; enforcing it is part of M7 and will be re-tested then. |
| Does Chrome accept a Firebase `Schema` with fixed keys and nested enums as `responseConstraint`? | **Yes.** Structured hybrid, S3, S4, S6, S7: 100% valid JSON, fixed keys `a1…a5`, nested `{evidence, code enum, confidence enum}`. |
| Where is `inferenceSource` present on streamed responses? | On **every chunk and the aggregate**: on-device stream chunks `["on_device","on_device"]`, cloud stream chunks `["in_cloud","in_cloud","in_cloud"]`. |

## 403 check

| Run | UI result | Network |
| --- | --- | --- |
| Registered debug token | Cloud hello `in_cloud`, 2,128 ms; On-device hello `on_device`, 612 ms | `…/models/gemini-3.5-flash-lite:generateContent` 200 |
| Unregistered (SDK-generated) debug token, fresh Vite process with `VITE_APPCHECK_DEBUG_TOKEN` empty | `error · AI: Error fetching from …gemini-3.5-flash-lite:generateContent: AppCheck: Fetch server returned an HTTP error status. HTTP status: 403. (appCheck/fetch-status-error)` | App Check token exchange rejected with **403** before the AI Logic request |

The registered token was restored afterwards.

## Go/no-go verdict

| Criterion (spike plan) | Measured | Status |
| --- | --- | --- |
| GREEN: valid JSON ≥ 98% | 100% at concurrency 1 | ✅ |
| GREEN: v0 validation accuracy in 40–85% | 93.8% (enum B=1), 90.6% (B=5 JSON) | ⚠️ **above 85%** ("v0 > 85%" branch) |
| GREEN: a rewrite improves validation by ≥ 4/32 on 1 of 2 attempts | Δ −1, Δ 0 | ❌ (no headroom; within test–retest noise) |
| GREEN: best mode ≥ 0.5 rows/s | 1.26 rows/s (B=5 JSON + evidence), 1.17 (B=1 enum) | ✅ |
| GREEN: test–retest ≥ 90% | 93.75% | ✅ |
| RED trigger: v1 ≤ v0 on both attempts | 28 ≤ 29, 29 ≤ 29 | ⚠️ **met literally** — caused by the v0 ceiling, not by a weak model |
| Other RED triggers: v0 < 35%, invalid > 10%, < 0.2 rows/s | 93.8%, 0% at concurrency 1, 1.26 rows/s | ✅ none met at concurrency 1 (S8 at concurrency 2: 5/10 invalid → concurrency is fixed at 1) |

**Verdict: RED by the literal "v1 ≤ v0 on both attempts" trigger, in the "v0 > 85%" branch.** Both apply at once: rewrites cannot beat v0 because v0 is already at the ceiling. At concurrency 1, every other RED trigger is far from met (at concurrency 2, S8 had 5/10 invalid rows, so concurrency is fixed at 1) — Nano 4 is accurate, fast, stable and produces valid structured output on-device, so the risk that it cannot do the task is retired. The "rising accuracy curve" headline is **not supported on standard synthetic data**.

**Resolution (owner decision, 2026-11-19): the selective-coding fallback is adopted, combined with the "v0 > 85%" remedy.**
- Confidence routing: high-confidence rows are auto-accepted, the rest go to a human; the certificate reports κ on all rows and κ on auto-accepted rows with coverage. The measured calibration supports it (`high` 102/108 = 94.4% correct vs 60% for `medium`/`low`).
- Pre-flight stress test: the cloud teacher builds harder boundary/OTHER-heavy synthetic sets from the codebook alone, reports per-code and per-kind accuracy on Nano, and rewrites only the codes that fail.

| Decision | Value |
| --- | --- |
| Batch size and output mode | **B=5, JSON with evidence** (vs S3 B=1 JSON: +2 correct and 1.6× throughput; evidence powers the disagreement UI) |
| `compile_min_delta_items` | **3** |
| Nano concurrency | **1** (S8) |
| Teacher model | **gemini-4-hydrogen** primary, gemini-3.5-flash-lite fallback (gemini-3.8-flash unreliable today: 500s, > 2 min stalls) |
| Selective-coding fallback | **Adopted** as confidence routing (see Resolution), together with the pre-flight stress test |

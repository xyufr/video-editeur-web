# Implementation progress

Branch `web-port`; commits are local only (not pushed). Deployed to https://video-editeur.vanves.workers.dev on 2026-12-20 (custom domain not configured).

| # | Milestone | State | Commit |
|---|---|---|---|
| 1 | Inspect native app, porting analysis | done | — |
| 2 | Scaffold (Vite, React, strict TS, Tailwind, Radix, Zustand, Vitest, Playwright, Wrangler); port SubtitleCore + CoreChecks | done | 0aad447 |
| 3 | Shared render / audio / export engine, media probing | done | 4a7f12d |
| 4 | Editor UI, state, local AI, PWA shell | done | 839cc70 |
| 5 | FR/ZH translations, i18n check, dist checks, first export E2E | done | 449b680 |
| 6 | Editor, offline, privacy and AI E2E; fixes found by them | done | 231f43e |
| 7 | Local AI fixes (pinned revision lookup, language detection), peak normalization | done | aaa4ab7 |
| 8 | Docs, WebCodecs banner, Wrangler telemetry off, screenshots | done | (this commit) |

## Test status (Chrome 159, macOS)

* `npm test`: 92 unit tests pass (core / CoreChecks port and engine).
* `npm run test:e2e`: 20 tests pass, covering the 22 required scenarios (some tests cover two).
* `E2E_AI=1 … ai.spec.ts`: passes (Whisper tiny + OPUS-MT fr→en, WASM).
* `npm run typecheck`, `npm run lint` (ESLint + i18n completeness): clean.
* `npm run build`: `check-dist` passes. `wrangler deploy --dry-run`: passes.

## Bugs found and fixed by testing (this phase)

* The subtitle language guess ignored `english.vtt` (a name without a separator).
* An explicit Save did not record the project to restore after a reload; only autosave did.
* Model files were looked up under `resolve/main` instead of the pinned revision, so transcription failed.
* Transformers.js silently forced English for *auto*, which translated French speech instead of transcribing
  it. Real language identification was added.
* Transcribing offline media returned nothing instead of an error.
* Music volume UI allowed 200 % while the project format allows 100 %.

## SMaLL-100 FR/ZH/EN integration (2026-12-20) — checkpoint

Rollback target before this work: Worker `video-editeur`, version `7b38dbed-a2f7-4b52-8971-e4d6a70eddfa`
(build `9d28a4e3d9d3`), custom domain `video-editor.xyufr.com` (attached in the dashboard, now pinned in
`wrangler.jsonc`).

| Step | State |
|---|---|
| ZIP + manifest SHA-256 verified; package Node test 8/8 | done |
| `scripts/install-small100.mjs` (from ZIP), `scripts/verify-small100-model.mjs`, `_headers` rules (since replaced by `install-models.mjs` / `verify-models.mjs`) | done |
| `src/ai/small100/*` (meta, store OPFS/IDB, download manager, provider, segment, translate), worker | done |
| UI: model card, engine selector, Translate resume/protection, Bilingual tab + menu, Inspector retranslate | done |
| Unit tests (121 in total, SMaLL-100 suites included) + real-model Node regression | pass |
| Production build + browser E2E (download, translate, offline, privacy, recovery) | pass (local 30/30) |
| Deploy + live verification | done: `34a7ee75-93e3-46cb-ae75-15c64b671f3a`, live E2E 8/8, verify:small100 passed |
| Docs SMALL100_* | done (INTEGRATION, DEPLOYMENT, VALIDATION) |

## Fully self-hosted local AI: Whisper small WebGPU + SMaLL-100 (2026-12-20)

Rollback target before this work: version `5d19810c-564c-47dc-b6cb-ea4442184266` (build `328cb9d0ac1f`).

| Step | State |
|---|---|
| Whisper package: ZIP SHA-256 measured, package `verify.py` (24 chunks, 489 590 483 B) | done |
| `scripts/models.config.mjs`, `install-models.mjs`, `verify-models.mjs` (dist + live), catalog, `_headers` | done |
| Generic model manager/store (`src/ai/models/`), SMaLL-100 moved onto it | done |
| Whisper worker + provider (encoder WebGPU FP16 + decoder WASM; CPU-only mode); see WHISPER_WEBGPU.md for why | done |
| Hugging Face removed from runtime and CSP; legacy models import-only | done |
| AI → Models: recommended bundle, Whisper card with GPU test, diagnostics, offline panel | done |
| Bilingual workflow: mode/scope options, Whisper release before SMaLL-100, elapsed/ETA, retry missing | done |
| Bilingual layout: collision avoidance (shared preview/export), swap FR/ZH positions | done |
| Unit tests (models.test.ts + existing) | 132 pass |
| E2E: whisper.spec (7), ai.spec (2), bilingual.spec (1), small100.spec, existing suites | see PRODUCTION_VALIDATION.md |
| Docs: LOCAL_AI_ARCHITECTURE, MODEL_INSTALLATION, MODEL_STORAGE, WHISPER_WEBGPU, SMALL100_TRANSLATION, OFFLINE_MODE, CLOUDFLARE_DEPLOYMENT, PRODUCTION_VALIDATION | done |

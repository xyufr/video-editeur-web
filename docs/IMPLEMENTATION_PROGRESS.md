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
| `scripts/install-small100.mjs` (from ZIP), `scripts/verify-small100-model.mjs`, `_headers` rules | done |
| `src/ai/small100/*` (meta, store OPFS/IDB, download manager, provider, segment, translate), worker | done |
| UI: model card, engine selector, Translate resume/protection, Bilingual tab + menu, Inspector retranslate | done |
| Unit tests (121 in total, SMaLL-100 suites included) + real-model Node regression | pass |
| Production build + browser E2E (download, translate, offline, privacy, recovery) | pass (local 30/30) |
| Deploy + live verification | done: `23392d51-fa53-4600-962b-77534b0e8f26`, live E2E 8/8, verify:small100 passed |
| Docs SMALL100_* | done (INTEGRATION, DEPLOYMENT, VALIDATION) |

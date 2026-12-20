# Production validation — 2026-12-20

* Worker `video-editeur`, custom domain https://video-editor.xyufr.com (also https://video-editeur.vanves.workers.dev)
* New version **`b11493ac-d55b-4fa9-8dec-e2036163dd52`** (build `14cbb47c87a5`). Previous: `5d19810c-564c-47dc-b6cb-ea4442184266`.
* Upload: 58 changed files (294 already present). 353 files in total, 788.2 MiB, largest file 20.6 MiB (limit 25 MiB).
* Test machine: Mac mini Apple M2 Pro, Chrome (Playwright `channel: chrome`, `--enable-unsafe-webgpu`), WebGPU adapter
  `apple / metal-3`, `shader-f16` available. Fresh, isolated profiles; no user profile touched.

## Static files (`npm run verify:production`): PASSED

Both manifests match their pinned SHA-256. All 24 + 19 chunks and every reconstructed file match their SHA-256.
Pinned encoder/decoder sizes and hashes match. SMaLL-100 vocabulary has 41 700 pieces. Runtime files are valid
WASM. Chunks are served `public, max-age=31536000, immutable`, with CORP `same-origin` and no content-encoding.
`catalog.json` is `no-cache` and lists the 739 147 284-byte bundle. A missing file returns an SPA HTML fallback,
which the app rejects. The test page CSP is same-origin only.

## Browser E2E against production: 38 / 38 passed

| Suite | Result | Notes |
|---|---|---|
| whisper.spec (A, B, 3 languages × forced/auto, music, 46 s, portrait/two clips/trim, D+F offline + privacy) | 7/7 | bundle download + verification 24.7 s; model load 2.5 s; 46 s French in 30.9 s (RTF 0.67); offline bilingual pipeline 9.4 s |
| small100.spec (management, recovery, 8 regression sentences, translation, offline, privacy) | 6/6 | |
| bilingual.spec (one click, edit, restyle, save/reload, MP4 + SRT export) | 1/1 | |
| ai.spec (legacy import-only, no HF; Whisper CPU-only + SMaLL-100 FR→EN) | 2/2 | |
| offline-privacy.spec | 2/2 | |
| editor.spec + export.spec | 20/20 | existing features |

Locally (vite preview): unit tests 132/132; all E2E specs pass on the final build.

## Measurements (production, this machine)

| Metric | Value |
|---|---|
| App visible, first visit / repeat visit | 201 ms / 83 ms |
| Recommended bundle download + verification | 24.7 s (739 MB) |
| Whisper model load from OPFS (cached) | 2.3–2.7 s |
| Whisper, 6 s clip incl. load (GPU encoder + CPU decoder) | ≈ 7.4 s |
| Whisper, 46 s French incl. load | 30.9 s (RTF 0.67) |
| Whisper CPU-only, 6 s clip, model already loaded | 13.8 s |
| SMaLL-100 (earlier measurement) | cold first sentence 969 ms, warm 244–373 ms; 10/100/500 cues 4.0/41.5/208 s; ≈403 MB |

## Findings

* **Whisper FP16 decoder on WebGPU gives wrong output on this machine** (Apple Metal 3). The app runs the encoder on
  WebGPU and the decoder on WASM, and says so in the UI (see WHISPER_WEBGPU.md). The package's own standalone test page
  (`/models/whisper-small/webgpu-fp16/v1/`) is deployed unchanged and still puts both graphs on WebGPU. It loads,
  but its transcripts are not reliable on this machine.
* Cloudflare injects an inline "challenge-platform" script into HTML responses (a zone bot-detection setting). The
  site's CSP blocks it (4 console errors per page). The app is not affected, and the zone setting was not changed.
* Not verified: other GPUs (NVIDIA/AMD/Intel, Windows/Linux/Android), where the WebGPU decoder may or may not work;
  Safari and Firefox WebGPU.

## Rollback

`npx wrangler rollback 5d19810c-564c-47dc-b6cb-ea4442184266` (previous production; uses SMaLL-100 + Hugging Face legacy
downloads).

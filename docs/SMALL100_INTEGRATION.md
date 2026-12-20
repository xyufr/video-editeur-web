# SMaLL-100 FR / ZH / EN: integration

> **Release 2 (2026-12-20):** the site now serves `SMaLL100-Cloudflare-v2.zip` from `/models/small100-fr-zh-en/v2/`. This page describes release 1; see [SMALL100_TRANSLATION.md](SMALL100_TRANSLATION.md).

A custom compressed SMaLL-100 (knowledge distillation, French–Chinese–English fine-tuning, vocabulary pruned to
41,700 pieces, INT8) gives **direct** translation in all six directions between French, Chinese and English,
with no English pivot. It runs entirely in the browser with ONNX Runtime Web (WASM, single thread). It is not a
Transformers.js pipeline: the supplied `translator.mjs` does the BPE tokenization, external embedding lookup,
the encoder / decoder / output-projection graphs and greedy decoding with a target-language prefix.

## Architecture

```
UI (React)                         main thread                               worker (module)
──────────────────────────────     ─────────────────────────────────────     ───────────────────────────────────
Small100Card  ──download()──────▶  Small100Manager (download.ts)              src/workers/small100.worker.ts
  progress, pause, resume,           manifest → space check → ≤3 parallel      ├ import runtime/ort.wasm.min.mjs
  cancel, retry/repair, delete,      fetches → size + SHA-256 per chunk         ├ import translator.mjs (supplied)
  import, update, test              → ChunkStore (OPFS | IndexedDB)            ├ chunks from ChunkStore only
Translate / Bilingual panels         → verify every reconstructed file          ├ verify size + SHA-256 per file
Inspector "Retranslate"            Small100Provider (provider.ts)  ◀────────▶ └ create(ort, load) once, queue
  └ translateCuesSmall100            one worker, ids, timeout, cancel,
     (translate.ts, segment.ts)      recovery, idle unload (5 min)
  └ mergeTranslations (state/translation.ts): one undo step
```

| Module | Role |
|---|---|
| `src/ai/small100/meta.ts` | id, version, paths, pinned manifest SHA-256, limits, manifest parsing |
| `src/ai/small100/store.ts` | `ChunkStore`: OPFS `vew-models/small100-fr-zh-en/v1/`, IndexedDB `vew-small100` fallback; install record |
| `src/ai/small100/download.ts` | `Small100Manager`: download, pause/resume/cancel, repair, import, delete, update, runtime warm-up |
| `src/workers/small100.worker.ts` | loads ORT + translator from the static directory, model data from local storage only |
| `src/ai/small100/provider.ts` | typed `TranslationProvider` over the worker (`initialize`, `translate`, `dispose`) |
| `src/ai/small100/segment.ts` | splitting, dialogue lines, speaker labels, Chinese punctuation, review flags |
| `src/ai/small100/translate.ts` | text and cue translation (direct, truncation retry, partial results on cancel) |
| `src/state/translation.ts` | engine choice, which cues to translate, how results enter the project |
| `src/ui/dialogs/Small100Card.tsx`, `aiShared.tsx`, `BilingualPanel.tsx` | UI |

The supplied `worker.mjs`, `loader.mjs` and `index.html` are deployed unchanged for the standalone test page.
The app uses its own worker because it must read chunks from persistent storage instead of the network.

## Model files

`/models/small100-fr-zh-en/v1/` (static assets, byte-identical to the package):
`manifest.json`, `worker.mjs`, `translator.mjs`, `loader.mjs`, `index.html`, `README.txt`,
`runtime/ort.wasm.min.mjs`, `runtime/ort-wasm-simd-threaded.mjs`, `runtime/ort-wasm-simd-threaded.wasm`
(11.9 MB), and 19 chunks: `encoder.onnx.part001–008`, `decoder.onnx.part001–003`, `embedding.u8.part001–003`,
`project.onnx.part001`, `positions.bin.part001`, `scales.f32.part001`, `vocab.json.part001`,
`bpe.json.part001`. Total model data 249,556,801 bytes (249.6 MB / 238.0 MiB), largest file 20 MiB.

In Git, `public/models/` and `docs/model/` are ignored. `npm run small100:install` (also run by
`prepare-assets` on every build) checks the ZIP's size and SHA-256, extracts only that directory and verifies it.

## Download and cache

* Nothing is fetched until the user confirms the download dialog (size, memory, languages, backend, licence,
  host). Opening the Models tab only reads the 5 KB manifest to show the real size.
* The manifest's own SHA-256 is pinned in the app (`SMALL100_MANIFEST_SHA256`). Each chunk is fetched with
  `cache: 'no-store'`, which keeps no second copy in the HTTP cache. A response with `text/html` (the SPA fallback
  for a missing file) is rejected. Size and SHA-256 are checked before the chunk is stored. A bad transfer is
  retried up to 3 times.
* Progress counts real bytes, in flight and stored: percentage, speed (4 s window), bytes left, ETA and chunks.
* **Pause** aborts the transfers and keeps verified chunks. **Resume** fetches only missing chunks.
  **Cancel** deletes what was downloaded. A partly written chunk is re-hashed on the next run (interrupted-write
  recovery).
* After all chunks, every logical file is rebuilt from storage and checked. Only then is `installed` written.
  If a file fails, only its bad chunks are removed, and **Repair** fetches only those.
* The worker verifies every file again when it loads. If it finds corruption, it reports the chunks, the
  manager un-verifies them, and the card offers *Repair (n chunks)*.
* `navigator.storage.estimate()` is checked before downloading (5 % headroom), and the card shows usage.
  `QuotaExceededError` becomes a clear message. Nothing is ever deleted to make room.
  `navigator.storage.persist()` is requested.
* **Delete** removes every version from OPFS and IndexedDB. Projects, subtitles and other models are untouched.
  **Import** accepts the model folder: each chunk is checked against the manifest.

## Offline

The service worker precaches the app shell, including the bundled `small100.worker-*.js`. It caches on first
use the model's runtime files (`translator.mjs`, ORT `.mjs`/`.wasm`, `manifest.json`), which are requested once
right after installation. It **never** caches `*.partNNN`. The install record (with its manifest) is in OPFS,
so loading offline needs no network. App updates change the shell cache only. The model cache is keyed by
model version, so a UI update never invalidates it.

## Translation

* Engine setting (remembered): **Automatic** (SMaLL-100 if installed, otherwise OPUS-MT if its models are
  installed), **SMaLL-100** (never silently replaced), **OPUS-MT**.
* Only the subtitle text is sent to the model (no prompt). `lang` is the target language.
* Consecutive Whisper fragments of one sentence are translated together (≤ 200 characters) and split back over
  their cues. Pieces sent to the model are ≤ 160 characters (limits: 256 characters, 256 tokens, 48 steps).
  A truncated piece is halved at the best boundary and retried, up to depth 2.
* Dialogue cues (`- …` lines) and speaker labels (`MARIE :`, `[Narrateur]`) are translated line by line, with the
  prefix kept.
* Optional formatting: ASCII `, ! ? ; :` after a Chinese character become full-width. The raw model output is
  tested separately.
* Review flags on the cue (`review`): `unknown`, `truncated`, `repeated`, `numbers`. They show in the inspector,
  with *Mark as reviewed*. Empty output leaves the cue untranslated. Nothing is invented or silently dropped.
* Each new cue keeps its source's timing, has `sourceID` (link) and `mt` (the machine text). A cue whose
  `text ≠ mt` is a hand edit. Batch retranslation keeps it unless *Also overwrite … edited by hand* is ticked.
  *Retranslate from source* asks before replacing an edit.
* *Only subtitles without a translation (resume)* continues an interrupted batch. A cancelled batch keeps the
  cues it finished.

## One-click bilingual subtitles

*AI → Generate bilingual subtitles…* (or the *Bilingual subtitles* tab). The defaults are French → Chinese, the
best installed Whisper (Whisper small WebGPU is preferred) and SMaLL-100. The steps are: preparing audio →
loading Whisper → transcribing → (Whisper worker terminated) → loading the translation model → translating
*n / N* → creating tracks → completed. The French cues are committed as soon as they exist, so cancelling the
translation keeps them. If source subtitles exist, *Use the existing … subtitles* skips transcription and
translates only what is missing.

## Version upgrades and replacing the model

1. Put the new release in a new directory, `models/small100-fr-zh-en/v2/`. Never change `v1` in place.
2. Update `SMALL100_VERSION`, `SMALL100_MANIFEST_SHA256` and `SMALL100_BYTES_HINT` in `meta.ts`, the expected
   values in `scripts/models.config.mjs` (used by `scripts/verify-models.mjs` and `scripts/install-models.mjs`, including the ZIP hash and size).
3. Users with v1 see *A new version of the model is available* and *Update*. v1 is removed only after v2 is
   completely installed and verified.
4. Run `npm run build` (verifies dist), the unit and E2E tests, deploy, then
   `npm run verify:small100 -- --base-url https://video-editor.xyufr.com`.

## Browser compatibility

Verified with Chrome 159 on macOS (M2 Pro), and with Chromium 140 by the package author. It needs module
workers, WebAssembly SIMD and SubtleCrypto. OPFS is used where `createWritable` exists (Chrome/Edge,
recent Safari and Firefox). IndexedDB is used otherwise. Safari and Firefox have not been tested.

## Known limitations

* CPU only (WASM, 1 thread): about 0.25–0.4 s per subtitle on an M2 Pro. WebGPU and multithreading were not
  investigated; the verified configuration is kept.
* The 48-token output limit: very long single sentences rely on splitting.
* The Cloudflare SPA fallback answers a missing model path with `index.html` and status 200. The app detects
  this; a plain HTTP client would not.
* Translation quality matches the package's own tests. These check consistency, not correctness in context.
  Review the flagged cues.

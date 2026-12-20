# Local AI models

All inference runs in a dedicated Web Worker (`src/workers/ai.worker.ts`) with Transformers.js 4.3 on ONNX
Runtime Web. No audio, video or text leaves the browser. Models are **never downloaded automatically**. The user
opens *AI → Models*, clicks *Download…*, and confirms a dialog showing:

* the model name and revision;
* the download size and estimated memory;
* the languages and the backend;
* the licence and the download source.

> **Update:** the recommended models are now Whisper small (WebGPU FP16) and SMaLL-100, both served from this site
> (see [LOCAL_AI_ARCHITECTURE.md](LOCAL_AI_ARCHITECTURE.md)). The models below are **local-import only**: copies
> already installed keep working, but nothing is downloaded from Hugging Face any more (the CSP forbids it).

Imported files are stored in Cache Storage `vew-models-v1`, separate from the app shell cache. They can be deleted
one by one, and the storage used is shown.

Inside the worker, every model request is answered from that cache. A missing file gets a local 404, never a
network fetch.

## Catalogue (pinned revisions)

| Model | Task | Revision | WASM (q8) | WebGPU (fp16) | Licence |
|---|---|---|---|---|---|
| onnx-community/whisper-tiny | Speech → text, fr/en/zh + auto | ff41770 | 41.6 MB | 75.2 MB | Apache-2.0 (OpenAI Whisper weights) |
| onnx-community/whisper-base | idem | 27a07b4 | 76.0 MB | 141.9 MB | Apache-2.0 |
| onnx-community/whisper-small | idem | 36050c4 | 240.2 MB | 465.4 MB | Apache-2.0 |
| Xenova/opus-mt-fr-en | Translation | 6b166a1 | 107.9 MB | — | Apache-2.0 (Helsinki-NLP) |
| Xenova/opus-mt-en-fr | Translation | 2872620 | 107.9 MB | — | Apache-2.0 |
| Xenova/opus-mt-en-zh | Translation | 046f55a | 114.0 MB | — | Apache-2.0 |
| Xenova/opus-mt-zh-en | Translation | 39d480d | 114.0 MB | — | CC-BY-4.0 |
| **SMaLL-100 FR/ZH/EN v1** (custom) | Direct translation, all 6 directions between fr/zh/en | manifest `03c1aa8d…` | 249.6 MB (238.0 MiB), INT8 | — | MIT (base model alirezamsh/small100) |

SMaLL-100 is not a Transformers.js model and is not downloaded from Hugging Face: it is served from this site's
static assets and runs in its own worker. See [SMALL100_INTEGRATION.md](SMALL100_INTEGRATION.md).

Sizes are the byte counts of the pinned files (checked against the Hugging Face API when the catalogue was
written). Licences come from the model cards.

## Translation routes

| Pair | Route |
|---|---|
| fr → en, en → fr, en → zh, zh → en | direct |
| fr → zh | SMaLL-100: **direct**. OPUS-MT: fr → en → zh (**English pivot**, shown in the UI before running) |
| zh → fr | SMaLL-100: **direct**. OPUS-MT: zh → en → fr (**English pivot**) |

The *Translation engine* setting (Automatic / SMaLL-100 / OPUS-MT) is remembered locally. Automatic uses
SMaLL-100 when it is installed; an explicit SMaLL-100 choice is never replaced by OPUS-MT.

There is no maintained fr↔zh OPUS-MT model, so pivoting through English loses some nuance. The dialog says so.
Translated cues keep the source timing, order and a `sourceID` link to the source cue. Empty model output is left
untranslated and counted, never invented.

## Transcription pipeline

1. The main video track (and layers) is mixed **without music** to 16 kHz mono, using the editor's own mixer.
   Speed, trims and mutes therefore apply.
2. The audio goes to the worker in 30 s windows with 5 s of overlap, one window at a time to bound memory.
   Silent windows are skipped, because Whisper invents text on silence.
3. **Language detection** (*auto*): Transformers.js does not implement Whisper language identification. It
   silently defaults to English, which turns French speech into an English *translation*. The worker therefore
   runs one decoder step after `<|startoftranscript|>` on the first window with sound and compares the `<|fr|>`,
   `<|en|>` and `<|zh|>` logits, as openai/whisper's `detect_language` does but limited to those three. The
   result is then forced for every window.
4. Overlapping windows are reconciled (`reconcileChunks`), and known hallucinated credit lines are removed
   (ported list from the native app). The result becomes cues with integer-ms half-open intervals.
5. Cancel terminates the worker immediately. Retry starts a fresh worker.

Backend: WebGPU (fp16, asyncify ONNX build) when `navigator.gpu` gives an adapter and the WebGPU variant is
downloaded, otherwise WASM (q8). WASM uses threads only when the page is cross-origin isolated; otherwise it is
single-threaded.

## Verification

`tests/e2e/ai.spec.ts` (opt-in: `E2E_AI=1`, downloads about 150 MB) uses a synthetic French speech fixture
(macOS `say`). It downloads Whisper tiny and OPUS-MT fr→en through the consent dialog, transcribes with *auto*,
translates, and checks:

* the transcript contains the spoken words;
* the language is detected as French;
* translations keep the source timing and IDs;
* (historical) every cross-origin request was a GET to huggingface.co / hf.co with no body. The current `ai.spec.ts` checks that no request leaves this origin.

Observed in Chrome on this Mac (whisper-tiny, WASM): "Bonjour à tous. Aujourd'hui, nous allons parler de la vie
de Paris. C'est une très belle ville." (the audio says "ville" where tiny heard "vie"). That took about 1.6 s for
8 s of audio, with the model already loaded.

WebGPU inference was **not verified**: the test machine's headless Chrome has no WebGPU adapter.

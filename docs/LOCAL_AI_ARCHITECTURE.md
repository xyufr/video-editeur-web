# Local AI architecture

Everything runs in the browser. Model files come only from this site's static assets, and no audio, video,
subtitle or project data is ever sent anywhere. There is no cloud fallback.

```
UI (React)                      main thread                          workers (one per model, never shared)
──────────────────────────────  ───────────────────────────────────  ─────────────────────────────────────
AI → Models: ModelHub.tsx       ModelManager (src/ai/models/)        whisper.worker.ts
  recommended bundle            · manifest pinned by SHA-256           Transformers.js 3.7.6 (bundled in the
  model cards, diagnostics        (registry.ts)                        package) + ONNX Runtime Web JSEP
  offline status                · ≤3 parallel chunk downloads          encoder WebGPU FP16, decoder WASM
AI → Transcribe / Translate /   · SHA-256 per chunk + per file       small100.worker.ts
  Bilingual                     · OPFS store (IndexedDB fallback)      supplied translator.mjs + ORT Web
                                WhisperProvider (src/ai/whisper/)      WASM INT8, 1 thread
                                Small100Provider (src/ai/small100/)  ai.worker.ts (legacy, import only)
                                client.ts: audio mix → 16 kHz mono     Whisper tiny/base/small, OPUS-MT
                                  windows → cues
```

* **Registry** (`src/ai/models/registry.ts`): id, version, path, pinned manifest SHA-256, sizes, runtime files.
  The same values are pinned in `scripts/models.config.mjs`, which installs and checks the static files.
* **Manager** (`src/ai/models/manager.ts`): the generic download/verify/repair/delete state machine shared by
  both models (see [MODEL_STORAGE.md](MODEL_STORAGE.md)).
* **Providers**: each owns one worker, with timeouts, cancellation (which terminates the worker), crash
  handling, and release after 3 minutes idle. Before SMaLL-100 starts, the bilingual workflow releases Whisper's
  GPU session.
* **Capabilities** (`src/ai/models/capabilities.ts`): secure context, WebGPU adapter, `shader-f16`, buffer
  limits, WASM SIMD, OPFS, cross-origin isolation, storage quota. Diagnostics show these as they are: the UI
  never claims the GPU for work done on the CPU.
* **Legacy models** (Whisper tiny/base/small q8/fp16, OPUS-MT) are import-only. Copies already installed keep
  working. Nothing is downloaded from Hugging Face: the CSP `connect-src` is `'self' blob: data:`.

Related: [WHISPER_WEBGPU.md](WHISPER_WEBGPU.md), [SMALL100_TRANSLATION.md](SMALL100_TRANSLATION.md),
[MODEL_INSTALLATION.md](MODEL_INSTALLATION.md), [OFFLINE_MODE.md](OFFLINE_MODE.md),
[CLOUDFLARE_DEPLOYMENT.md](CLOUDFLARE_DEPLOYMENT.md), [PRODUCTION_VALIDATION.md](PRODUCTION_VALIDATION.md).

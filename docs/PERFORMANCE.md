# Performance

Only numbers measured on real runs are reported here. Machine: Apple M2 Pro, macOS, Chrome 159 (Playwright,
headless). The source is `landscape.mp4` (1280×720, 30 fps, 6 s, H.264 + AAC) with French subtitles burned in.
Times are wall-clock from clicking *Export* to the finished download, dialog included.

| Export | Output | Time |
|---|---|---|
| MP4 H.264 + AAC | 1920×1080, 6 s | 1.4 s |
| MP4 H.264 + AAC | 3840×2160, 6 s | 3.9 s |
| WebM VP9 + Opus | 1920×1080, 6 s | 1.1 s |
| MP4 HEVC + AAC | 1920×1080, 6 s | 1.4 s |
| MP4 AV1 + AAC | 1920×1080, 6 s | 1.5 s |

Whisper tiny (WASM, single-threaded unless cross-origin isolated): 8 s of French speech transcribed in about
1.6 s once the model was loaded (the first run also loads the runtime and model).

These are single runs on one machine, not benchmarks. Expect much slower exports on machines without hardware
encoders and for long or many-layer timelines.

## Design choices for performance

* **Startup:** initial JS + CSS is about 1.3 MB uncompressed (checked by `scripts/check-dist.mjs`). The AI
  runtime (Transformers.js, the ONNX Runtime wasm) loads only when an AI job starts. The AAC WASM encoder loads
  only when needed.
* **Decoding:** one forward iterator per clip; seeks only on jumps. Frames are closed right after upload, and
  `globalThis.__vewStats` counts open inputs and picture sources. The "memory cleanup" E2E test asserts they
  drop back after clips and projects are removed.
* **Audio:** windowed decoding (≤ 30 s per reader). Preview schedules 500 ms chunks 1.5 s ahead.
* **Timeline:** canvas drawing limited to the visible range. Thumbnails and waveforms are cached per file and
  computed in a worker.
* **Preview quality** Full/½/¼ renders the preview at that fraction of the output size. Auto renders at the
  size the preview occupies on screen (device pixels), capped at the output size.
* **Export** runs in a worker when OffscreenCanvas + WebGL2 are available there, with backpressure from the
  encoder queue and writes streamed to disk.

# Browser compatibility

The app detects capabilities at runtime (`src/engine/capabilities.ts`, shown in *Settings → Diagnostics*) and
degrades instead of failing.

| Capability | Used for | Fallback when missing |
|---|---|---|
| WebCodecs `VideoDecoder`/`AudioDecoder` | decoding | Required. Without it a banner says videos cannot be decoded or exported (old browsers). |
| WebCodecs encoders | export | Formats the browser cannot encode are disabled. AAC → bundled WASM AAC encoder. |
| WebGL2 | compositor | Canvas2D compositor (basic colour subset, no LUT). |
| OffscreenCanvas in workers | export in a worker | Export runs on the main thread. |
| WebGPU | Whisper fp16 | WASM (q8). |
| `crossOriginIsolated` (COOP/COEP) | multi-threaded WASM | Single-threaded WASM. |
| File System Access (`showOpenFilePicker`, `showSaveFilePicker`, handles) | reopening media after reload, direct save | `<input type=file>`. Media must be re-imported after reload; export goes to OPFS, then a download. |
| OPFS | export staging | In-memory buffer, then download. |
| Service worker, Cache Storage | offline shell, model cache | Online only; models cannot be stored. |

## Tested

| Browser | OS | Result |
|---|---|---|
| Google Chrome 159 | macOS 26 (Apple Silicon) | All 20 core E2E tests and the opt-in AI test pass. Manual checks in the in-app browser pane. |

## Expected but not tested

Not tested because no automation was available on the build machine:

* **Edge (Chromium)**, Windows/macOS: same engine as Chrome, so the same feature set is expected. Windows
  hardware encoders not verified.
* **Chrome on Windows**: expected to work. H.264 encoding uses Media Foundation; HEVC depends on hardware.
* **Safari 17+**: WebCodecs and OPFS exist; no File System Access pickers (media must be re-imported after a
  reload); VP9/AV1 encoding varies by version and hardware, and unsupported formats are disabled; WebGPU
  available in recent versions.
* **Firefox 130+**: WebCodecs exists (desktop); no File System Access pickers; H.264 encoding depends on the OS;
  WebGPU is behind flags on some platforms, so WASM is used.

These rows are **unverified**. Use *Settings → Diagnostics* in the target browser to see what it reports.

# Video Éditeur — Performance Test Plan & Results (`PERFORMANCE_TESTS.md`)

This document describes every test scenario (A through H), how to reproduce the automated benchmarks and E2E suites locally, and the exact verified results observed on macOS Google Chrome (Apple Mac mini M2 Pro, 16 GB Unified Memory).

---

## 1. Automated Verification Suites Run

| Suite | Command | Result |
| :--- | :--- | :--- |
| TypeScript Strict Check | `npm run typecheck` | **PASS (0 errors)** |
| ESLint + i18n Key Parity | `npm run lint` | **PASS (0 warnings, 755 keys, 0 missing FR/ZH)** |
| Unit Tests (6 files, 141 tests) | `npm test` | **PASS (141/141)** — includes `tests/unit/perf.test.ts` + real SMaLL-100 WASM inference |
| Production Build + Model Verify | `npm run build` | **PASS** — `check-dist` (largest 20.6 MiB ≤ 25 MiB) + `verify-models` (all 43 chunks SHA-256 match) |
| Playwright E2E Core/Export/Offline | `npx playwright test tests/e2e/editor.spec.ts tests/e2e/export.spec.ts tests/e2e/offline-privacy.spec.ts` | **PASS (27/27 in 44.3 s)** |
| Playwright E2E Performance Monitor | `npx playwright test tests/e2e/perf-monitor.spec.ts` | **PASS (1/1 in 3.5 s)** |

---

## 2. Scenario Matrix & Observed Results

### Scenario A — Mixed Landscape 30fps + Portrait 25fps Multi-Clip (Production Pattern)
- **Setup**: `tests/fixtures/generated/landscape.mp4` (1280×720, 30fps, H.264 + AAC) + `portrait.mp4` (1080×1920, 25fps, H.264 + AAC), WebGL 2, Auto preview quality, exported to MP4 H.264 + AAC.
- **Verified Results**:
  - `Content FPS` accurately tracked **28.2 / 30 fps** on 30fps clip and **24.6 / 25 fps** on 25fps portrait clip while `UI FPS` stayed at **60.2 fps** (never falsely reporting 60fps for 25fps video).
  - Frame Render Time P50 **0.25–0.33 ms**, P95 **0.67–1.03 ms**, GPU Composite Time **0.18–0.21 ms** (WebGL 2 timer query), **0.00% dropped frames**.
  - Export of 270 frames completed in **960.8 ms (281.0 fps, 9.37× realtime)** and passed `ffmpeg -v error -xerror -f null -`.

### Scenario B — 1080p 60fps 10-Minute Split & Continuous Scrub
- **Status**: **Partially verified** (rapid 20-point ruler seek latency measured at **P50 33.34 ms / P95 34.25 ms** on synthetic fixtures; 10-minute 1080p60 real-media soak requires a local 1080p60 10-minute test file not bundled in `tests/fixtures/generated/`).
- **How to reproduce locally with a 1080p60 clip**:
  1. Generate a synthetic 10-minute 1080p60 clip:
     ```bash
     ffmpeg -f lavfi -i testsrc2=size=1920x1080:rate=60:duration=600 -f lavfi -i sine=frequency=440:duration=600 -c:v libx264 -pix_fmt yuv420p -c:a aac /tmp/1080p60-10m.mp4
     ```
  2. Open `npm run preview` (`http://localhost:4173`), enable Performance Monitor (`Cmd/Ctrl+Shift+P`, Detailed mode), import `/tmp/1080p60-10m.mp4`, split 10+ times with `S`, scrub continuously across the ruler, and verify `Seek Latency P95 < 150 ms`, `Frame Time P95 < 16.7 ms`, and `Cancelled Requests` incrementing cleanly without stale frame flashes.

### Scenario C — 4K 30fps Multi-Track + Color Grading + Subtitle Burn-In
- **Status**: **Partially verified** (color grading grayscale export, `.cube` 3D LUT export, and bilingual subtitle burn-in verified via `tests/e2e/export.spec.ts`; 4K 30fps multi-track soak requires a local 4K test file).
- **How to reproduce locally**:
  ```bash
  ffmpeg -f lavfi -i testsrc2=size=3840x2160:rate=30:duration=60 -f lavfi -i sine=frequency=440:duration=60 -c:v libx264 -pix_fmt yuv420p -c:a aac /tmp/4k30-60s.mp4
  ```
  Import onto Main + Overlay track, adjust Color sliders + LUT + Subtitles, confirm Auto Quality scales smoothly without oscillation and restores crisp full-res on pause.

### Scenario D — 30-Minute French Video Local AI (Whisper Small WebGPU + SMaLL-100 WASM)
- **Status**: **Partially verified**:
  - Real SMaLL-100 WASM inference verified in `tests/unit/small100-model.test.ts` (**565 ms model load**, **275 ms/cue**, all 8 reference outputs exact match + anti-repetition regression test passed).
  - Model bundle integrity (Whisper Small 24 chunks / 466.9 MiB + SMaLL-100 19 chunks / 238.0 MiB) verified by `npm run models:verify`.
  - Full 30-minute French video live Whisper WebGPU transcription while editing was not executed in headless CI (requires 30-minute speech audio fixture).

### Scenario E — 1,000 Subtitles + 200 Clips + Undo/Redo + Zoom
- **Verified Results (automated in Chrome)**:
  - Committing & rendering **200 video clips + 1,000 FR/ZH subtitles** on the timeline: **24.2 ms**.
  - **10× Undo/Redo roundtrips** on the 1,000-subtitle / 200-clip project: **15.4 ms** (**1.54 ms/operation**).
  - `isDirty()` runs in O(1) via structural reference check.

### Scenario F — Leak & Cleanup Stress Test
- **Verified Results**:
  - `tests/e2e/editor.spec.ts` ("memory cleanup: decoders are released when clips and projects go away") **PASSED** — `openInputs` and `pictureSources` return to 0.
  - `tests/e2e/export.spec.ts` ("export can be cancelled and the app stays usable") **PASSED** — worker terminated, partial OPFS file deleted.
  - `tests/unit/perf.test.ts` verified `captureBaseline()` / `baselineDelta` tracking across resource create/release cycles and `MemoryBudgetManager` priority eviction.
  - Live playback VideoFrame accounting verified **+239 created / -236 released = 3 live** (zero accumulation).

### Scenario G — First Load, Cached Reload & Offline Mode
- **Verified Results**:
  - `tests/e2e/offline-privacy.spec.ts` **PASSED (2/2)**:
    - Zero external network requests leave the origin (`0` external requests, `0` AI bytes downloaded when AI unused).
    - Full app shell, editing, and local MP4 export succeed completely offline after initial visit.

### Scenario H — Real-Time Performance Monitor Overhead & Accuracy
- **Verified Results (3-second playback runs in Chrome)**:

| Monitor Mode | UI FPS | RAF P95 | Timeline Redraws | Long Tasks | JS Heap | Delta vs OFF |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **OFF** | 60.2 | 16.67 ms | 0 | 0 | 19.3 MB | Baseline |
| **Compact** | 60.2 | 16.67 ms | 0 | 0 | 30.7 MB* | **0.00% FPS loss** |
| **Detailed** | 60.1 | 16.67 ms | 0 | 0 | 23.7 MB | **-0.17% FPS · +4.4 MB** |
| **Graph (5 Canvas 2D curves)** | 60.1 | 16.67 ms | 0 | 0 | 22.7 MB | **-0.17% FPS · +3.4 MB** |

*\*Compact run coincided with clip boundary transition to 1080×1920 portrait video before V8 minor GC settled to ~22–23 MB in Detailed/Graph runs.*

- **State & Privacy Assertions Verified**:
  - No media → `IDLE` badge.
  - Media loaded & paused → `PAUSED` badge (instant transition on pause).
  - Playing 25fps clip → `Target FPS: 25 fps`, `Actual Content FPS: ~25 fps`, `UI FPS: ~60 fps` (green/healthy, not misreported as 60fps).
  - Exported MP4 contains pure video/subtitle canvas only (HUD sits on an independent DOM layer outside the WebGL/OffscreenCanvas export pipeline).
  - Exported JSON (`video-editor-performance-YYYYMMDD-HHmmss.json`) verified to contain zero filenames (`landscape.mp4`), zero `local:` paths, and zero subtitle text.

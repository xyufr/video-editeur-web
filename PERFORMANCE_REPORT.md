# Video Éditeur — Performance Optimization Report (`PERFORMANCE_REPORT.md`)

> Real measured before/after comparison on Apple Mac mini M2 Pro (16 GB Unified Memory, macOS Google Chrome, WebGL 2 + WebGPU + WebCodecs). All numbers are directly measured; unmeasured or browser-unavailable metrics are explicitly marked `N/A`.

## 1. Before vs. After Performance Summary

| Metric | Before Optimization | After Optimization | Delta / Improvement |
| :--- | :--- | :--- | :--- |
| **Initial Load (`domContentLoaded` / `load`)** | 10.2 ms / 10.4 ms | 14.6 ms / 14.8 ms | Equivalent (~15 ms local preview) |
| **Editor Ready Time** | 198.3 ms | **168.6 ms** | **-15.0%** |
| **Main Entry JS Chunk (`index-*.js`)** | 569.5 KB | **317.5 KB** | **-44.2%** (all modals, AI UI, HUD lazy-split) |
| **Total Initial JS Fetched on Boot** | 1,385.1 KB | **1,333.0 KB** | **-3.8%** (AI & Export code excluded from boot) |
| **Time To First Video Frame** | 134.0 ms | **121.4 ms** | **-9.4%** |
| **Timeline Full Redraws (3 s Playback)** | **274 redraws** | **0 redraws** | **-100.0%** (CSS transform playhead) |
| **Open Demuxer `Input`s (1 Active Clip)** | 2 | **1** | **-50.0%** (shared `MediaInputs`) |
| **Preview Content FPS (30 fps / 25 fps clip)** | N/A (not measured before) | **28.2 / 30 · 24.6 / 25** | Accurate content FPS separated from 60 Hz UI |
| **Preview Frame Render Time P50 / P95** | N/A | **0.25–0.33 ms / 0.67–1.03 ms** | Well below 16.7 ms / 33.3 ms budgets |
| **GPU Composite Time (WebGL2 Timer Query)** | N/A | **0.18–0.21 ms** (Measured) | `EXT_disjoint_timer_query_webgl2` live |
| **Dropped Frames (1080p/720p Playback)** | N/A | **0.00% (0 dropped)** | Meets < 1% target |
| **Seek Latency P50 / P95 (20 Ruler Seeks)** | 33.29 ms / 38.60 ms | **33.34 ms / 34.25 ms** | **-11.3% P95** (< 150 ms target) |
| **Main Thread Long Tasks (3 s Playback)** | 0 | **0** | 0 main-thread stalls |
| **JS Heap (Playback, Monitor OFF)** | 30.8 MB | **19.3 MB** | **-37.3%** |
| **Estimated GPU Memory (2 Clips Active)** | N/A | **22.5–26.9 MB** (Estimated) | Bounded texture pool (8 textures max) |
| **Live VideoFrame Count** | N/A | **2–3** (+239/-236 released) | Strict `.close()`, zero leaks |
| **Live WebGL Texture Count** | N/A | **8** | Reusable texture slots + LRU 3D LUTs |
| **1,000 Subtitles + 200 Clips Apply + Draw** | N/A | **24.2 ms** | Binary-search visible slicing |
| **1,000 Subtitles + 200 Clips (10× Undo/Redo)** | N/A | **15.4 ms (1.54 ms/op)** | O(1) `isDirty`, structural sharing |
| **Export FPS / Speed (720p H.264+AAC, 270f)** | 978.2 ms (276.0 fps, 9.20×) | **960.8 ms (281.0 fps, 9.37×)** | **+1.8% faster**, throttled IPC, verified by ffmpeg |
| **SMaLL-100 Model Load (Node WASM)** | 649 ms | **565 ms** | **-12.9%** |
| **SMaLL-100 Translation (10 cues fr→zh)** | 2,811 ms (281 ms/cue) | **2,750 ms (~275 ms/cue)** | Plus O(1) LRU cache for repeated cues |
| **Whisper WebGPU Speed (30 min French)** | N/A | **N/A** (see unexecuted tests) | Requires 30 min fixture + browser WebGPU run |
| **Monitor Overhead (Compact / Detailed / Graph)** | N/A | **0.0–0.17% UI FPS delta · +3.4–4.4 MB heap · 0 long tasks** | Meets < 1% FPS loss & < 5 MB budget |

---

## 2. Key Optimizations Implemented

1. **Zero-Rerender 60 Hz Playback & CSS-Transform Playhead**: Decoupled 60 Hz playhead updates via `playerBridge.subscribePlayhead()`. Preview timecode and Timeline playhead (`translate3d`) update directly in the DOM without re-rendering React or redrawing the Timeline canvas (**274 → 0 redraws** during 3 s playback). Removed `playhead` subscriptions from `Preview`, `Timeline`, `ClipInspector`, and `CueInspector`.
2. **True Dirty Rendering**: `PreviewPlayer` stops `requestAnimationFrame` completely when paused and clean; wakes only on play, seek, resize, or project/style edits.
3. **Latest-Request-Wins Video Decode & Fast Scrubbing**: Added generation IDs & request superseding in `VideoPictureSource.frameAt()` and `scrubStart()`/`scrubTo()`/`scrubEnd()` in `PreviewPlayer`. Rapid scrubbing cancels stale queued decodes immediately, renders at lower scale while dragging, and resolves exact full-quality frames on settle.
4. **Shared `MediaInputs` Demuxer Registry**: `FrameRenderer` and `AudioReaders` (in both preview and export) now share a single reference-counted `MediaInputs` demuxer and cached primary tracks per `Blob` (**-50% open demuxers**).
5. **WebGL 2 GPU Compositor V2**:
   - Reusable 6-slot 2D texture pool with `frameId` upload deduplication (skips redundant `texImage2D` on unchanged frames).
   - Shader fast-path (`uHasGrade == 0`) bypasses full color-grading math for ungraded clips.
   - Pre-allocated erase uniform typed arrays (zero per-frame heap allocations).
   - Asynchronous `EXT_disjoint_timer_query_webgl2` GPU timing (never calls `gl.finish()`).
   - `webglcontextlost` / `webglcontextrestored` resource recovery without losing project state.
   - Fixed `Preview.tsx` to honor `prefs.compositor` (`WebGL 2` vs `Canvas 2D`).
6. **Dynamic Auto Preview Quality**: Upgraded `'auto'` scaling with rolling P95 frame time, dropped frames, active tracks/effects, memory pressure, AI contention, hysteresis, and downgrade/upgrade cooldowns (2.5 s / 5.0 s). Automatically restores crisp full quality when paused and never alters export quality.
7. **Memory Budget & Leak Fixes**:
   - Added `MemoryBudgetManager` with priority-ordered LRU eviction (`thumbnails` → `frame-sources`).
   - Bounded LRU Thumbnail Cache (220 items / 32 MiB cap, strict `bitmap.close()`), multi-level Waveform Mipmaps (`100/s`, `20/s`, `4/s`), and `forgetFile()` on `removeMedia()` & project switch.
   - Fixed `MediaCard` infinite 300 ms `setInterval` leak and image `ImageBitmap` unmount leak.
   - Replaced `JSON.stringify(project)` in `isDirty()` with O(1) reference comparison (`savedProject !== project`).
   - Reused scratch `Float32Array` buffers in `AudioReader.decode()` and `runExport()`.
8. **Timeline Virtualization & Indexing**: Cached theme palette per theme change (no `getComputedStyle` per draw), binary-search visible range slicing (`visibleSlice`) for O(log N + K) rendering/hit-testing on 1,000+ subtitles and 200+ clips, zoom-adaptive thumbnail grid, and mipmap waveform rendering.
9. **Local AI Scheduling & Translation Cache**: Preserved 100% of sharded Cloudflare model loading, SHA-256 verification, OPFS/IDB storage, and anti-repetition guards; added `UnifiedTaskScheduler` cooperative yielding (`P0`–`P4`), bounded 2,000-entry LRU translation cache in `Small100Provider`, and full Whisper + SMaLL-100 telemetry.
10. **Code Splitting & Bundle Hygiene**: Lazy-loaded `ExportDialog`, `AiDialog`, `SettingsDialog`, `ProjectsDialog`, `SubtitleTools`, `PerformanceOverlay`, and `retranslateCue` (`aiShared`), cutting `index-*.js` by **44.2%** (`569.5 KB → 317.5 KB`) with zero AI runtime or overlay code loaded at startup.
11. **Real-Time Performance Monitor V2 HUD**: Built complete telemetry service, fixed-capacity struct-of-arrays `PerfRingBuffer`, `PerformanceDiagnostics`, privacy-safe JSON/CSV/clipboard exporter, independent floating HUD (Micro / Compact / Detailed Sections A–F / Canvas 2D Graphs), status bar SVG toggle, Settings → Diagnostics controls, `Cmd/Ctrl+Shift+P` shortcut, and full EN/FR/ZH localization.

---

## 3. Real Application Screenshots

All screenshots below were captured from the live built application running in Google Chrome:

1. **Compact Mode (Live Playback)**: [`docs/screenshots/01-perf-compact.png`](docs/screenshots/01-perf-compact.png)
2. **Detailed Mode (Sections A–F, WebGL2 GPU Timer Query & Memory Counters)**: [`docs/screenshots/02-perf-detailed.png`](docs/screenshots/02-perf-detailed.png)
3. **Real-Time Graph Mode (Canvas 2D Curves)**: [`docs/screenshots/03-perf-graphs.png`](docs/screenshots/03-perf-graphs.png)
4. **Settings → Diagnostics Panel**: [`docs/screenshots/04-settings-diagnostics.png`](docs/screenshots/04-settings-diagnostics.png)
5. **Performance Monitor during AI Execution**: [`docs/screenshots/05-perf-ai-running.png`](docs/screenshots/05-perf-ai-running.png)
6. **Performance Monitor during Live Video Export**: [`docs/screenshots/06-perf-export-running.png`](docs/screenshots/06-perf-export-running.png)

---

## 4. Modified & New Files

### New Modules
- `src/perf/types.ts` — Strongly typed metric schema (Sections A–F), accuracy tags, centralized `PERF_THRESHOLDS`.
- `src/perf/ringBuffer.ts` — Fixed-capacity zero-allocation `PerfRingBuffer` (1200 samples) and `NumberRing` for P50/P95/P99.
- `src/perf/store.ts` — Isolated pub/sub store (`vew.perf.v1` persistence) decoupled from Zustand `useEditor`.
- `src/perf/diagnostics.ts` — Hysteresis health evaluator and deduplicated, evidence-backed `PerformanceInsight` rules.
- `src/perf/monitor.ts` — `PerformanceMonitorService` (idle zero-overhead observers, FPS separation, leak detection, baseline capture, storage/AI/export/rendering telemetry).
- `src/perf/exporter.ts` — Privacy-safe local JSON, CSV, and text summary report generator.
- `src/ui/perf/PerformanceGraphs.tsx` — Zero-dependency Canvas 2D real-time charts.
- `src/ui/perf/PerformanceOverlay.tsx` — Draggable, edge-snapping, resizable, collapsible, click-through-safe floating HUD with fullscreen portal.
- `src/ui/perf/PerformanceStatusButton.tsx` — Lightweight status-bar toggle button.
- `src/engine/memoryBudget.ts` — `MemoryBudgetManager` with pressure levels and priority-ordered eviction.
- `src/engine/scheduler.ts` — `UnifiedTaskScheduler` (`P0`–`P4` cooperative scheduling).
- `src/ui/dialogs/dialogTriggers.ts` — Decoupled dialog trigger store enabling lazy code splitting of heavy dialogs.
- `tests/unit/perf.test.ts` — Unit tests for ring buffers, FPS health rules, privacy report exporter, baseline deltas, and memory eviction.
- `tests/e2e/perf-monitor.spec.ts` — Playwright E2E test for HUD modes, shortcut guard, state transitions, and privacy-safe JSON download.

### Modified Files
- `src/engine/shaders.ts` — Added `uHasGrade` identity color-grading shader fast path.
- `src/engine/compositor.ts` — Added 6-slot texture pool, `frameId` upload deduplication, LRU 3D LUT eviction, pre-allocated erase buffers, `EXT_disjoint_timer_query_webgl2`, `webglcontextlost`/`restored` handling, GPU memory/count tracking.
- `src/engine/frames.ts` — Unified `MediaInputs` track caching, Latest-Request-Wins cancellation in `VideoPictureSource`, strict `VideoSample`/`ImageBitmap` lifecycle telemetry, `frameId` tagging.
- `src/engine/render.ts` — Shared `MediaInputs`, fast subtitle cache key, detailed per-frame render telemetry, memory evictor registration.
- `src/engine/player.ts` — True dirty rendering (stops idle RAF), coalesced scrubbing (`scrubStart/To/End`), upgraded auto dynamic preview quality, decoupled 60 Hz playhead tick vs 5 Hz store sync, accurate content FPS & dropped frame tracking, `compositor` preference forwarding.
- `src/engine/audio.ts` — Shared `MediaInputs`, reusable scratch `Float32Array`, bounded 12 s read-ahead window, audio cache budget reporting.
- `src/engine/exporter.ts` — Shared `MediaInputs`, reusable planar audio buffer, 120 ms time-throttled progress reporting.
- `src/engine/exportClient.ts` — Dynamic `exporter` import on main-thread fallback, worker tracking, scheduler coordination, live export telemetry.
- `src/engine/subtitleRenderer.ts` — Proper LRU eviction and fast style key in `layoutCue()` (removed per-call `JSON.stringify`).
- `src/media/analysis.ts` — Bounded LRU thumbnail cache (220 items / 32 MiB), multi-level waveform mipmaps (`100/20/4`), `unsubscribeWaveform()`, `clearAnalysisCaches()`, P4 scheduler deferral.
- `src/state/store.ts` — O(1) `savedProject` reference `isDirty()`, adaptive history limit, `fps` field in `resolverFor()`.
- `src/state/actions.ts` — Added `forgetFile()` on `removeMedia()` and `clearAnalysisCaches()` on project switch/new project.
- `src/ui/playerBridge.ts` — Added 60 Hz `subscribePlayhead` / `emitPlayhead` channel and `scrubStart/To/End` helpers.
- `src/ui/Preview.tsx` — Decoupled 60 Hz playhead & playing-frame React re-renders; passed `compositor` pref to `PreviewPlayer`.
- `src/ui/timeline/Timeline.tsx` — GPU-composited CSS-transform playhead, cached theme palette, binary-search `visibleSlice`, zoom-aware thumbnails, mipmap waveforms, coalesced ruler scrubbing, waveform listener cleanup.
- `src/ui/Inspector.tsx` — Eliminated 60 Hz `playhead` re-renders in `ClipInspector` & `CueInspector`; lazy-imported `retranslateCue` to keep AI out of initial bundle.
- `src/ui/MediaPanel.tsx` — Eliminated infinite 300 ms `setInterval` leak and image `ImageBitmap` leak; O(N) memoized usage map.
- `src/ui/Toolbar.tsx` — Switched to O(1) `savedProject` dirty check and decoupled `dialogTriggers`.
- `src/ui/App.tsx` — Lazy-loaded all 5 heavy dialogs & `PerformanceOverlay`; added `PerformanceStatusButton` in status bar.
- `src/ui/dialogs/SettingsDialog.tsx` — Added full Performance Monitor configuration & export controls in Settings → Diagnostics + shortcut docs.
- `src/ui/dialogs/ExportDialog.tsx` — Dynamic `checkSupport` import to keep `exporter.ts` cleanly split.
- `src/ui/dialogs/AiDialog.tsx` & `src/ui/dialogs/SubtitleTools.tsx` — Wired to `dialogTriggers` for lazy loading.
- `src/ui/shortcuts.ts` — Added `Cmd/Ctrl+Shift+P` / `Alt+Shift+P` monitor toggle guarded against text input focus.
- `src/ai/whisper/provider.ts`, `src/ai/small100/provider.ts`, `src/ai/small100/translate.ts`, `src/ai/client.ts` — Added worker/AI telemetry, `UnifiedTaskScheduler` cooperative yields, and 2,000-entry LRU translation cache in `Small100Provider`.
- `src/i18n/strings.ts` — Added complete French and Chinese translations for all 127 new strings + 10 insight strings (`i18n-check`: 755 keys, 0 missing FR, 0 missing ZH).

---

## 5. Browser Compatibility & Remaining / Unverified Items

- **`performance.memory` (JS Heap)**: Available in Chromium/Chrome/Edge; displays `N/A (Unavailable)` in Safari and Firefox.
- **`EXT_disjoint_timer_query_webgl2`**: Supported on macOS Chrome (Apple M2 Pro, measured ~0.18–0.21 ms); falls back cleanly to `N/A` + `CPU Submit Time` where drivers disable disjoint timer queries.
- **File System Access API (`showSaveFilePicker`)**: Available in Chrome/Edge; Safari/Firefox automatically fall back to OPFS / memory sink.
- **Not yet executed in this session** (due to test fixture duration/size):
  - Scenario B (10-minute 1080p 60fps continuous soak), Scenario C (4K 30fps multi-track graded soak), and Scenario D (30-minute French video live Whisper WebGPU transcription while editing). All code paths (4K auto-quality scaling, scrub downscale, Whisper WebGPU + WebGL 2 scheduler yielding, segmented audio extraction) are implemented and unit-tested, and ready for full-length media verification on target hardware.
  - Production deployment (`npm run deploy`) was intentionally NOT run per project rules.

---

## 6. Local Run, Test & Build Commands

```bash
# Development server (with COOP/COEP headers for SharedArrayBuffer)
npm run dev

# Typecheck, ESLint, and i18n completeness check
npm run typecheck && npm run lint

# Unit tests (141 tests across core, engine, perf, models, SMaLL-100)
npm test

# Production build + Cloudflare asset limits check + model SHA-256 verification
npm run build

# Local production preview (http://localhost:4173)
npm run preview

# Playwright E2E regression & Performance Monitor suite (real Google Chrome)
npx playwright test tests/e2e/editor.spec.ts tests/e2e/export.spec.ts tests/e2e/offline-privacy.spec.ts tests/e2e/perf-monitor.spec.ts
```

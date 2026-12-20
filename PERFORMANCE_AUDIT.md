# Video Éditeur — Performance Audit (`PERFORMANCE_AUDIT.md`)

> Baseline architecture audit and real measured bottlenecks captured on Apple Mac mini M2 Pro (16 GB Unified Memory, macOS Google Chrome with WebGL 2 + WebGPU + WebCodecs) prior to optimization.

## 1. Architecture & Module Map

| Subsystem | Source Files |
| :--- | :--- |
| Application Bootstrap | `src/main.tsx`, `src/ui/App.tsx`, `vite.config.ts` |
| Media Import & Probing | `src/media/probe.ts`, `src/ui/MediaPanel.tsx`, `src/state/actions.ts` |
| Media Resource Manager & Video Decoder | `src/engine/frames.ts` (`MediaInputs`, `VideoPictureSource`, `ImagePictureSource`) |
| Audio Engine | `src/engine/audio.ts` (`AudioReader`, `AudioReaders`, `mixTimeline`, `mixOutput`), `src/engine/stretch.ts` |
| Playback Engine | `src/engine/player.ts` (`PreviewPlayer`), `src/ui/playerBridge.ts` |
| WebGL 2 & Canvas 2D Renderers | `src/engine/compositor.ts` (`GLCompositor`, `Canvas2DCompositor`), `src/engine/shaders.ts`, `src/engine/render.ts` (`FrameRenderer`) |
| Scene & Subtitle Renderer | `src/engine/scene.ts`, `src/engine/subtitleRenderer.ts`, `src/engine/textLayout.ts`, `src/engine/fonts.ts` |
| Timeline & UI | `src/ui/timeline/Timeline.tsx`, `src/ui/timeline/model.ts`, `src/ui/Preview.tsx`, `src/ui/Inspector.tsx`, `src/ui/Toolbar.tsx` |
| Local AI Engine | `src/ai/client.ts`, `src/ai/whisper/provider.ts`, `src/ai/small100/provider.ts`, `src/ai/small100/translate.ts`, `src/ai/models/manager.ts` |
| Workers | `src/workers/analysis.worker.ts`, `src/workers/export.worker.ts`, `src/workers/whisper.worker.ts`, `src/workers/small100.worker.ts`, `src/workers/ai.worker.ts` |
| Export Pipeline & Sinks | `src/engine/exporter.ts`, `src/engine/exportClient.ts`, `src/engine/sinks.ts` |
| State, Storage & Service Worker | `src/state/store.ts`, `src/state/db.ts`, `src/pwa/sw-template.js`, `public/_headers` |

---

## 2. Measured Pre-Optimization Baseline

Captured on production build (`vite preview`, Google Chrome 1440×900, `landscape.mp4` 1280×720 30fps + `portrait.mp4` 1080×1920 25fps):

| Metric | Baseline Measurement |
| :--- | :--- |
| Initial JS Bundle (fetched on boot) | **1,385.1 KB** (`index`: 569.5 KB, `mediabunny`: 591.2 KB, `react`: 223.4 KB, `rolldown-runtime`: 1.0 KB) |
| Initial CSS | **34.7 KB** |
| Editor Ready Time | **198.3 ms** (`DCL 10.2 ms`, `load 10.4 ms`) |
| Time To First Video Frame | **134.0 ms** |
| Timeline Full Canvas Redraws (3 s playback) | **274 redraws (~91 redraws/sec)** |
| Open Demuxer `Input`s (1 active clip) | **2** (separate `MediaInputs` in video and audio) |
| Playback JS Heap | **30.8 MB** |
| Playback UI RAF FPS / Frame P95 | **60.1 fps / 16.67 ms** |
| Rapid Seek Latency (20 ruler clicks) | **P50: 33.29 ms · P95: 38.60 ms** |
| Export (270 frames, 720p H.264 + AAC) | **978.2 ms (~276.0 fps, 9.20× realtime)** |
| SMaLL-100 Model Load (Node WASM unit bench) | **649 ms** |
| SMaLL-100 Translation (10 cues fr→zh) | **2,811 ms (281 ms/cue, 3.56 cues/s)** |

---

## 3. Confirmed Root-Cause Bottlenecks & Evidence

### P0-1. 60 Hz Full-Tree React Re-Renders & Full Timeline Canvas Redraws During Playback
- **Evidence**: `PreviewPlayer.loop()` invoked `this.events.time(t)` → `useEditor.getState().setPlayhead(ms)` on every `requestAnimationFrame` (60 Hz), AND `Preview.tsx` subscribed to `playhead` and also called `setFrame(f)` every frame (~120 React renders/sec in `Preview`).
- `Timeline.tsx` subscribed to `playhead` and included `playhead` in the main canvas `useEffect` dependency array. Every frame during playback triggered a full 2D canvas clear + `getComputedStyle(document.documentElement)` (16 CSS property lookups!) + full redraw of every clip, thumbnail, waveform, subtitle, and ruler tick — measured at **274 full timeline canvas redraws in 3 seconds**.
- `Inspector.tsx` (`ClipInspector` and `CueInspector`) also subscribed directly to `playhead`, re-rendering 30+ slider/select controls at 60 Hz during playback.

### P0-2. Unbounded Idle RAF Loop (Fake Dirty Rendering)
- **Evidence**: `PreviewPlayer` started `requestAnimationFrame(this.loop)` in the constructor and re-scheduled `requestAnimationFrame(this.loop)` unconditionally on line 180, running 60 callbacks/sec forever even when paused with no dirty state.

### P0-3. Serial Decode Queue Pileup on Rapid Scrubbing (No Latest-Request-Wins)
- **Evidence**: `VideoPictureSource.frameAt()` chained every incoming request onto `this.queue = run.catch(...)` without a generation ID or cancellation check. Dragging the playhead rapidly queued dozens of full `restart()` seeks sequentially, causing stale frames to decode and render long after the pointer moved on.

### P0-4. Duplicate Demuxers & Redundant GPU Texture Uploads
- **Evidence**: `FrameRenderer` and `AudioReaders` each instantiated their own private `MediaInputs`, opening 2 independent demuxers per video file (`openInputs: 2` for 1 clip).
- `GLCompositor.layer()` called `gl.texImage2D(...)` unconditionally on every render pass, re-uploading unchanged 1080p/4K frames repeatedly (e.g., 2.4× redundant uploads for a 25fps video on a 60Hz loop or when editing subtitles while paused).
- `GLCompositor` lacked `webglcontextlost`/`webglcontextrestored` handling, GPU timer queries (`EXT_disjoint_timer_query_webgl2`), and identity-grade shader bypassing (`grade()` ran `exp2`, `pow`, `smoothstep`, and sepia math even on ungraded clips).
- `Preview.tsx` never passed `prefs.compositor` to `PreviewPlayer`, preventing the Canvas 2D fallback setting from taking effect in preview.

### P0-5. Memory & Resource Leaks + Unbounded Caches
- **Evidence**:
  - `src/media/analysis.ts`: `thumbCache` had no item or byte limit, growing unboundedly across clips and zoom levels; `removeMedia()` in `src/state/actions.ts` never called `forgetFile()`.
  - `src/ui/MediaPanel.tsx`: `MediaCard` spawned a `setInterval(read, 300)` per video that **never cleared after the thumbnail loaded**, and image `createImageBitmap()` instances were never `.close()`d on unmount.
  - `src/state/store.ts`: `isDirty()` executed `JSON.stringify(s.project)` on every `Toolbar` render.
  - `src/engine/audio.ts`: `AudioReader.decode()` allocated `new Float32Array(n)` per decoded audio packet inside the decode loop.

### P1-6. Naive Auto Preview Quality & Linear Timeline Scans
- **Evidence**: `PreviewPlayer.renderSize()` for `'auto'` only computed `displaySize * dpr / W`, ignoring frame time P95, dropped frames, track/effect complexity, memory pressure, AI contention, and fast scrubbing.
- `Timeline.tsx` scanned all items linearly on every draw/hit-test and read full 100/s waveform peaks even when zoomed far out.

### P1-7. Eager Initial Bundle Bloat & AI/Export Coupling
- **Evidence**: `App.tsx` eagerly imported `ExportDialog`, `AiDialog`, `SettingsDialog`, `ProjectsDialog`, and `SubtitleTools`, and `Inspector.tsx` statically imported `aiShared.tsx`, pulling all AI dialog/model code into the main 569.5 KB entry chunk (`index-*.js`).
- `exporter.ts` posted progress messages every 3 frames (flooding main-thread messages on fast hardware encoders) and allocated a new planar `Float32Array` per audio chunk.

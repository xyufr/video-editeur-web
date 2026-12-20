# Video Éditeur — Real-Time Performance Monitor V2 Guide (`PERFORMANCE_MONITOR.md`)

The **Real-Time Performance Monitor** (`Performance Monitor` / `Moniteur de performances` / `实时性能监控`) is a lightweight, professional diagnostic HUD built directly into Video Éditeur. It is **disabled by default** so idle overhead is near zero when unused.

---

## 1. Opening & Controlling the Monitor

### Entry Points
1. **Status Bar Icon**: Click the waveform/activity SVG icon at the bottom-right of the editor status bar (next to `Online`/`Offline`). A colored live dot appears beside the icon when monitoring is active.
2. **Keyboard Shortcut**:
   - **macOS**: `⌘ + Shift + P`
   - **Windows / Linux**: `Ctrl + Shift + P`
   - **Alternative** (if your browser intercepts `Cmd/Ctrl+Shift+P`): Switch to `Alt + Shift + P` in **Settings → Diagnostics → Toggle shortcut**.
   - Shortcuts are automatically ignored whenever focus is inside a text input, search field, subtitle textarea, or content-editable element.
3. **Settings → Diagnostics**: Configure every option (enable/disable, show overlay, display mode, refresh rate, opacity, visible metric groups, shortcut preset, reset position, reset stats, and export JSON/CSV reports).

### Window Controls
- **Modes**: Switch anytime between **FPS** (ultra-compact pill), **Compact**, **Detailed** (collapsible Sections A–F), and **Graphs** (live Canvas 2D curves).
- **Drag & Edge Snap**: Drag by the top header bar; snaps within 12 px of viewport edges and clamps inside the screen so it can never be lost off-screen.
- **Resize**: Drag the handle at the bottom-right corner of the HUD footer to adjust width (200–460 px).
- **Pin / Collapse / Minimize / Opacity**: Available directly from the HUD header icons (sliders icon opens inline opacity & refresh controls).
- **Mouse Click-Through Mode**: Click the eye-off icon to pass all pointer events through the HUD to the canvas underneath. To exit click-through reliably at any time:
  - Click the floating **"Unlock monitor"** pill pinned directly above the HUD, OR
  - Press the keyboard shortcut (`Cmd/Ctrl+Shift+P`), OR
  - Click the status-bar icon.
- **Fullscreen Preview**: Automatically portals into the fullscreen preview container so telemetry stays visible in fullscreen playback while remaining completely separate from the video canvas and exported files.

---

## 2. Metrics, Calculations & Accuracy Tags

Hover any metric row in the HUD to inspect its explanation and accuracy tag:
- **Measured**: Direct browser or engine measurement (timestamps, frame counts, WebGL timer queries, `performance.memory` in Chromium).
- **Estimated**: Derived from known live allocations (e.g., `width × height × 4` for RGBA8 textures, `size³ × 8` for RGBA16F 3D LUTs, managed cache sizes).
- **Unavailable (`N/A`)**: Reported honestly when the browser or hardware does not expose the API.

### Accurate FPS Separation
Video Éditeur explicitly separates display refresh rate from actual video playback:
- **Target FPS**: `min(Source FPS, Project FPS)` (e.g., `25 fps` for a 25fps clip in a 30fps project).
- **Actual Content FPS**: Count of distinct presented video frames per second (incremented only when a new video sample timestamp or scene state is rendered).
- **UI FPS**: `requestAnimationFrame` cadence during playback/scrubbing (e.g., `60 fps` on a 60 Hz display).
- **Example**: Playing a 25fps video smoothly on a 60 Hz display reports `Content FPS: 25 / 25` (Green / Healthy) and `UI FPS: 60` — never falsely flagging 25fps as degraded or inflating it to 60fps.
- **States**: `IDLE` (no media), `PAUSED` (paused), `LIVE` (playing), `SCRUB` (scrubbing), `BG` (background tab throttled). Pauses, seeks, and background tab throttling are never counted as dropped frames.

### Health Status Colors & Hysteresis
Frame budget is computed dynamically from target FPS (`24fps = 41.67 ms`, `25fps = 40.00 ms`, `30fps = 33.33 ms`, `50fps = 20.00 ms`, `60fps = 16.67 ms`):

| Metric | Green (Good) | Yellow (Warn) | Red (Critical) |
| :--- | :--- | :--- | :--- |
| **Content FPS** | ≥ 95% of Target FPS | 80% – 95% | < 80% |
| **Dropped Frames** | < 1% | 1% – 5% | > 5% |
| **Frame Time P95** | ≤ 80% of Frame Budget | 80% – 100% | > 100% |
| **Memory Budget** | ≤ 70% of Managed Budget | 70% – 90% | > 90% |

All thresholds include rolling averages and hysteresis margins so status badges do not flicker on single-frame jitter. Icons and text badges accompany colors for color-vision accessibility.

---

## 3. Detailed Mode Sections (A–F)

- **Section A — Rendering**: Renderer backend, GPU Adapter Name (`WEBGL_debug_renderer_info`), Source/Project/Preview resolutions, DPR, Preview Quality & auto-scale %, Target/Content/UI FPS, Frame Time (current, P50/P95/P99), Decode Time, CPU Submit Time, GPU Composite Time (`EXT_disjoint_timer_query_webgl2` when supported, else `N/A`), Dropped Frames, Seek Latency (current & P95), Active Tracks/Effects, Render Passes/Draw Calls.
- **Section B — Memory**: JS Heap Used/Limit (`performance.memory` in Chrome/Edge; `N/A` in Safari/Firefox), Estimated GPU Memory, Live/Created/Released counters for `VideoFrames`, `ImageBitmaps`, `Textures`, `Framebuffers`, `Canvases`, cache breakdown (Frame/Thumb/Audio/Waveform/WASM/AI Model), Managed Memory Budget utilization, and Cache Evictions.
  - *Apple Silicon Unified Memory Note*: GPU memory estimates and JS Heap are reported separately and intentionally never summed as physical RAM.
- **Section C — Workers & Tasks**: Active workers by type (AI/Export/Analysis), pending & queued decode requests, encoder queue size, pending & cancelled seek requests, Main Thread Long Tasks (`PerformanceObserver`), estimated main-thread busy %, event-loop lag, and active `UnifiedTaskScheduler` mode.
- **Section D — AI Engine**: Whisper Small model/backend/precision/status/load progress/inference time/realtime factor/audio processed; SMaLL-100 model/backend/WASM SIMD/threads/translation speed (`ms/cue`, `sentences/s`, estimated `tokens/s`), LRU cache hits, pending tasks, cache status, and WebGPU device-lost status.
- **Section E — Export** *(visible automatically while exporting)*: Encoder type, hardware acceleration preference, codec & output spec, live Encode FPS & realtime speed multiplier, queue depth, frames processed/remaining, elapsed/ETA, bytes written, and estimated pipeline memory.
- **Section F — Storage**: Origin usage & quota (`navigator.storage.estimate()`), IndexedDB/OPFS/Cache Storage breakdown when provided by the browser, AI model cache size, estimated available space, and Service Worker offline readiness.

---

## 4. Real-Time Graphs, Leak Detection & Privacy-Safe Reports

- **Graphs Mode**: Renders 5 lightweight Canvas 2D curves (`Preview FPS`, `Frame Time`, `JS Heap / Est. GPU Memory`, `Decode Time`, `GPU Composite Time`, plus `Encode FPS` during export) over configurable **30 s / 60 s / 120 s / 300 s** windows from a fixed-capacity ring buffer (1,200 samples max). Stops all canvas drawing immediately when hidden or collapsed.
- **Leak Detection**: Monitors sustained multi-window monotonic growth in live `VideoFrames`, `Textures`, `ImageBitmaps`, `Decoders`, and `Workers` (ignoring normal cache warm-up and model loading). Use **Capture Baseline** before a stress workflow to view exact `Δ JS Heap`, `Δ Est. GPU`, and `Δ Frames / Tex / Bmp`.
- **Local Report Export**:
  - **JSON**: `video-editor-performance-YYYYMMDD-HHmmss.json`
  - **CSV**: `video-editor-performance-YYYYMMDD-HHmmss.csv`
  - **Copy Summary**: Copies a concise text snapshot to clipboard.
  - **Privacy Guarantee**: Generated 100% locally and never uploaded. Reports never include user filenames, media paths, video/audio data, subtitle text, tokens, or PII.

---

## 5. Browser Limitations

Browsers intentionally restrict hardware telemetry for privacy/security. Video Éditeur **never fabricates**:
- System-wide CPU utilization %
- System-wide GPU utilization % or GPU temperature
- Exact OS free physical RAM or exact VRAM allocation
- Hardware vs. software encoder driver state beyond WebCodecs preferences

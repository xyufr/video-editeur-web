# Porting analysis: Video Éditeur (macOS) → Video Éditeur Web

Source: `../video-editeur` (Swift 5.10, AppKit, AVFoundation, Core Image, Vision, about 14 300 lines in
`Sources/SubtitleCore` and `Sources/VideoEditeur`). The native app was read, not modified.

## What the native app is

* **SubtitleCore**: a pure Swift module with the project model and every editing rule. It covers the `.frzh` JSON
  format, cues with integer milliseconds and half-open intervals, stable uppercase UUIDs, and translations
  linked by `sourceID`. It also holds video clips with source ranges, dissolves, fades and effects; time mapping
  (`sourceTimeAtOffset`) and ripple edits (`replacingClips`); clip speed and ramps; video layers and split
  screens; background music; beat detection; geometry (`anchoredBox`, Y up); colour looks and `.cube` LUTs;
  export bit rates; localization keys; the cover; and agent tools. `Tests/CoreChecks` exercises it.
* **VideoEditeur**: the AppKit application. It contains:
  * the workspace UI (`Views.swift`, `EditorController.swift`);
  * the AVFoundation composition and export (`VideoComposition.swift`);
  * the Core Image compositor (`Renderer.swift`, `ColorGrading.swift`) and a Core Text subtitle renderer;
  * Whisper through a local process (`Generation.swift`) and translation through Codex or Claude accounts
    (`ModelAccount.swift`, `AgentBridge.swift`);
  * Vision OCR (`ScreenOCR.swift`), footage search (`FootageVision.swift`) and highlight reels.

## Strategy

| Native layer | Web approach |
|---|---|
| SubtitleCore (Swift) | **Line-by-line TypeScript port** in `src/core/`. Swift rounding (`.toNearestOrAwayFromZero`) is reproduced by `roundHalfAway`, integer-ms arithmetic is kept, and Codable key names and optionality match the Swift structs. Unknown JSON fields are preserved. CoreChecks are ported to Vitest (`tests/unit/core.test.ts`). |
| AVFoundation decode | Mediabunny `Input` + WebCodecs `VideoDecoder`/`AudioDecoder` (via `VideoSampleSink`/`AudioSampleSink`), with byte-range reads from the `File`. |
| AVVideoComposition + Core Image | One WebGL2 compositor (Canvas2D fallback), used by both preview and export. It runs in the native filter order: transform → crop → fit → colour controls → LUT mix → erase → alpha. |
| Core Text subtitles | Canvas 2D text layout reimplementing the native geometry (scale = H/1080, pad = 10·scale, readability stroke and shadow, 18 effects) with bundled fonts. One code path serves preview and export. |
| AVAssetExportSession / AVAssetWriter | WebCodecs `VideoEncoder`/`AudioEncoder` + Mediabunny MP4/WebM muxers, written to File System Access, OPFS or memory. |
| AVPlayer | A custom player. The `AudioContext` is the clock and frames are rendered on demand. |
| Local Whisper process | Whisper (ONNX) in a Web Worker via Transformers.js / ONNX Runtime Web (WebGPU or WASM). |
| Codex / Claude translation | **Replaced** by local OPUS-MT models. The spec forbids remote AI inference. |
| Vision OCR, footage search | Not ported (optional in the spec). See LIMITATIONS. |
| 10-bit HEVC HDR export | Not claimed. The browser path is 8-bit SDR, and HDR sources get a visible warning. |
| UserDefaults, Application Support | localStorage (preferences), IndexedDB (projects, media metadata, file handles), Cache Storage (models). |

## Behaviours preserved on purpose

* Cue timing is integer milliseconds with half-open `[start, end)` intervals. Same-language cues never overlap,
  and imports adjust overlaps the way `parseSubtitlesLenient` does.
* IDs are uppercase UUIDs that stay stable when a project is saved, reopened or translated. A translation keeps
  `sourceID` and the source timing.
* Ripple editing: trimming, splitting, reordering or deleting main-track clips remaps subtitles exactly as
  `replacingClips` does. A cue spanning a cut is split, and ownership switches at the dissolve midpoint.
* Project speed and clip speed/ramps use the native time maps.
* Geometry: positions are relative to the visible picture with Y increasing upwards. Sizes are relative to a
  1080-line frame.
* Undo and redo use snapshots (limit 200), and a whole drag is one step.
* Default styles: FR in Avenir Next Condensed 70, white with a black outline. ZH in Arial 60, black on yellow.
  Both are 98 % wide.
* The `.frzh` format is version 1. Native projects open directly, and web-only fields live under a `web` key
  that the native app ignores.

## Risks identified up front, and how they were handled

| Risk | Handling |
|---|---|
| Large files (> 5 GB) | Never read whole. `BlobSource` reads byte ranges, audio decoding is windowed (≤ 30 s), and frames are decoded on demand. |
| Preview ≠ export | A single `FrameRenderer` serves both. Tests compare exported frames and timecodes. |
| Codec support differs per browser | Codec support is detected at runtime with `canEncode*` / `isConfigSupported`. Unsupported formats are disabled with a reason, and AAC falls back to a WASM encoder. |
| Fonts differ per OS | Fonts are bundled (OFL) and native names map onto them deterministically. |
| WebGPU missing | Whisper and OPUS-MT fall back to WASM, and the compositor is WebGL2 with a Canvas2D fallback. |
| AI downloads | Nothing is downloaded until the user confirms a dialog showing name, size, memory, languages, backend, licence and source. |
| Cloudflare free plan: 25 MiB per asset | The ONNX Runtime wasm is split into 20 MiB parts and reassembled in the worker. `check-dist` enforces the limit. |

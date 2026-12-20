# Architecture

Video Éditeur Web is a static single-page application. There is no backend: Cloudflare serves the files in
`dist/` and every operation on user media (decode, render, mix, encode, transcribe, translate) runs in the
user's browser.

```
┌──────────────────────────── main thread (React UI) ────────────────────────────┐
│ Toolbar · MediaPanel · Preview · Inspector · Timeline · dialogs                 │
│        │ Zustand store (project, undo/redo, media, prefs)  ←→ IndexedDB         │
│        ▼                                                                         │
│ PreviewPlayer ── FrameRenderer ── Compositor (WebGL2 | Canvas2D)                │
│      │                 └─ subtitleRenderer (OffscreenCanvas 2D overlay)         │
│      └─ AudioContext clock ← mixOutput (AudioReaders, WSOLA stretch)            │
└────────────┬─────────────────────────┬──────────────────────────┬───────────────┘
             │ postMessage             │ postMessage              │ postMessage
   ┌─────────▼────────┐      ┌─────────▼─────────┐      ┌─────────▼──────────┐
   │ export.worker    │      │ analysis.worker   │      │ ai.worker (lazy)   │
   │ same renderer +  │      │ thumbnails,       │      │ Transformers.js +  │
   │ mixer → WebCodecs│      │ waveforms, beats  │      │ ONNX Runtime Web   │
   │ → Mediabunny →   │      └───────────────────┘      │ Whisper / OPUS-MT  │
   │ FS Access / OPFS │                                 └────────────────────┘
   └──────────────────┘
```

## Layers

| Layer | Path | Responsibility |
|---|---|---|
| Core | `src/core/` | Pure TypeScript port of the native `SubtitleCore` module: project model, `.frzh` (de)serialization, editing operations (split, trim, ripple, dissolve, layers, music, speed, split-screen), subtitles (SRT/VTT/LRC, translations, Whisper post-processing), styles, geometry, LUT parsing, beat detection, validation. No DOM, no browser APIs; unit-tested in Node (`tests/unit/core.test.ts`, ported from `Tests/CoreChecks`). |
| Engine | `src/engine/` | Rendering and media: scene construction (`scene.ts`), frame sources (`frames.ts`, Mediabunny `VideoSampleSink`), compositor (`compositor.ts`, `shaders.ts`), subtitle layout and drawing (`textLayout.ts`, `subtitleRenderer.ts`, `fonts.ts`), audio mixing (`audio.ts`, `stretch.ts`), preview playback (`player.ts`), export (`exporter.ts`, `exportClient.ts`, `sinks.ts`), capability detection (`capabilities.ts`). |
| Media | `src/media/` | Probing (`probe.ts`) and the analysis worker client (`analysis.ts`). |
| AI | `src/ai/` | Model catalog with pinned revisions, model cache (Cache Storage `vew-models-v1`), worker client with chunked transcription and translation routes. |
| State | `src/state/` | Zustand store, actions (import, relink, edits, subtitle tools, project open/save/autosave), IndexedDB persistence. |
| UI | `src/ui/` | React components (Tailwind + Radix). The timeline is a canvas (`timeline/Timeline.tsx`) with a pure layout/edit model (`timeline/model.ts`). |
| Workers | `src/workers/` | `export.worker.ts`, `analysis.worker.ts`, `ai.worker.ts`. |

## One renderer for preview and export

`FrameRenderer.render(project, ms, W, H)` is used by the preview player *and* the exporter (in the export worker
when OffscreenCanvas + WebGL2 are available there, otherwise on the main thread). It:

1. asks `sceneAt()` which clips are visible at `ms` (main track with dissolves/fades, layers, split-screen cells,
   held last frames, cover replacement), with their source times (speed, ramps, reverse);
2. fetches decoded frames (`VideoPictureSource` keeps a forward iterator per clip and only seeks when needed);
3. draws every layer with the same shader: rotation from container metadata, crop, contain/cover fit,
   transform, colour controls in Core Image order (saturation → brightness → contrast), exposure, gamma,
   temperature/tint, highlights/shadows, grayscale, sepia, 3D LUT (built-in looks baked to 33³, or `.cube`) mixed
   by intensity, vignette, blur/sharpen, region erase (blur, pixelate, solid, patch, stroke-only), transitions
   (dissolve, fade through black/white, slide, zoom), premultiplied alpha over black;
4. draws subtitles on an OffscreenCanvas 2D with the bundled fonts and uploads it as one premultiplied overlay.

Text layout (`textLayout.ts`) is deterministic and shared, so a line wraps at the same place in preview and in the
exported file. Fonts are bundled OFL families (Noto Sans, Noto Sans SC, Roboto Condensed) loaded as
`FontFace`s in both the document and the worker; native PostScript names (Avenir Next Condensed, Arial,
PingFang…) map onto them deterministically.

## Time and audio

* Project times are integer milliseconds with half-open intervals, exactly like the native app.
* Export frame times are rational: frame *i* is at `i·den/num` seconds (29.97 = 30000/1001).
* Audio: `mixTimeline()` renders any timeline range at any sample rate with the native envelope rules (clip fades
  over `max(transition, fadeIn)`, music fades, mutes, volumes), reverse, and speed (WSOLA time-stretch keeps
  pitch). `mixOutput()` additionally applies the project speed and a soft limiter. Preview schedules 500 ms
  chunks 1.5 s ahead on an `AudioContext`, which is the master clock; export pulls 1 s chunks.
* Audio decoding is bounded (`AudioReader` keeps ≤ 30 s decoded per file), and files are read through
  Mediabunny's `BlobSource`, which reads byte ranges on demand: a 5 GB file is never loaded into memory.

## Export pipeline

`startExport()` → worker (or main thread) → `runExport()`:

* `checkSupport()` calls Mediabunny `canEncodeVideo/canEncodeAudio` (which use `isConfigSupported`) before
  starting; AAC falls back to the bundled `@mediabunny/aac-encoder` WASM when the platform has no AAC encoder.
* Video: `CanvasSource` from the render canvas (even dimensions), key frame every 2 s (10 s for still pictures),
  bitrate from the native `ExportBitRate` rules. Audio: `AudioSampleSource`, 48 kHz stereo.
* Muxing: Mediabunny `Mp4OutputFormat` / `WebMOutputFormat` into a `StreamTarget` whose writes go straight to a
  File System Access writable, an OPFS file (sync access handle in the worker), or memory as a last resort.
  Backpressure comes from awaiting each `add()`.
* MP4 cover art (`coverFront`) from the project's cover frame or image.
* Cancel aborts the encoder and deletes the partial file.

## Persistence

* Projects: JSON in IndexedDB (`projects` store) in the native `.frzh` format (version 1) plus a `web` object for
  browser-only fields; unknown fields from newer files are preserved on round-trip. Autosave runs 1.5 s after
  each change; *Save* (⌘S) marks the project clean; *Save project file* writes a `.frzh`.
* Media: metadata only (`media` store) and, where supported, a `FileSystemFileHandle` so files can be reopened
  after a reload (with a permission prompt). Media bytes are never copied. Paths in projects are
  `local:<id>/<file name>`; files that are not available are shown offline and relinked by importing a file with
  the same name.
* AI models: Cache Storage `vew-models-v1`. App shell: Cache Storage `vew-shell-<build hash>` and
  `vew-runtime-v1` (fonts, ONNX runtime), managed by `sw.js`. User media is never put in any cache.

## Security model

* Strict CSP (`public/_headers`): `script-src 'self' 'wasm-unsafe-eval'`, no inline scripts, `connect-src`
  limited to self and Hugging Face (model downloads only), `frame-ancestors 'none'`, `object-src 'none'`.
* Cross-origin isolation (COOP/COEP/CORP) for multi-threaded WASM; single-threaded fallback otherwise.
* Imported text (subtitles, project names, file names) is rendered only as React text or canvas text, never as
  HTML; VTT/SRT tags are stripped. Imported projects pass `validate()` before use.
* No secrets, no analytics, no third-party scripts. `scripts/check-dist.mjs` fails the build on files > 25 MiB,
  inline scripts, AI code preloaded at startup, or anything that looks like a credential.

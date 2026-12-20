# Feature matrix

Status: **Done** = implemented and tested. **Partial** = works with the limitation stated. **Unverified** = implemented
but not testable on the available hardware or browsers. **Not ported** = deliberately left out.

Compatibility: **C/E** = Chrome/Edge (verified in Chrome 159 on macOS). **S** = Safari. **F** = Firefox. S and F
are expected from capability detection but were **not tested** (no Safari or Firefox automation on the build
machine); see [COMPATIBILITY.md](COMPATIBILITY.md).

Validation: U = Vitest unit test, E = Playwright E2E test (file), M = manual check in the browser pane,
P = ffprobe/ffmpeg check of exported files.

| Native feature | Swift implementation | Browser implementation | Compatibility | Status | Limitations | Validation |
|---|---|---|---|---|---|---|
| Project model, `.frzh` v1 | `Project.swift` (Codable) | `core/types.ts`, `core/serialize.ts`; unknown fields preserved; `web` key for extensions | all | Done | — | U (CoreChecks port), E editor "save, reopen" |
| Native project import | open `.frzh` | *Projects → Open project file*; validated; media paths relinked by file name | all | Done | Absolute macOS paths cannot be opened by a browser: files must be imported once to relink | U, E |
| Undo / redo | snapshot stack | `state/store.ts` snapshots, limit 200, drags = one step | all | Done | — | E "split… undo and redo" |
| Media import | NSOpenPanel, drag & drop | `showOpenFilePicker` / `<input>`, drop with `getAsFileSystemHandle`; probing via Mediabunny | C/E full; S/F without persistent handles | Done | S/F: files must be re-imported after a reload | E all specs |
| Large files | AVURLAsset streaming | `BlobSource` byte-range reads, windowed audio decode, on-demand frames | all | Partial | Verified with small fixtures only; > 5 GB not exercised in CI | design review, M |
| Thumbnails / waveforms | `TimelineThumbnails.swift` | analysis worker (Mediabunny `CanvasSink`, peak scan), cached per file | all | Done | — | M, E (timeline draws) |
| Media search / sort / usage | `MediaGrid.swift` | Media panel search, sort (added/name/duration), usage badge, offline status | all | Done | — | M |
| Relink missing media | locate dialog | importing a file with the same name relinks it; FS handles re-requested | all | Done | — | E "relink" |
| Preview | AVPlayer + Core Image | `engine/player.ts` + shared `FrameRenderer` (WebGL2, Canvas2D fallback); quality Auto/Full/½/¼ | all | Done | Reverse playback is slower (backward decode) | M, E |
| Timeline tracks | `Views.swift` | canvas timeline: main video, layers, FR/EN/ZH subtitle rows, text tracks, music lanes; lock/hide/mute; reorder layers | all | Done | — | E editor |
| Select, multi-select, move, trim, split, delete | `VideoEditing.swift` | `timeline/model.ts`, `core/editing.ts` (ripple via `replacingClips`) | all | Done | — | E split/trim/reorder |
| Copy/paste/duplicate/cut | — | shortcuts ⌘C/⌘V/⌘D/⌘X | all | Done | — | M |
| Snapping, zoom, scroll, in/out | timeline | snapping to clips/cues/playhead; zoom slider + ⌘wheel; I/O points | all | Done | — | M |
| Speed: constant, ramps | `ClipSpeed.swift` | `core/clipSpeed.ts` time maps; WSOLA keeps pitch | all | Done | — | U, E/P "speed 2×" |
| Reverse, freeze frame | — (new) | reverse source range; freeze inserts a 2 s still | all | Done | Reverse preview slower | M |
| Video layers, split screen | `VideoLayers.swift`, `SplitScreen.swift` | `core/layers.ts`, `core/splitScreen.ts`; canvas aspect; cell placement in inspector | all | Partial | Native multi-video split-screen *wizard* not ported; cells are set per clip | U |
| Subtitles FR/EN/ZH | `Project.swift`, `ScreenSubtitles.swift` | cues per language, bilingual display, text tracks | all | Done | — | U, E |
| SRT/VTT import/export | parsers | `core/subtitles.ts` lenient parser; VTT tags stripped; language guessed from name/text | all | Done | — | U, E "SRT/VTT round-trip" |
| Subtitle edit/split/merge/offset/search/replace/duplicate | inspector | Cue inspector + *Subtitles* tools | all | Done | — | E "subtitle editing" |
| Subtitle styling + 18 effects | `Renderer.swift` (Core Text) | `engine/textLayout.ts`, `subtitleRenderer.ts`; CJK line breaking; bundled fonts | all | Done | Fonts are OFL substitutes for Avenir/Arial/PingFang | U, E styles, P burned-in frame check |
| Preview handles (drag/resize) | `Views.swift` | Preview overlay handles, arrow-key nudge | all | Done | — | E styles |
| Export SRT / bilingual SRT / burn-in / none | export sheet | *File → Export subtitles*; export dialog burn-in toggle + sidecar SRT | all | Done | — | E |
| Whisper transcription | local whisper process | Whisper tiny/base/small (ONNX) in a worker; 30 s windows, 5 s overlap; fr/en/zh language identification; hallucination filter | C/E verified (WASM); WebGPU unverified | Done | WebGPU path not verified (no adapter in headless Chrome) | E `ai.spec.ts` (opt-in) |
| Translation | Codex / Claude (remote) | OPUS-MT local, English pivot for fr↔zh | all | Done (replaced) | Quality below large LLMs; pivot disclosed | E `ai.spec.ts` |
| Model management | ModelCatalog | consent dialog, download/cancel/delete/import, storage usage, pinned revisions | all | Done | — | E, M |
| Audio mix, volume, fades | AVAudioMix | `engine/audio.ts` | all | Done | — | E/P "MP4 with audio" |
| Crossfade | dissolve audio | dissolve crossfades audio (native rule) | all | Done | — | U |
| Normalization | — (new) | peak normalize to −1 dBFS (clips ≤ 200 %, music ≤ 100 %) | all | Done | Sample peak, not LUFS loudness | U, E music |
| Beat detection, cut to beat | `BeatDetection.swift`, `BeatSync.swift` | `core/beat.ts` in analysis worker | all | Done | — | U, E "~120 BPM" |
| Colour controls, LUTs | `ColorGrading.swift` (Core Image) | WebGL2 shader: brightness, contrast, saturation, exposure, gamma, temperature, tint, highlights, shadows, grayscale, sepia, blur, sharpen, vignette, opacity; built-in looks; `.cube` with intensity | all (Canvas2D fallback: basic subset) | Done | Canvas2D fallback (no WebGL2) applies only saturation, contrast, brightness, grayscale, sepia and blur; no LUT | E/P grayscale, LUT inversion |
| Transform, crop, flip, rotation | `VideoComposition.swift` | shader transform | all | Done | — | E/P portrait rotation |
| Before/after compare | — | *Compare* toggle renders without grades | all | Done | — | M |
| Transitions | dissolve | dissolve, fade black/white, slide, zoom | all | Done | — | U |
| Region text removal | `RegionEraseEditor.swift` (Vision + fill) | erase regions: blur, pixelate, solid, patch | all | Partial | Labelled as blur/patch, **not** AI inpainting; no OCR auto-detection | M |
| OCR, footage search, highlight reels, lyrics | Vision, `FootageSearch.swift`, `Lyrics.swift` | — | — | Not ported | Optional in the spec | — |
| HDR → SDR | 10-bit HEVC HLG/PQ path | sources flagged HDR (probe); export warns that output is 8-bit SDR | all | Partial | No HDR/10-bit export claimed | M |
| Export MP4 H.264 + AAC | AVAssetWriter | WebCodecs + Mediabunny; AAC WASM fallback | C/E | Done | — | P |
| Export WebM VP9 + Opus | — | idem | C/E, F expected | Done | — | P |
| Export HEVC / AV1 | HEVC Main10 | offered only when `canEncode` says yes | C/E on this Mac | Done where supported | 8-bit only | P (hevc, av1 in MP4; av1 in WebM) |
| Export profiles, aspects, frame rates | export sheet | 720/1080/1440/2160/project/custom; 16:9…21:9; 24…60 incl. 29.97/59.94 | all | Done | Even dimensions enforced | E, P |
| Progress, ETA, cancel, size estimate | progress sheet | export dialog | all | Done | — | E "cancel" |
| Save target | NSSavePanel | File System Access → OPFS → download | C/E: FSA; S/F: download | Done | — | E |
| Cover art | `Cover.swift` | MP4 `covr` atom from cover frame/image | all | Done | — | M |
| Projects: new/open/save/save as/recent/duplicate/delete/rename | File menu | Projects dialog, IndexedDB; autosave 1.5 s; recovery on reload | all | Done | — | E save/reopen, offline |
| Storage management | — | usage/quota, persistent-storage request, warning about clearing site data | all | Done | — | M |
| Localization FR/EN/ZH | `Localization.swift` | `i18n/strings.ts`, persisted; `i18n:check` in lint | all | Done | — | lint, M |
| Shortcuts | AppKit menus | `ui/shortcuts.ts`, ignored while typing or in dialogs | all | Done | — | E |
| Diagnostics | — | measured capabilities (WebCodecs, WebGPU, WebGL2, isolation, storage); no invented numbers | all | Done | — | M |
| PWA / offline | — | versioned SW, offline shell, update prompt only on click after autosave | C/E verified | Done | — | E "offline" |
| Privacy | local only | no network for user content; CSP; tests | all | Done | — | E "privacy" |

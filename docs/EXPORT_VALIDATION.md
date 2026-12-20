# Export validation

Every export test produces a real file through the app's UI (export dialog → download), and the file is then
checked with **ffprobe/ffmpeg** (`tests/e2e/helpers.ts`: `ffprobe`, `ffmpegDecodes`, `frameStats`).
MediaRecorder is never used. Run with `npm run test:e2e`; fixtures come from `scripts/make-fixtures.mjs` (ffmpeg).

Environment: Chrome 159.0.8154.108 (Playwright `channel: 'chrome'`), macOS, Apple M2 Pro.

| Test (`tests/e2e/export.spec.ts`) | What is checked |
|---|---|
| landscape import, bilingual subtitles, MP4 H.264+AAC with audio | `mov,mp4` container; streams `h264` + `aac`; 1920×1080; duration ≈ 6 s; ffmpeg decodes the whole file without errors; audio has signal; burned-in FR/ZH subtitles present at 1.5 s, matching the frame's timecode |
| WebM VP9 + Opus | `matroska,webm` container; `vp9` + `opus`; decodes fully |
| portrait with rotation metadata → 9:16 | output upright 1080×1920; the picture matches ffmpeg's autorotated source |
| saturation 0 | exported frames are grayscale (channel differences ≈ 0) |
| `.cube` LUT (inverting) | exported frame ≈ 255 − source frame |
| constant speed 2× | duration halves (≈ 3 s), audio stream kept |
| cancel export | the job stops, nothing is downloaded, the app stays usable and a later export succeeds |

Other export-related checks:

* `offline-privacy.spec.ts`: an MP4 export completes **offline** after the first visit. During a full
  edit/export session, no request leaves the origin and none carries user content.
* `editor.spec.ts` "unsupported codec": an MPEG-4 Part 2 AVI is reported as not decodable and never placed on
  the timeline.
* Additional codecs, checked once with ffprobe (Chrome 159, macOS) through the same UI:

  | Format choice | ffprobe |
  |---|---|
  | MP4 · HEVC + AAC, 1080p | `hevc` 1920×1080 + `aac`, `mov,mp4` |
  | MP4 · AV1 + AAC, 1080p | `av1` 1920×1080 + `aac`, `mov,mp4` |
  | WebM · AV1 + Opus, 1080p | `av1` 1920×1080 + `opus`, `matroska,webm` |

## Guarantees in the code

* The container matches the codecs: MP4 carries only AVC/HEVC/AV1 + AAC, and WebM only VP9/AV1 + Opus. The
  file extension follows the container.
* **Audio is never dropped silently.** If the timeline has audio and no audio encoder is available (AAC also
  falls back to the bundled WASM encoder), export refuses to start and explains why. Exporting without audio
  is only possible by unticking *Include audio*.
* Formats that `canEncodeVideo`/`canEncodeAudio` (WebCodecs `isConfigSupported`) reject at the chosen size and
  bitrate are disabled in the menu, marked *(not supported)*.
* Dimensions are rounded to even numbers. Frame times are exact rationals (29.97 = 30000/1001).
* HDR sources: export is 8-bit SDR BT.709, and the dialog shows a warning. No HDR or 10-bit output is claimed.

## Not verified

* Safari and Firefox exports (no automation available on the build machine).
* Windows hardware encoders.
* Very long exports (> 10 min) and > 5 GB sources. The pipeline streams to disk with backpressure, but this was
  not measured.

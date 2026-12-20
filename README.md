# Video Éditeur Web · 视频工坊

A browser-native video editor ported from the Video Éditeur macOS app. Everything runs **on your device**:
decoding, preview, effects, subtitles, speech recognition, translation and export. Nothing you import is ever
uploaded.

![Editor](docs/screenshots/editor-1920x1080-en.png)

## Features

* **Multitrack timeline**: main video track, overlay layers, FR/EN/ZH subtitle rows, text tracks, music lanes.
  Includes split, trim, ripple, move, copy/paste, snapping, zoom, lock, hide, mute, undo and redo, plus speed
  (constant, ramps, reverse, freeze).
* **Subtitles**: bilingual French/English/Chinese. Includes SRT/VTT import and export (single or bilingual), the
  native styles and 18 effects, CJK line breaking, preview handles, offset, search/replace, split and merge.
* **Colour**: brightness, contrast, saturation, exposure, gamma, temperature, tint, highlights/shadows,
  grayscale, sepia, blur, sharpen, vignette, opacity, crop, flip, rotation, built-in looks and `.cube` LUTs,
  with before/after compare. Transitions: dissolve, fade through black or white, slide, zoom.
* **Audio**: mixing, volume, fades, peak normalization, beat detection and cut-to-beat.
* **Local AI** (optional, downloaded only when you ask): Whisper tiny/base/small transcription with fr/en/zh
  language detection; **SMaLL-100** direct translation between French, Chinese and English (no English pivot,
  WASM INT8, 249.6 MB served by this site); OPUS-MT as a lightweight alternative; one-click bilingual
  FR/ZH subtitles.
* **Export** with WebCodecs: MP4 H.264/HEVC/AV1 + AAC, WebM VP9/AV1 + Opus, from 720p to 4K. Aspects 16:9,
  9:16, 1:1, 4:3, 21:9, at 24–60 fps, with progress, ETA and cancel. Only formats the browser can really
  encode are offered.
* **Projects**: autosave, recovery, recent projects, `.frzh` files compatible with the native app, offline use
  as an installable PWA.
* UI in **English, Français, 中文**.

## Privacy

There is no backend, account, analytics or telemetry. The only network requests are the app's own files and,
after you confirm a dialog, public model files (Whisper and OPUS-MT from Hugging Face, SMaLL-100 from this
site). Translation and transcription themselves make no request. See [docs/PRIVACY.md](docs/PRIVACY.md); the
claim is enforced by E2E tests.

## Run, build, test

```bash
npm ci
npm run dev          # http://localhost:5173
npm run build        # type-check, build, verify dist (sizes, headers, no secrets)
npm run preview      # serve dist/ on http://localhost:4173
npm test             # unit tests (incl. the native CoreChecks port and the SMaLL-100 model regression)
npm run small100:install   # extract docs/model/SMaLL100-Cloudflare-v1.zip into public/models (also run by build)
npm run verify:small100    # byte-level model check (add -- --dist or -- --base-url https://…)
npm run test:e2e     # Playwright + ffprobe (needs Chrome and ffmpeg)
```

Deploy to Cloudflare Workers Static Assets (Free plan, expected cost $0): see
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Browser support

Chrome or Edge recommended (verified: Chrome 159 on macOS). Safari and Firefox are supported through
capability detection, but not yet verified. See [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md).

## Documentation

| Doc | Contents |
|---|---|
| [PORTING_ANALYSIS](docs/PORTING_ANALYSIS.md) | native app → web mapping |
| [FEATURE_MATRIX](docs/FEATURE_MATRIX.md) | every feature with status, limitations, validation |
| [ARCHITECTURE](docs/ARCHITECTURE.md) | layers, renderer, export pipeline, storage, security |
| [EXPORT_VALIDATION](docs/EXPORT_VALIDATION.md) | how exports are verified with ffprobe |
| [AI_MODELS](docs/AI_MODELS.md) | model catalogue, licences, sizes, pipeline |
| [PERFORMANCE](docs/PERFORMANCE.md) | measured numbers and design |
| [PRIVACY](docs/PRIVACY.md) | offline and privacy guarantees |
| [DEPLOYMENT](docs/DEPLOYMENT.md) | Wrangler, custom domain, CI, rollback, cost |
| [LIMITATIONS](docs/LIMITATIONS.md) | what is missing or unverified |
| [IMPLEMENTATION_PROGRESS](docs/IMPLEMENTATION_PROGRESS.md) | milestones and test status |
| [SMALL100_INTEGRATION](docs/SMALL100_INTEGRATION.md) | SMaLL-100 architecture, cache, download, upgrades |
| [SMALL100_DEPLOYMENT](docs/SMALL100_DEPLOYMENT.md) | model assets on Cloudflare, production URLs, rollback |
| [SMALL100_VALIDATION](docs/SMALL100_VALIDATION.md) | integrity checks, regression, E2E, benchmarks |

## Licences

Bundled fonts: Noto Sans, Noto Sans SC and Roboto Condensed (SIL OFL 1.1). AI models are not bundled; their
licences are shown before download (Apache-2.0, or CC-BY-4.0 for OPUS-MT zh→en; SMaLL-100: MIT base model,
ONNX Runtime MIT). The SMaLL-100 assets are deployed with the site but not committed to Git.

# Privacy and offline operation

**All user-generated content stays on the user's device.** Video, audio, images, subtitles, projects and
exports are processed in the browser and never uploaded. There is no backend, no account, no analytics, no
telemetry and no third-party script.

## What goes over the network

| Request | When | Contains |
|---|---|---|
| App files (HTML, JS, CSS, fonts, icons, ONNX runtime) from the app's own origin | first visit, updates | nothing about the user |
| Whisper small and SMaLL-100 model chunks from the app's own origin (`/models/…`) | only after the user confirms a download in *AI → Models* | a GET of a static file; no audio, text or project data. Transcription and translation themselves make **no** request |

Nothing else is allowed. The Content-Security-Policy `connect-src` is `'self' blob: data:`, so the page cannot
contact any other host (Hugging Face included). Legacy models (Whisper tiny/base/small, OPUS-MT) can only be
imported from a local folder.

## Where data is stored (in this browser only)

| Data | Storage |
|---|---|
| Projects (autosave, saved versions) | IndexedDB |
| Media | **not copied**: metadata, plus a file handle where File System Access exists |
| Preferences | localStorage |
| AI models | OPFS `vew-models/<id>/<version>/` or IndexedDB `vew-model-chunks` (Whisper small, SMaLL-100); Cache Storage `vew-models-v1` (imported legacy models) |
| App shell | Cache Storage `vew-shell-*`, `vew-runtime-v1` (no media is ever cached) |
| Exports | the file you choose; temporary OPFS file while exporting |

Clearing the site's data in the browser settings deletes saved projects, file permissions and downloaded models.
The Settings dialog warns about this. Original media files on disk are never modified.

## Proof by tests

`tests/e2e/offline-privacy.spec.ts`:

* **privacy**: records every request during import, editing, subtitles and an MP4 export. It asserts that no
  request leaves the origin, that there is no non-GET request (so no upload body exists), that every request
  path is a static app file, and that no request carries the subtitle text.
* **offline**: after the first visit the browser goes offline. The app reloads from the service worker,
  restores the project, imports media and exports an MP4 entirely offline.

`tests/e2e/small100.spec.ts` asserts that during SMaLL-100 download and translation (online and offline) no
request leaves the origin, every request is a body-less GET, and no URL contains subtitle text.
`tests/e2e/ai.spec.ts` (opt-in) asserts that the only cross-origin requests during AI use are body-less GETs to
Hugging Face model files.

## Security headers

COOP `same-origin`, COEP `require-corp`, CORP `same-origin`, `X-Content-Type-Options: nosniff`,
`Referrer-Policy: no-referrer`, a restrictive `Permissions-Policy`, and a CSP without inline scripts and with
`frame-ancestors 'none'` (see `public/_headers`). `scripts/check-dist.mjs` verifies them in every build.
Subtitle and project text is treated as untrusted: it is rendered as plain text, never as HTML.

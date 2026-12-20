# Offline mode

* **App shell**: the service worker precaches the HTML, every JS/CSS chunk (workers included) and icons in a
  versioned cache `vew-shell-<build>`. Old shells are deleted on activation.
* **Runtime cache** `vew-runtime-v1`: fonts, model runtime files (Transformers.js, ORT `.mjs`/`.wasm`, manifests)
  and legacy runtime files, cached on first use. *AI → Models → Offline use → Download offline editing
  components* fetches all of them in one step.
* **Not cached by the service worker**: model weight chunks (`/models/**.partNNN`), which live in OPFS (see
  MODEL_STORAGE.md). `/models/catalog.json` and `/version.json` are network-first, so they are never stale
  online.
* **Status panel**: application resources, fonts, Whisper, SMaLL-100, runtime files, export engine (WebCodecs),
  and an overall *Offline editing: Ready*.

Verified (`whisper.spec.ts` D): with the network off, the app reloads, a new project imports a video, Whisper
transcribes it, SMaLL-100 translates it to Chinese, a subtitle is edited, and SRT and MP4 (both languages burned
in) are exported. ffprobe confirms H.264 + AAC.

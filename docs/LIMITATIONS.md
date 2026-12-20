# Known limitations

## Not ported from the native app

* **OCR-based text detection, footage search, highlight reels, lyrics alignment** (Vision / remote models in the
  native app). These were optional in the web spec and are not implemented.
* **Region text removal** exists as blur, pixelate, solid colour or patch fill over a rectangle drawn by the user.
  It is **not AI inpainting**, and the UI does not call it that.
* **Split-screen wizard** (pick 1–4 videos and a layout in one step). Split-screen projects from the native app
  open and render correctly, and cells can be set per clip in the inspector, but there is no wizard.
* **Translation through Codex/Claude accounts** is replaced by local OPUS-MT, which is smaller and less fluent.
  fr↔zh pivots through English.
* **HDR / 10-bit export.** Output is 8-bit SDR. HDR sources show a warning, and colours may look flat.
* **Local library folder** browsing (native setting) is not available. Browsers cannot scan folders without a
  user gesture per folder.

## Browser constraints

* Without File System Access (Safari, Firefox), media cannot be reopened automatically after a reload: the
  user imports the same files again, and they relink by name.
* Native `.frzh` projects reference absolute macOS paths, which a browser cannot open. Media must be imported
  once to relink.
* Fonts: Avenir Next Condensed, Arial and PingFang are mapped to bundled OFL fonts (Roboto Condensed, Noto Sans,
  Noto Sans SC). Line breaks can differ slightly from the native app.
* Storage can be evicted by the browser unless persistent storage is granted (*Settings → Storage*).
* Codec availability depends on the browser and hardware. Unsupported export formats are disabled, not faked.
* Reverse playback decodes backwards and previews more slowly than forward playback.

## Not verified

* Safari, Firefox, Edge, and Windows in general: only Chrome on macOS was automated.
* WebGPU inference for Whisper (no WebGPU adapter in headless Chrome on the build machine).
* Sources larger than 5 GB and exports longer than about 1 minute. The design streams; it was not measured.
* Accessibility beyond keyboard shortcuts, labels and tooltips (no screen-reader audit).

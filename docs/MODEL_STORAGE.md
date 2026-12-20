# Model storage in the browser

* **Where**: OPFS `vew-models/<model id>/<version>/`. Chunk paths with a sub-directory (Whisper's `onnx/…`) are
  stored under flat names (`onnx~…`). Without OPFS, IndexedDB `vew-model-chunks` is used. Model storage is
  separate from projects (IndexedDB `vew-*`) and from the app shell caches.
* **Record** (`record.json` per version): model id, version, manifest and its SHA-256, the verified chunk list,
  install state, bytes, `verifiedAt` (last full verification) and `lastUsedAt`. A model is `installed` only once
  every chunk and every reconstructed file has matched its SHA-256. The record is written last, so an
  interrupted download is never reported as installed.
* **Download**: only after an explicit click and a consent panel naming this site's host. At most 3 chunk
  requests run at once, with streamed byte progress, speed and ETA. Pause/resume/cancel/retry are supported. An
  interrupted download resumes at the first missing chunk after a reload.
* **Integrity**: every chunk is checked on arrival (an HTML fallback or wrong hash is refused and retried).
  Every file is checked again after reconstruction. Whisper's worker re-checks the file hashes when it loads
  them; a mismatch marks the model *Corrupted*, and *Repair* downloads only the bad chunks.
* **Quota**: before downloading, `navigator.storage.estimate()` must show room for the missing bytes plus 5 %.
  Otherwise it stops with a clear message. Nothing is ever deleted to make room. *Keep models stored*
  calls `navigator.storage.persist()`.
* **Versions**: each version has its own directory. A new version installs beside the old one, which is
  removed only after the new one verifies.
* **Delete** removes that model's directory and record only.

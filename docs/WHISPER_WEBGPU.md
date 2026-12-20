# Whisper small · WebGPU FP16

Package: `onnx-community/whisper-small` at revision `36050c46…`, FP16 encoder (176 607 756 B, 9 parts) and
merged decoder (308 583 076 B, 15 parts), served from `/models/whisper-small/webgpu-fp16/v1/`. The runtime is the
package's own Transformers.js 3.7.6 plus the ONNX Runtime Web JSEP build. It runs in `src/workers/whisper.worker.ts`.

## Configuration (as in the supplied loader)

`env.allowRemoteModels = false`, `allowLocalModels = true`, `useBrowserCache = false`, `useFSCache = false`,
`useCustomCache = true` (a cache object that reads and verifies files from OPFS), `localModelPath` = the
package directory, `wasmPaths` = its `runtime/`, `numThreads = 1`, `local_files_only: true`, `dtype: 'fp16'`,
task `transcribe`, `chunk_length_s: 30`, timestamps on. There is no global `fetch` patch and no remote host.

## Device placement: measured, not assumed

On Apple M2 Pro (Metal 3, `shader-f16` available), Chrome:

| Placement | 6 s French clip | Result |
|---|---|---|
| encoder WebGPU + decoder WebGPU (the package default) | — | **wrong**: "- - - - …", empty, or cut after 3 words, at every graph optimization level |
| encoder WASM + decoder WebGPU | — | **wrong** (empty) |
| encoder WebGPU + decoder WASM | 4.9 s | correct |
| encoder WASM + decoder WASM | 13.8 s | correct |

The merged FP16 decoder gives wrong results on this WebGPU backend, while the encoder is correct there. The app
therefore uses:

* **GPU mode** (default when `shader-f16` and the buffer limits are present): the encoder (the heavy part) runs
  on WebGPU FP16 and the decoder on WebAssembly. The UI says exactly this: *GPU encoder (WebGPU FP16) + CPU
  decoder (WASM)*.
* **CPU mode** (*Whisper small · CPU only*, and the only mode without WebGPU FP16): both graphs on WebAssembly,
  with the same weights. It is about 3× slower.

Nothing switches mode silently, and there is no remote fallback.

## Pipeline

16 kHz mono mix of the timeline (speed, trims, mutes applied; music excluded) → 30 s windows with 5 s overlap
(one level of chunking, done by the app; each window is transcribed whole) → language detection on the first
window with sound (fr/en/zh logits) when *Automatic* is chosen → silent windows skipped → overlap reconciliation
→ hallucination filter → cues. A selected clip or the in/out range can be transcribed alone.

## Verified (local, Chrome, Apple M2 Pro, `tests/e2e/whisper.spec.ts`)

* French, English and Chinese, with the language forced or detected automatically (6 cases): correct text and
  language. Chinese comes out in traditional characters, as Whisper often does.
* 46 s of French across window boundaries: 10 cues, no duplicated sentence at the overlaps. 31 s including model
  load (real-time factor 0.67). Two homophone errors on the synthetic voice ("Seine" → "scène").
* Music without speech: no invented sentence. Portrait video. Two clips (correct timeline offsets). A trimmed
  clip (the cut part is not transcribed).
* Model load from OPFS: 2.3–2.7 s. The *Test the model* button reports the real device placement.

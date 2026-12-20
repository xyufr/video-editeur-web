// The self-hosted model packages the app knows. The same values are pinned in scripts/models.config.mjs, which
// installs and verifies the static files; /models/catalog.json is generated from there and is informational.
import type { ModelDescriptor } from './types';

export const WHISPER_SMALL: ModelDescriptor = {
  id: 'whisper-small-webgpu-fp16',
  version: 'v1',
  title: 'Whisper small',
  task: 'speech-recognition',
  path: '/models/whisper-small/webgpu-fp16/v1/',
  manifestSha256: '013faaf22a47fdaa14047074afdd974a1fa59ab81128f5a3539685d9e0c80acc',
  bytesHint: 489590483,
  partsHint: 35,
  weightChunks: 24,
  runtimeFiles: ['manifest.json', 'runtime/transformers.min.js', 'runtime/ort-wasm-simd-threaded.jsep.mjs', 'runtime/ort-wasm-simd-threaded.jsep.wasm'],
  backend: 'WebGPU · FP16',
  license: 'Apache-2.0 (OpenAI Whisper, onnx-community/whisper-small) · Transformers.js Apache-2.0 · ONNX Runtime MIT',
  licenseUrl: 'https://huggingface.co/onnx-community/whisper-small/tree/36050c46d777d46dc4b5f43f6d90574fc38f8732',
  check: (m) => m.revision === '36050c46d777d46dc4b5f43f6d90574fc38f8732' && m.device === 'webgpu' && m.dtype === 'fp16' && m.sampleRate === 16000,
};

export const SMALL100: ModelDescriptor = {
  id: 'small100-fr-zh-en',
  // Release 2 (SMaLL100-Cloudflare-v2.zip): new weights and translator, served from its own directory; the
  // package's manifest still says "v1".
  version: 'v2',
  manifestVersion: 'v1',
  title: 'SMaLL-100 FR / ZH / EN',
  task: 'translation',
  path: '/models/small100-fr-zh-en/v2/',
  manifestSha256: '8cd080b5d414264348630947707b375f2edf2bbee929bd0300f0d3aa4d0bf3db',
  bytesHint: 249552530,
  partsHint: 19,
  weightChunks: 19,
  runtimeFiles: ['manifest.json', 'translator.mjs', 'runtime/ort.wasm.min.mjs', 'runtime/ort-wasm-simd-threaded.mjs', 'runtime/ort-wasm-simd-threaded.wasm'],
  backend: 'WebAssembly · INT8',
  license: 'MIT (SMaLL-100 base model, alirezamsh/small100) · ONNX Runtime MIT',
  licenseUrl: 'https://huggingface.co/alirezamsh/small100',
  check: (m) => Array.isArray(m.languages) && ['fr', 'zh', 'en'].every((l) => (m.languages as string[]).includes(l)),
};

export const SELF_HOSTED = [WHISPER_SMALL, SMALL100];
/** Recommended bundle: French-Chinese bilingual subtitles. */
export const RECOMMENDED = [WHISPER_SMALL, SMALL100];
export const RECOMMENDED_BYTES = RECOMMENDED.reduce((n, d) => n + d.bytesHint, 0);

export const modelBase = (d: ModelDescriptor, origin = globalThis.location?.origin ?? 'http://localhost') => new URL(d.path, origin).href;

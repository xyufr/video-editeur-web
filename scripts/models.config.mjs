// The self-hosted model packages: where they come from (the supplied ZIPs in docs/model/), where they go
// (public/models/<id>/<version>/) and the values every check pins. The app pins the same manifest hashes in
// src/ai/models/registry.ts. A new release gets a new versioned directory and new values here.

export const CLOUDFLARE_MAX_ASSET = 25 * 1024 * 1024;
export const MAX_PART_BYTES = 20 * 1024 * 1024;

export const MODELS = [
  {
    id: 'whisper-small-webgpu-fp16',
    title: 'Whisper small · WebGPU FP16',
    task: 'speech-recognition',
    path: 'models/whisper-small/webgpu-fp16/v1',
    version: 'v1',
    zip: {
      name: 'Whisper-small-WebGPU-FP16-Cloudflare-v1.zip',
      env: 'WHISPER_ZIP',
      bytes: 454797538,
      // Not supplied with the package: the SHA-256 measured when the package was first installed (2026-12-20).
      sha256: '9cc0fe24a41d65ddfeb2002daec3fbe832ff310453b0833f66c549c5fed58e05',
    },
    manifestSha256: '013faaf22a47fdaa14047074afdd974a1fa59ab81128f5a3539685d9e0c80acc',
    totalBytes: 489590483,
    /** ONNX weight chunks only (the 11 configuration and tokenizer files are not split). */
    weightChunks: { count: 24, match: (path) => /\.onnx\.part\d+$/.test(path) },
    logical: {
      'onnx/encoder_model_fp16.onnx': { bytes: 176607756, sha256: '5549cd8666ff4b694ceb128bfa48b95bdcceec29075cf2c2212f90002cc058de', parts: 9 },
      'onnx/decoder_model_merged_fp16.onnx': { bytes: 308583076, sha256: '22aba6c7f5193701cbe1519051b6ef097eb530ad6887b7093065ec59b830f61d', parts: 15 },
    },
    manifestCheck: (m) => m.id === 'whisper-small-webgpu-fp16' && m.version === 'v1' && m.revision === '36050c46d777d46dc4b5f43f6d90574fc38f8732' && m.device === 'webgpu' && m.dtype === 'fp16' && m.sampleRate === 16000,
    supportFiles: [
      'manifest.json', 'worker.mjs', 'loader.mjs', 'demo.mjs', 'index.html', 'WHISPER-LICENSE.txt',
      'runtime/transformers.min.js', 'runtime/ort-wasm-simd-threaded.jsep.mjs', 'runtime/ort-wasm-simd-threaded.jsep.wasm', 'runtime/LICENSE', 'runtime/ORT-LICENSE',
    ],
    /** Files the app's worker needs besides the chunks (cached by the service worker for offline use). */
    runtimeFiles: ['manifest.json', 'runtime/transformers.min.js', 'runtime/ort-wasm-simd-threaded.jsep.mjs', 'runtime/ort-wasm-simd-threaded.jsep.wasm'],
    testPageInlineScript: false,
    catalog: {
      languages: ['fr', 'en', 'zh', 'auto'], device: 'webgpu', dtype: 'fp16', requires: ['webgpu', 'shader-f16'],
      runtime: 'Transformers.js 3.7.6 + ONNX Runtime Web (JSEP/WebGPU)', source: 'onnx-community/whisper-small@36050c46d777d46dc4b5f43f6d90574fc38f8732',
      license: 'Apache-2.0 (OpenAI Whisper) · Transformers.js Apache-2.0 · ONNX Runtime MIT',
    },
  },
  {
    id: 'small100-fr-zh-en',
    title: 'SMaLL-100 FR / ZH / EN',
    task: 'translation',
    // Release 2 (repaired "R2" weights, repetition guard in translator.mjs). The ZIP keeps the v1 directory and
    // manifest version for drop-in use; this site serves it from a new versioned path so caches and stored v1
    // copies can never mix with it (old v1 URLs are immutable-cached for a year).
    path: 'models/small100-fr-zh-en/v2',
    version: 'v2',
    zip: {
      name: 'SMaLL100-Cloudflare-v2.zip',
      env: 'SMALL100_ZIP',
      bytes: 168188048,
      sha256: '413401e552554e4a6889893f2ecb08eb2f59f4691cc1246e66fa4787f963177e',
      root: 'models/small100-fr-zh-en/v1',
    },
    manifestSha256: '8cd080b5d414264348630947707b375f2edf2bbee929bd0300f0d3aa4d0bf3db',
    totalBytes: 249552530,
    weightChunks: { count: 19, match: () => true },
    vocabSize: 41700,
    manifestCheck: (m) => m.id === 'small100-fr-zh-en' && m.version === 'v1' && JSON.stringify([...m.languages].sort()) === JSON.stringify(['en', 'fr', 'zh']),
    supportFiles: [
      'manifest.json', 'worker.mjs', 'translator.mjs', 'loader.mjs', 'client.mjs', 'index.html',
      'runtime/ort.wasm.min.mjs', 'runtime/ort-wasm-simd-threaded.mjs', 'runtime/ort-wasm-simd-threaded.wasm',
    ],
    runtimeFiles: ['manifest.json', 'translator.mjs', 'runtime/ort.wasm.min.mjs', 'runtime/ort-wasm-simd-threaded.mjs', 'runtime/ort-wasm-simd-threaded.wasm'],
    testPageInlineScript: true,
    catalog: {
      languages: ['fr', 'zh', 'en'], device: 'wasm', dtype: 'int8', requires: ['webassembly'],
      runtime: 'ONNX Runtime Web (WASM, 1 thread) + supplied translator.mjs', source: 'custom SMaLL-100 (alirezamsh/small100) FR/ZH/EN',
      license: 'MIT (SMaLL-100) · ONNX Runtime MIT',
    },
  },
];

export const BUNDLES = [
  { id: 'fr-zh-bilingual', models: ['whisper-small-webgpu-fp16', 'small100-fr-zh-en'] },
];

export const modelById = (id) => MODELS.find((m) => m.id === id);

/** The catalog served at /models/catalog.json (informational: the app pins the manifest hashes itself). */
export function buildCatalog(sizes = {}) {
  return {
    schema: 1,
    models: MODELS.map((m) => ({
      id: m.id, title: m.title, task: m.task, version: m.version, path: `/${m.path}/`,
      manifest: 'manifest.json', manifestSha256: m.manifestSha256, totalBytes: m.totalBytes,
      chunks: m.weightChunks.count, worker: 'worker.mjs', testPage: 'index.html',
      runtimeFiles: m.runtimeFiles, runtimeBytes: sizes[m.id] ?? undefined,
      ...m.catalog,
    })),
    bundles: BUNDLES.map((b) => ({ ...b, totalBytes: b.models.reduce((n, id) => n + modelById(id).totalBytes, 0) })),
  };
}

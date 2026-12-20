// Whisper small (WebGPU, FP16) speech-recognition worker. It follows the supplied package's worker.mjs and
// loader.mjs: Transformers.js 3.7.6 and its ONNX Runtime Web (JSEP) build come from the model's versioned
// static directory (same origin, cached by the service worker for offline use), remote models are disabled,
// and every model file is served to Transformers.js through env.customCache. Unlike the supplied loader, the
// files are read from local storage (OPFS / IndexedDB) where the download manager put them, never from the
// network, and each reconstructed file is verified (size + SHA-256) before use.
//
// Execution (measured on Apple M2 Pro / Chrome, see docs/WHISPER_WEBGPU.md): with the supplied FP16 weights the
// merged decoder produces garbage on WebGPU ("- - - -", empty or cut text, with any graph optimisation level),
// while the encoder is correct there. So mode "gpu" runs the encoder on WebGPU (FP16, the heavy part) and the
// decoder on WebAssembly; mode "cpu" runs both on WebAssembly (correct, about 3× slower). Same weights in both
// modes. Mode "gpu" needs shader-f16 and refuses with code "unsupported" otherwise; nothing ever switches mode
// silently, and nothing runs remotely. One pipeline serves a job; requests run one at a time; "dispose" frees it.
import { WHISPER_SMALL } from '../ai/models/registry';
import { chunkStore } from '../ai/models/store';
import { sha256Hex, type ModelManifest } from '../ai/models/types';

export type WhisperLang = 'fr' | 'en' | 'zh';
export type WhisperMode = 'gpu' | 'cpu';
export type WhisperDevice = 'webgpu+wasm' | 'wasm';
export interface WhisperSegment { start: number; end: number; text: string }

export type WhisperRequest =
  | { type: 'probe'; id: string }
  | { type: 'load'; id: string; base: string; mode: WhisperMode }
  | { type: 'transcribe'; id: string; base: string; mode: WhisperMode; audio: Float32Array; offset: number; language: WhisperLang | 'auto' }
  | { type: 'dispose'; id: string };

export type WhisperResponse =
  | { type: 'capabilities'; id: string; webgpu: boolean; fp16: boolean; adapter?: string }
  | { type: 'loading'; id: string; loaded: number; total: number; file?: string }
  | { type: 'ready'; id: string; ms: number; device: WhisperDevice; dtype: 'fp16' }
  | { type: 'result'; id: string; segments: WhisperSegment[]; language?: WhisperLang; ms: number; device: WhisperDevice }
  | { type: 'disposed'; id: string }
  | { type: 'error'; id: string; error: string; code?: 'unsupported' | 'not-installed' | 'corrupted' | 'device-lost'; parts?: string[] };

const MODEL = 'onnx-community/whisper-small';
const RATE = 16000;

interface TensorLike { data: ArrayLike<number>; dims: number[] }
interface AsrOutput { text: string; chunks?: { timestamp: [number, number | null]; text: string }[] }
type Asr = ((audio: Float32Array, options: Record<string, unknown>) => Promise<AsrOutput>) & {
  processor: (audio: Float32Array) => Promise<{ input_features: unknown }>;
  model: ((inputs: Record<string, unknown>) => Promise<{ logits: TensorLike }>) & { generation_config: { lang_to_id: Record<string, number>; decoder_start_token_id: number } };
  dispose(): Promise<void>;
};
interface Transformers {
  env: {
    allowRemoteModels: boolean; allowLocalModels: boolean; localModelPath: string; useBrowserCache: boolean; useFSCache: boolean; useCustomCache: boolean;
    customCache: { match(key: string | Request): Promise<Response | undefined>; put(): Promise<void> } | null;
    backends: { onnx: { wasm: { wasmPaths: string; numThreads: number; proxy?: boolean } } };
  };
  pipeline(task: string, model: string, options: Record<string, unknown>): Promise<Asr>;
  Tensor: new (type: string, data: BigInt64Array, dims: number[]) => unknown;
}

class CorruptedError extends Error { constructor(readonly parts: string[]) { super(`corrupted: ${parts.join(', ')}`); } }
class CodedError extends Error { constructor(message: string, readonly code: 'unsupported' | 'not-installed') { super(message); } }

let lib: Transformers | undefined;
let asr: Promise<Asr> | undefined;
let asrMode: WhisperMode | undefined;
let loadMs = 0;
let queue: Promise<unknown> = Promise.resolve();
const post = (m: WhisperResponse) => (self as unknown as Worker).postMessage(m);

async function probe(): Promise<{ webgpu: boolean; fp16: boolean; adapter?: string }> {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ features: Set<string>; info?: { vendor?: string; architecture?: string } } | null> } }).gpu;
  const adapter = await gpu?.requestAdapter().catch(() => null);
  return { webgpu: !!adapter, fp16: !!adapter?.features.has('shader-f16'), adapter: adapter?.info ? [adapter.info.vendor, adapter.info.architecture].filter(Boolean).join(' ') : undefined };
}

const deviceFor = (mode: WhisperMode): WhisperDevice => (mode === 'gpu' ? 'webgpu+wasm' : 'wasm');

async function load(base: string, id: string, mode: WhisperMode): Promise<Asr> {
  const started = performance.now();
  const caps = mode === 'gpu' ? await probe() : { webgpu: false, fp16: true };
  if (!caps.fp16) throw new CodedError(caps.webgpu ? 'This GPU does not support WebGPU shader-f16, which Whisper small FP16 needs' : 'WebGPU is not available in this browser', 'unsupported');
  const store = await chunkStore(WHISPER_SMALL.id, WHISPER_SMALL.version);
  const record = await store.readRecord();
  if (!record?.installed) throw new CodedError('Whisper small is not installed', 'not-installed');
  const manifest: ModelManifest = record.manifest;
  lib ??= (await import(/* @vite-ignore */ new URL('runtime/transformers.min.js', base).href)) as Transformers;
  const t = lib;
  let loaded = 0;
  const done = new Set<string>();
  const readFile = async (name: string): Promise<Uint8Array<ArrayBuffer>> => {
    const f = manifest.files[name];
    const bytes = new Uint8Array(f.bytes);
    let offset = 0;
    const bad: string[] = [];
    for (const p of f.parts) {
      const b = await store.read(p.path);
      if (!b || b.byteLength !== p.bytes) { bad.push(p.path); offset += p.bytes; continue; }
      bytes.set(b, offset);
      offset += b.byteLength;
      if (!done.has(p.path)) { done.add(p.path); loaded += p.bytes; post({ type: 'loading', id, loaded, total: manifest.totalBytes, file: name }); }
    }
    if (bad.length) throw new CorruptedError(bad);
    if ((await sha256Hex(bytes)) !== f.sha256) {
      for (const p of f.parts) { const b = await store.read(p.path); if (!b || (await sha256Hex(b)) !== p.sha256) bad.push(p.path); }
      throw new CorruptedError(bad.length ? bad : f.parts.map((p) => p.path));
    }
    return bytes;
  };
  // Configuration of the supplied loader.mjs: local files only, served from the custom cache.
  t.env.allowRemoteModels = false;
  t.env.allowLocalModels = true;
  t.env.localModelPath = new URL(base).pathname;
  t.env.useBrowserCache = false;
  t.env.useFSCache = false;
  t.env.useCustomCache = true;
  t.env.backends.onnx.wasm.wasmPaths = new URL('runtime/', base).href;
  t.env.backends.onnx.wasm.numThreads = 1;
  let failure: unknown;
  t.env.customCache = {
    async match(key) {
      const url = typeof key === 'string' ? key : key.url;
      const name = Object.keys(manifest.files).find((n) => url.endsWith('/' + n));
      if (!name) return undefined;
      try {
        const a = await readFile(name);
        return new Response(a, { headers: { 'Content-Length': String(a.byteLength), 'Content-Type': name.endsWith('.json') ? 'application/json' : 'application/octet-stream' } });
      } catch (e) { failure = e; throw e; }
    },
    async put() { /* nothing is written back */ },
  };
  try {
    const device = mode === 'gpu' ? { encoder_model: 'webgpu', decoder_model_merged: 'wasm' } : 'wasm';
    const pipe = await t.pipeline('automatic-speech-recognition', MODEL, { device, dtype: 'fp16', local_files_only: true });
    loadMs = performance.now() - started;
    return pipe;
  } catch (e) { throw failure instanceof CorruptedError ? failure : e; }
}

/**
 * Whisper language identification restricted to the editor's languages: one decoder step after
 * <|startoftranscript|> and a comparison of the <|fr|>, <|en|> and <|zh|> logits (what openai/whisper's
 * detect_language does, limited to three candidates). Transformers.js does not detect the language itself.
 */
async function detectLanguage(pipe: Asr, audio: Float32Array): Promise<WhisperLang> {
  const { input_features } = await pipe.processor(audio.subarray(0, 30 * RATE));
  const cfg = pipe.model.generation_config;
  const ids = new lib!.Tensor('int64', BigInt64Array.from([BigInt(cfg.decoder_start_token_id)]), [1, 1]);
  const { logits } = await pipe.model({ input_features, decoder_input_ids: ids });
  const vocab = logits.dims[logits.dims.length - 1];
  const base = logits.data.length - vocab;
  let best: WhisperLang = 'en', bestScore = -Infinity;
  for (const lang of ['fr', 'en', 'zh'] as const) {
    const tokenId = cfg.lang_to_id[`<|${lang}|>`];
    if (tokenId === undefined) continue;
    const score = Number(logits.data[base + tokenId]);
    if (score > bestScore) { bestScore = score; best = lang; }
  }
  return best;
}

async function transcribe(r: Extract<WhisperRequest, { type: 'transcribe' }>, pipe: Asr) {
  const device = deviceFor(r.mode);
  const started = performance.now();
  const length = r.audio.length / RATE;
  // Silent windows are skipped: Whisper tends to invent text on silence.
  let energy = 0;
  for (let k = 0; k < r.audio.length; k += 16) energy += r.audio[k] * r.audio[k];
  let segments: WhisperSegment[] = [];
  let language: WhisperLang | undefined = r.language === 'auto' ? undefined : r.language;
  if (energy / Math.max(1, r.audio.length / 16) >= 1e-6) {
    language ??= await detectLanguage(pipe, r.audio);
    // The editor sends windows of at most 30 s, so the pipeline's own chunking does not apply a second overlap.
    const out = await pipe(r.audio, { task: 'transcribe', language, chunk_length_s: 30, return_timestamps: true });
    segments = (out.chunks ?? [{ timestamp: [0, length] as [number, number], text: out.text }]).map((c) => ({
      start: r.offset + c.timestamp[0], end: r.offset + Math.min(length, c.timestamp[1] ?? length), text: c.text,
    })).filter((s) => s.text.trim() !== '' && s.end > s.start);
  }
  post({ type: 'result', id: r.id, segments, language, ms: performance.now() - started, device });
}

function fail(id: string, e: unknown) {
  if (e instanceof CorruptedError) post({ type: 'error', id, error: e.message, code: 'corrupted', parts: e.parts });
  else if (e instanceof CodedError) post({ type: 'error', id, error: e.message, code: e.code });
  else {
    const message = e instanceof Error ? e.message : String(e);
    post({ type: 'error', id, error: message, code: /device (was )?lost|GPUDevice|lost/i.test(message) ? 'device-lost' : undefined });
  }
}

self.onmessage = (e: MessageEvent<WhisperRequest>) => {
  const r = e.data;
  queue = queue.then(async () => {
    try {
      if (r.type === 'probe') { post({ type: 'capabilities', id: r.id, ...(await probe()) }); return; }
      if (r.type === 'dispose') {
        const current = asr;
        asr = undefined;
        if (current) await (await current.catch(() => undefined))?.dispose().catch(() => {});
        post({ type: 'disposed', id: r.id });
        return;
      }
      if (asr && asrMode !== r.mode) { const old = asr; asr = undefined; await (await old.catch(() => undefined))?.dispose().catch(() => {}); }
      if (!asr) {
        asrMode = r.mode;
        asr = load(r.base, r.id, r.mode);
        asr.catch(() => { asr = undefined; });
      }
      const pipe = await asr;
      if (r.type === 'load') { post({ type: 'ready', id: r.id, ms: loadMs, device: deviceFor(r.mode), dtype: 'fp16' }); return; }
      await transcribe(r, pipe);
    } catch (error) {
      // A failed inference (for example a lost GPU device) drops the session so the next request starts clean.
      if (r.type === 'transcribe') { const current = asr; asr = undefined; void current?.then((p) => p.dispose()).catch(() => {}); }
      fail(r.id, error);
    }
  });
};

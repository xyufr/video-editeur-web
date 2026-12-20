// Cancellation terminates this worker (inference cannot be interrupted mid-call).
// Local AI worker: Whisper transcription and OPUS-MT translation with Transformers.js on ONNX Runtime Web.
// The ONNX Runtime WebAssembly comes from this site (/ai-runtime), the weights from the model cache the user
// filled explicitly. Any attempt to fetch a model file that is not in that cache gets a local 404 instead of
// reaching the network, so nothing is downloaded implicitly. No audio or text ever leaves this worker.
import { MODELS, modelFileUrl, modelById, type Variant } from '../ai/catalog';
import { MODEL_CACHE } from '../ai/modelStore';
import { cleanTranslation, type TimedText } from '../core/subtitles';

export type AiRequest =
  | { type: 'transcribe'; id: number; model: string; variant: Variant; audio: Float32Array; offset: number; language: 'fr' | 'en' | 'zh' | 'auto' }
  | { type: 'translate'; id: number; models: string[]; texts: string[] };
export type AiResponse =
  | { type: 'progress'; id: number; stage: string; done: number; total: number }
  | { type: 'result'; id: number; segments?: TimedText[][]; texts?: string[]; backend: string; language?: 'fr' | 'en' | 'zh' }
  | { type: 'error'; id: number; message: string };

type Transformers = typeof import('@huggingface/transformers');
let lib: Promise<Transformers> | undefined;
let runtimeBuild = '';

async function runtime(webgpu: boolean): Promise<Transformers> {
  lib ??= (async () => {
    const t = await import('@huggingface/transformers');
    const manifest = await (await fetch('/ai-runtime/manifest.json')).json() as { builds: Record<string, { mjs: string; parts: string[]; size: number }> };
    // The asyncify build carries the WebGPU execution provider; the plain build is smaller and CPU-only.
    const name = webgpu ? 'ort-wasm-simd-threaded.asyncify' : 'ort-wasm-simd-threaded';
    const build = manifest.builds[name];
    const parts = await Promise.all(build.parts.map(async (p) => new Uint8Array(await (await fetch(`/ai-runtime/${p}`)).arrayBuffer())));
    const wasm = new Uint8Array(build.size);
    let offset = 0;
    for (const p of parts) { wasm.set(p, offset); offset += p.byteLength; }
    const onnx = t.env.backends.onnx;
    onnx.wasm!.wasmBinary = wasm.buffer;
    onnx.wasm!.wasmPaths = { mjs: new URL(`/ai-runtime/${build.mjs}`, self.location.origin).href } as never;
    // Threads need cross-origin isolation (COOP/COEP); without it ONNX Runtime runs single-threaded.
    onnx.wasm!.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1)) : 1;
    t.env.useWasmCache = false;
    t.env.useBrowserCache = false;
    t.env.allowLocalModels = false;
    t.env.useCustomCache = true;
    const cache = await caches.open(MODEL_CACHE);
    // Some loaders (config, processor) ask for `resolve/main/…` even when a revision is given: map every request
    // for a catalogued repo onto its pinned revision, which is what the cache holds.
    const pinned = (url: string) => {
      const m = /^https:\/\/huggingface\.co\/([^/]+\/[^/]+)\/resolve\/[^/]+\/(.+)$/.exec(url);
      const spec = m ? MODELS.find((x) => x.repo === m[1]) : undefined;
      return spec ? modelFileUrl(spec, decodeURIComponent(m![2])) : url;
    };
    const lookup = async (url: string) => (await cache.match(pinned(url))) ?? undefined;
    t.env.customCache = { match: lookup, put: async () => undefined };
    t.env.fetch = async (input: string | URL) => {
      const hit = await lookup(String(input));
      return hit ?? new Response(null, { status: 404, statusText: 'Not downloaded' });
    };
    runtimeBuild = name;
    return t;
  })();
  return lib;
}

const post = (m: AiResponse, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);

const pipelines = new Map<string, Promise<unknown>>();

async function getPipeline(task: 'automatic-speech-recognition' | 'translation', modelId: string, variant: Variant, id: number) {
  const m = modelById(modelId);
  if (!m) throw new Error(`Unknown model ${modelId}`);
  const v = m.variants[variant];
  if (!v) throw new Error(`${modelId} has no ${variant} variant`);
  const cache = await caches.open(MODEL_CACHE);
  for (const f of v.files) if (!(await cache.match(modelFileUrl(m, f.path)))) throw new Error(`model-not-downloaded:${modelId}`);
  const t = await runtime(variant === 'webgpu');
  const key = `${task}|${modelId}|${variant}`;
  if (!pipelines.has(key)) {
    post({ type: 'progress', id, stage: 'loading', done: 0, total: 1 });
    pipelines.set(key, t.pipeline(task, m.repo, { revision: m.revision, device: variant === 'webgpu' ? 'webgpu' : 'wasm', dtype: v.dtype as never }).catch((e: unknown) => { pipelines.delete(key); throw e; }));
  }
  return pipelines.get(key)!;
}

interface AsrOutput { text: string; chunks?: { timestamp: [number, number | null]; text: string }[] }
interface TensorLike { data: ArrayLike<number>; dims: number[] }
type Asr = ((audio: Float32Array, options: Record<string, unknown>) => Promise<AsrOutput>) & {
  processor: (audio: Float32Array) => Promise<{ input_features: unknown }>;
  model: ((inputs: Record<string, unknown>) => Promise<{ logits: TensorLike }>) & { generation_config: { lang_to_id: Record<string, number>; decoder_start_token_id: number } };
};

/**
 * Whisper language identification restricted to the editor's languages: one decoder step after
 * <|startoftranscript|> and a comparison of the <|fr|>, <|en|> and <|zh|> logits (what openai/whisper's
 * detect_language does, limited to three candidates). Transformers.js itself does not detect the language.
 */
async function detectLanguage(asr: Asr, audio: Float32Array): Promise<'fr' | 'en' | 'zh'> {
  const t = await lib!;
  const { input_features } = await asr.processor(audio.subarray(0, 30 * 16000));
  const cfg = asr.model.generation_config;
  const ids = new t.Tensor('int64', BigInt64Array.from([BigInt(cfg.decoder_start_token_id)]), [1, 1]);
  const { logits } = await asr.model({ input_features, decoder_input_ids: ids });
  const vocab = logits.dims[logits.dims.length - 1];
  const base = logits.data.length - vocab;
  let best: 'fr' | 'en' | 'zh' = 'en', bestScore = -Infinity;
  for (const lang of ['fr', 'en', 'zh'] as const) {
    const id = cfg.lang_to_id[`<|${lang}|>`];
    if (id === undefined) continue;
    const score = Number(logits.data[base + id]);
    if (score > bestScore) { bestScore = score; best = lang; }
  }
  return best;
}
type Mt = (texts: string[], options?: Record<string, unknown>) => Promise<{ translation_text: string }[]>;

async function transcribe(r: Extract<AiRequest, { type: 'transcribe' }>) {
  const asr = (await getPipeline('automatic-speech-recognition', r.model, r.variant, r.id)) as Asr;
  const rate = 16000;
  const length = r.audio.length / rate;
  // Skip silent chunks: Whisper tends to invent text on silence.
  let energy = 0;
  for (let k = 0; k < r.audio.length; k += 16) energy += r.audio[k] * r.audio[k];
  let segments: TimedText[] = [];
  let language: 'fr' | 'en' | 'zh' | undefined = r.language === 'auto' ? undefined : r.language;
  if (energy / Math.max(1, r.audio.length / 16) >= 1e-6) {
    language ??= await detectLanguage(asr, r.audio);
    const out = await asr(r.audio, {
      return_timestamps: true, task: 'transcribe', chunk_length_s: 30,
      language: { fr: 'french', en: 'english', zh: 'chinese' }[language],
    });
    segments = (out.chunks ?? [{ timestamp: [0, length] as [number, number], text: out.text }]).map((c) => ({
      start: r.offset + c.timestamp[0], end: r.offset + Math.min(length, c.timestamp[1] ?? length), text: c.text,
    })).filter((s) => s.text.trim() !== '' && s.end > s.start);
  }
  post({ type: 'result', id: r.id, segments: [segments], backend: `${r.variant} (${runtimeBuild})`, language });
}

async function translate(r: Extract<AiRequest, { type: 'translate' }>) {
  let texts = r.texts;
  for (let step = 0; step < r.models.length; step++) {
    const mt = (await getPipeline('translation', r.models[step], 'wasm', r.id)) as Mt;
    const out: string[] = [];
    // One text per call: batching pads short lines to the longest one in the batch, and OPUS-MT then
    // generates junk for them ("是的,我...,我........"). Repetition controls stop the remaining loops.
    for (let i = 0; i < texts.length; i++) {
      if (i % 4 === 0) post({ type: 'progress', id: r.id, stage: `translating ${step + 1}/${r.models.length}`, done: i, total: texts.length });
      const source = texts[i].trim();
      // Empty inputs are passed through as empty outputs (never invented).
      if (!source) { out.push(''); continue; }
      const [result] = await mt([source], { max_new_tokens: Math.min(256, 16 + source.length), no_repeat_ngram_size: 3, repetition_penalty: 1.3 });
      out.push(cleanTranslation(result?.translation_text ?? ''));
    }
    texts = out;
  }
  post({ type: 'result', id: r.id, texts, backend: `wasm (${runtimeBuild})` });
}

self.onmessage = async (e: MessageEvent<AiRequest>) => {
  const r = e.data;
  try {
    if (r.type === 'transcribe') await transcribe(r);
    else await translate(r);
  } catch (error) {
    post({ type: 'error', id: r.id, message: error instanceof Error ? error.message : String(error) });
  }
};

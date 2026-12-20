// SMaLL-100 translation worker. Loads the supplied ONNX Runtime Web build and translator.mjs from the model's
// versioned static directory (same origin, cached by the service worker for offline use) and the model chunks
// from local storage only (OPFS or IndexedDB): it never downloads model data. Each reconstructed file is
// verified (size + SHA-256) as the supplied loader does. One model instance serves every request; requests
// run one at a time. The verified single-thread WASM configuration is kept (numThreads = 1, no proxy).
import { chunkStore } from '../ai/models/store';
import { adaptResult, type TranslatorResult } from '../ai/small100/result';
import { sha256Hex, SMALL100_ID, SMALL100_VERSION, type Small100Manifest } from '../ai/small100/meta';

export type Small100Request =
  | { type: 'init'; id: string; base: string }
  | { type: 'translate'; id: string; base: string; text: string; lang: string };

export type Small100Response =
  | { type: 'loading'; id: string; loaded: number; total: number }
  | { type: 'ready'; id: string; ms: number }
  | { type: 'result'; id: string; text: string; unknown: number; truncated: boolean; repeated: boolean; ms: number }
  | { type: 'error'; id: string; error: string; code?: 'not-installed' | 'corrupted'; parts?: string[] };

interface Translator { translate(text: string, lang: string): Promise<TranslatorResult> }
interface Ort { env: { wasm: { numThreads: number; proxy: boolean; wasmPaths: string } } }

class CorruptedError extends Error { constructor(readonly parts: string[]) { super(`corrupted: ${parts.join(', ')}`); } }
class NotInstalledError extends Error {}

let model: Promise<Translator> | undefined;
let loadMs = 0;
let queue: Promise<unknown> = Promise.resolve();
const post = (m: Small100Response) => (self as unknown as Worker).postMessage(m);

async function load(base: string, id: string): Promise<Translator> {
  const started = performance.now();
  const store = await chunkStore(SMALL100_ID, SMALL100_VERSION);
  const record = await store.readRecord();
  if (!record?.installed) throw new NotInstalledError('SMaLL-100 is not installed');
  const manifest = record.manifest as Small100Manifest;
  const ort = (await import(/* @vite-ignore */ new URL('runtime/ort.wasm.min.mjs', base).href)) as Ort;
  const { create } = (await import(/* @vite-ignore */ new URL('translator.mjs', base).href)) as { create(ort: Ort, load: (name: string) => Promise<Uint8Array>): Promise<Translator> };
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.wasm.wasmPaths = new URL('runtime/', base).href;
  let loaded = 0;
  const readFile = async (name: string): Promise<Uint8Array> => {
    const f = manifest.files[name];
    if (!f) throw new Error(`Unknown file ${name}`);
    const bytes = new Uint8Array(f.bytes);
    let offset = 0;
    const bad: string[] = [];
    for (const p of f.parts) {
      const b = await store.read(p.path);
      if (!b || b.byteLength !== p.bytes) { bad.push(p.path); offset += p.bytes; continue; }
      bytes.set(b, offset);
      offset += b.byteLength;
      loaded += b.byteLength;
      post({ type: 'loading', id, loaded, total: manifest.totalBytes });
    }
    if (bad.length) throw new CorruptedError(bad);
    if ((await sha256Hex(bytes)) !== f.sha256) {
      for (const p of f.parts) { const b = await store.read(p.path); if (!b || (await sha256Hex(b)) !== p.sha256) bad.push(p.path); }
      throw new CorruptedError(bad.length ? bad : f.parts.map((p) => p.path));
    }
    return bytes;
  };
  const translator = await create(ort, readFile);
  loadMs = performance.now() - started;
  return translator;
}

function fail(id: string, e: unknown) {
  if (e instanceof CorruptedError) post({ type: 'error', id, error: e.message, code: 'corrupted', parts: e.parts });
  else if (e instanceof NotInstalledError) post({ type: 'error', id, error: e.message, code: 'not-installed' });
  else post({ type: 'error', id, error: e instanceof Error ? e.message : String(e) });
}

self.onmessage = (e: MessageEvent<Small100Request>) => {
  const r = e.data;
  queue = queue.then(async () => {
    try {
      if (!model) {
        model = load(r.base, r.id);
        model.catch(() => { model = undefined; });
      }
      const m = await model;
      if (r.type === 'init') { post({ type: 'ready', id: r.id, ms: loadMs }); return; }
      const started = performance.now();
      const out = adaptResult(await m.translate(r.text, r.lang));
      post({ type: 'result', id: r.id, ...out, ms: performance.now() - started });
    } catch (error) { fail(r.id, error); }
  });
};

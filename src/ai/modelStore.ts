// Model storage in its own Cache Storage bucket ("vew-models-v1"), separate from the app shell cache of the
// service worker and from user projects. Works on the main thread and in workers.
import { modelFileUrl, type ModelSpec, type Variant } from './catalog';

export const MODEL_CACHE = 'vew-models-v1';

export interface ModelState { downloaded: number; total: number; complete: boolean }

export async function modelState(m: ModelSpec, v: Variant): Promise<ModelState> {
  const files = m.variants[v]?.files ?? [];
  const total = files.reduce((n, f) => n + f.size, 0);
  if (typeof caches === 'undefined') return { downloaded: 0, total, complete: false };
  const cache = await caches.open(MODEL_CACHE);
  let downloaded = 0, complete = true;
  for (const f of files) {
    const r = await cache.match(modelFileUrl(m, f.path));
    if (r) downloaded += f.size; else complete = false;
  }
  return { downloaded, total, complete: complete && files.length > 0 };
}

export interface DownloadProgress { file: string; loaded: number; total: number }

/** Downloads the variant's files (skipping those already stored). Only called from an explicit user action. */
export async function downloadModel(m: ModelSpec, v: Variant, onProgress: (p: DownloadProgress) => void, signal: AbortSignal): Promise<void> {
  const files = m.variants[v]?.files ?? [];
  const total = files.reduce((n, f) => n + f.size, 0);
  const cache = await caches.open(MODEL_CACHE);
  let done = 0;
  for (const f of files) {
    const url = modelFileUrl(m, f.path);
    if (await cache.match(url)) { done += f.size; onProgress({ file: f.path, loaded: done, total }); continue; }
    // No credentials, no referrer, no user data: a plain GET of a public, pinned file.
    const response = await fetch(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status} for ${f.path}`);
    let received = 0;
    const base = done;
    const counted = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) { received += chunk.byteLength; onProgress({ file: f.path, loaded: base + received, total }); controller.enqueue(chunk); },
    }));
    const blob = await new Response(counted).blob();
    if (blob.size !== f.size) throw new Error(`Size mismatch for ${f.path}: expected ${f.size}, got ${blob.size}`);
    await cache.put(url, new Response(blob, { headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(blob.size) } }));
    done += f.size;
  }
}

/** Imports model files the user already has (for example downloaded on another machine), matched by path suffix. */
export async function importModelFiles(m: ModelSpec, v: Variant, files: File[]): Promise<{ imported: number; missing: string[] }> {
  const cache = await caches.open(MODEL_CACHE);
  const wanted = m.variants[v]?.files ?? [];
  let imported = 0;
  const missing: string[] = [];
  for (const f of wanted) {
    const base = f.path.split('/').pop()!;
    const match = files.find((x) => ((x as File & { webkitRelativePath?: string }).webkitRelativePath || x.name).endsWith(f.path)) ?? files.find((x) => x.name === base);
    if (!match) { if (!(await cache.match(modelFileUrl(m, f.path)))) missing.push(f.path); continue; }
    if (match.size !== f.size) { missing.push(`${f.path} (size ${match.size} ≠ ${f.size})`); continue; }
    await cache.put(modelFileUrl(m, f.path), new Response(match, { headers: { 'Content-Type': 'application/octet-stream' } }));
    imported++;
  }
  return { imported, missing };
}

export async function deleteModel(m: ModelSpec, v?: Variant): Promise<void> {
  const cache = await caches.open(MODEL_CACHE);
  const variants = v ? [v] : (Object.keys(m.variants) as Variant[]);
  const keep = new Set<string>();
  if (v) for (const other of Object.keys(m.variants) as Variant[]) if (other !== v) for (const f of m.variants[other]!.files) keep.add(f.path);
  for (const variant of variants) for (const f of m.variants[variant]?.files ?? []) if (!keep.has(f.path)) await cache.delete(modelFileUrl(m, f.path));
}

export async function clearAllModels(): Promise<void> {
  if (typeof caches !== 'undefined') await caches.delete(MODEL_CACHE);
}

export async function modelStorageBytes(): Promise<number> {
  if (typeof caches === 'undefined' || !(await caches.has(MODEL_CACHE))) return 0;
  const cache = await caches.open(MODEL_CACHE);
  let total = 0;
  for (const req of await cache.keys()) {
    const r = await cache.match(req);
    total += Number(r?.headers.get('Content-Length') ?? 0) || (r ? (await r.blob()).size : 0);
  }
  return total;
}

// Generic self-hosted model manager: Whisper-style chunk paths in a sub-directory ("onnx/…"), manifest pinning,
// flat OPFS names, insufficient storage, corruption repair, and the real installed manifests when present.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ModelManager, StorageError, type StorageDeps } from '../../src/ai/models/manager';
import { RECOMMENDED_BYTES, SMALL100, WHISPER_SMALL } from '../../src/ai/models/registry';
import type { ChunkStore, InstallRecord } from '../../src/ai/models/store';
import { allParts, parseManifestFor, pathFromStorage, storageName, type ModelDescriptor, type ModelManifest } from '../../src/ai/models/types';

class MemoryStore implements ChunkStore {
  readonly kind = 'opfs' as const;
  files = new Map<string, Uint8Array<ArrayBuffer>>();
  record: InstallRecord | null = null;
  async read(p: string) { return this.files.get(p) ?? null; }
  async write(p: string, d: Uint8Array<ArrayBuffer>) { this.files.set(p, d.slice()); }
  async remove(p: string) { this.files.delete(p); }
  async list() { return [...this.files].map(([path, d]) => ({ path, size: d.byteLength })); }
  async readRecord() { return this.record ? structuredClone(this.record) : null; }
  async writeRecord(r: InstallRecord) { this.record = structuredClone(r); }
  async clear() { this.files.clear(); this.record = null; }
}

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/** A small synthetic package shaped like Whisper's: config at the root, ONNX chunks under onnx/. */
function makePackage(id = 'test-asr', version = 'v1') {
  const blobs = new Map<string, Uint8Array<ArrayBuffer>>();
  const rnd = (n: number, seed: number) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (i * 31 + seed * 17) & 0xff; return b; };
  const file = (name: string, data: Uint8Array<ArrayBuffer>, chunk: number) => {
    const parts = [];
    for (let i = 0, k = 0; i < data.length; i += chunk, k++) {
      const path = data.length > chunk ? `${name}.part${String(k).padStart(3, '0')}` : name;
      const part = data.slice(i, i + chunk);
      blobs.set(path, part);
      parts.push({ path, bytes: part.length, sha256: sha(part) });
    }
    return { bytes: data.length, sha256: sha(data), parts };
  };
  const files = {
    'config.json': file('config.json', new TextEncoder().encode('{"model_type":"whisper"}') as Uint8Array<ArrayBuffer>, 1 << 20),
    'onnx/encoder_model_fp16.onnx': file('onnx/encoder_model_fp16.onnx', rnd(5000, 1), 1200),
    'onnx/decoder_model_merged_fp16.onnx': file('onnx/decoder_model_merged_fp16.onnx', rnd(7000, 2), 1500),
  };
  const manifest: ModelManifest = { id, version, totalBytes: Object.values(files).reduce((n, f) => n + f.bytes, 0), files, revision: 'r1' };
  const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest)) as Uint8Array<ArrayBuffer>;
  const d: ModelDescriptor = {
    id, version, title: 'Test ASR', task: 'speech-recognition', path: `/models/${id}/${version}/`, manifestSha256: sha(manifestBytes),
    bytesHint: manifest.totalBytes, partsHint: allParts(manifest).length, weightChunks: allParts(manifest).length - 1, runtimeFiles: [],
    backend: 'WebGPU · FP16', license: 'test', licenseUrl: '', check: (m) => m.revision === 'r1',
  };
  return { d, manifest, manifestBytes, blobs };
}

function server(pkg: ReturnType<typeof makePackage>, opts: { corrupt?: string } = {}) {
  const requests: string[] = [];
  let active = 0, maxActive = 0;
  const fetcher = (async (input: RequestInfo | URL) => {
    const path = new URL(String(input)).pathname.replace(pkg.d.path, '');
    requests.push(path);
    active++; maxActive = Math.max(maxActive, active);
    try {
      await new Promise((r) => setTimeout(r, 1));
      if (path === 'manifest.json') return new Response(pkg.manifestBytes, { headers: { 'content-type': 'application/json' } });
      const blob = pkg.blobs.get(path);
      if (!blob) return new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }); // SPA fallback
      const body = blob.slice();
      if (opts.corrupt === path) body[3] ^= 0xff;
      return new Response(body, { headers: { 'content-type': 'application/octet-stream' } });
    } finally { active--; }
  }) as typeof fetch;
  return { fetcher, requests, max: () => maxActive };
}

const deps = (store: MemoryStore, version = 'v1'): StorageDeps => ({ store: async () => store, purge: async () => store.clear(), versions: async () => (store.record ? [version] : []) });

afterEach(() => vi.unstubAllGlobals());

describe('model paths and manifests', () => {
  it('stores sub-directory chunks under flat names and maps them back', () => {
    expect(storageName('onnx/encoder_model_fp16.onnx.part003')).toBe('onnx~encoder_model_fp16.onnx.part003');
    expect(pathFromStorage('onnx~encoder_model_fp16.onnx.part003')).toBe('onnx/encoder_model_fp16.onnx.part003');
    expect(storageName('config.json')).toBe('config.json');
  });

  it('accepts only the pinned manifest and rejects unsafe chunk names', async () => {
    const pkg = makePackage();
    const m = await parseManifestFor(pkg.d, pkg.manifestBytes);
    expect(allParts(m).some((p) => p.path.startsWith('onnx/'))).toBe(true);
    const tampered = new TextEncoder().encode(JSON.stringify({ ...pkg.manifest, totalBytes: 1 }));
    await expect(parseManifestFor(pkg.d, tampered)).rejects.toThrow(/SHA-256 mismatch/);
    for (const bad of ['../evil', 'a/b/c', '/abs', 'onnx\\x']) {
      const evil = { ...pkg.manifest, files: { x: { bytes: 1, sha256: 'a', parts: [{ path: bad, bytes: 1, sha256: 'a' }] } } };
      const bytes = new TextEncoder().encode(JSON.stringify(evil));
      await expect(parseManifestFor({ ...pkg.d, manifestSha256: sha(bytes) }, bytes)).rejects.toThrow(/Unexpected file name/);
    }
    const wrongId = new TextEncoder().encode(JSON.stringify({ ...pkg.manifest, id: 'other' }));
    await expect(parseManifestFor({ ...pkg.d, manifestSha256: sha(wrongId) }, wrongId)).rejects.toThrow(/Unexpected manifest/);
  });
});

describe('ModelManager (Whisper-style package, fake network)', () => {
  it('downloads every chunk (≤3 in flight), verifies whole files, records install metadata', async () => {
    const pkg = makePackage();
    const store = new MemoryStore();
    const net = server(pkg);
    const m = new ModelManager(pkg.d, `http://site${pkg.d.path}`, net.fetcher, deps(store));
    expect((await m.refresh()).status).toBe('not-installed');
    await m.download();
    expect(m.state.status).toBe('installed');
    expect(net.max()).toBeLessThanOrEqual(3);
    expect(store.files.size).toBe(allParts(pkg.manifest).length);
    expect(store.record?.installed).toBe(true);
    expect(store.record?.manifestSha).toBe(pkg.d.manifestSha256);
    expect(typeof store.record?.verifiedAt).toBe('number');
    expect(m.state.loaded).toBe(pkg.manifest.totalBytes);
    // A second manager (reload) finds it installed without any chunk request.
    const again = server(pkg);
    const m2 = new ModelManager(pkg.d, `http://site${pkg.d.path}`, again.fetcher, deps(store));
    expect((await m2.refresh()).status).toBe('installed');
    expect(again.requests.filter((r) => r !== 'manifest.json')).toEqual([]);
  });

  it('never marks a package installed with a bad chunk; repairs only that chunk', async () => {
    const pkg = makePackage();
    const store = new MemoryStore();
    await new ModelManager(pkg.d, `http://site${pkg.d.path}`, server(pkg).fetcher, deps(store)).download();
    const victim = 'onnx/decoder_model_merged_fp16.onnx.part002';
    store.files.get(victim)![5] ^= 0xff;
    const m = new ModelManager(pkg.d, `http://site${pkg.d.path}`, server(pkg).fetcher, deps(store));
    await expect(m.download()).rejects.toThrow(/Verification failed/);
    expect(m.state.corrupted).toEqual([victim]);
    expect(store.record?.installed).toBe(false);
    const fix = server(pkg);
    await new ModelManager(pkg.d, `http://site${pkg.d.path}`, fix.fetcher, deps(store)).download();
    expect(fix.requests.filter((r) => r !== 'manifest.json')).toEqual([victim]);
    expect(store.record?.installed).toBe(true);
  });

  it('refuses an SPA HTML fallback in place of a chunk', async () => {
    const pkg = makePackage();
    pkg.blobs.delete('onnx/encoder_model_fp16.onnx.part001');
    const store = new MemoryStore();
    const m = new ModelManager(pkg.d, `http://site${pkg.d.path}`, server(pkg).fetcher, deps(store));
    await expect(m.download()).rejects.toThrow();
    expect(store.record?.installed ?? false).toBe(false);
    expect(m.state.status).not.toBe('installed');
  });

  it('stops before downloading when the storage quota is too small, and deletes nothing', async () => {
    const pkg = makePackage();
    vi.stubGlobal('navigator', { storage: { estimate: async () => ({ quota: 1000, usage: 900 }) } });
    const store = new MemoryStore();
    store.files.set('unrelated', new Uint8Array(3));
    const net = server(pkg);
    const m = new ModelManager(pkg.d, `http://site${pkg.d.path}`, net.fetcher, deps(store));
    await expect(m.download()).rejects.toBeInstanceOf(StorageError);
    expect(net.requests.filter((r) => r !== 'manifest.json')).toEqual([]);
    expect(store.files.has('unrelated')).toBe(true);
  });

  it('upgrades from an older release: offers the update, installs beside it, removes the old one only once verified', async () => {
    const pkg = makePackage('test-asr', 'v2');
    const stores = new Map<string, MemoryStore>([['v1', new MemoryStore()]]);
    const old = stores.get('v1')!;
    old.files.set('old.part000', new Uint8Array(10));
    old.record = { installed: true } as unknown as InstallRecord;
    const multi: StorageDeps = {
      store: async (v) => { if (!stores.has(v)) stores.set(v, new MemoryStore()); return stores.get(v)!; },
      purge: async (v) => { stores.delete(v); },
      versions: async () => [...stores.entries()].filter(([, st]) => st.record || st.files.size).map(([v]) => v),
    };
    // A failed download leaves the old release in place.
    const broken = makePackage('test-asr', 'v2');
    broken.blobs.delete('onnx/encoder_model_fp16.onnx.part002');
    const m0 = new ModelManager(broken.d, `http://site${broken.d.path}`, server(broken).fetcher, multi);
    expect((await m0.refresh()).status).toBe('update-available');
    await expect(m0.download()).rejects.toThrow();
    expect(stores.has('v1')).toBe(true);
    // A complete, verified download replaces it.
    const m = new ModelManager(pkg.d, `http://site${pkg.d.path}`, server(pkg).fetcher, multi);
    await m.download();
    expect(m.state.status).toBe('installed');
    expect(stores.has('v1')).toBe(false);
    expect(stores.get('v2')?.record?.installed).toBe(true);
  });

  it('deletes a model completely', async () => {
    const pkg = makePackage();
    const store = new MemoryStore();
    const m = new ModelManager(pkg.d, `http://site${pkg.d.path}`, server(pkg).fetcher, deps(store));
    await m.download();
    await m.remove();
    expect(store.files.size).toBe(0);
    expect(store.record).toBeNull();
    expect((await m.refresh()).status).toBe('not-installed');
  });
});

describe('registry against the installed packages', () => {
  const dir = join(import.meta.dirname, '../../public/models');
  it('recommended bundle is 739 143 013 bytes', () => {
    expect(RECOMMENDED_BYTES).toBe(739143013);
  });
  for (const d of [WHISPER_SMALL, SMALL100]) {
    const file = join(dir, d.path.replace('/models/', ''), 'manifest.json');
    it.skipIf(!existsSync(file))(`${d.id}: pinned manifest parses with the expected sizes`, async () => {
      const m = await parseManifestFor(d, new Uint8Array(readFileSync(file)));
      expect(m.totalBytes).toBe(d.bytesHint);
      expect(allParts(m).length).toBe(d.partsHint);
      for (const p of allParts(m)) expect(p.bytes).toBeLessThanOrEqual(25 * 1024 * 1024);
    });
  }
});

describe('bilingual layout', () => {
  it('moves the upper subtitle above a wrapped lower one, within the picture; swap is reversible', async () => {
    const { collisionShifts } = await import('../../src/engine/subtitleRenderer');
    const { swapBilingualOrder } = await import('../../src/core/project');
    const { newProject } = await import('../../src/core/project');
    // 1080×1920: French box (bottom at 1594) overlaps a two-line Chinese box (top at 1550).
    const fr = { x: 10, y: 1480, width: 1000, height: 114 }, zh = { x: 10, y: 1550, width: 1000, height: 226 };
    const [dFr, dZh] = collisionShifts([fr, zh], 1920);
    expect(dZh).toBe(0);
    expect(fr.y + dFr + fr.height).toBeLessThanOrEqual(zh.y);
    expect(fr.y + dFr).toBeGreaterThanOrEqual(0);
    // Side by side or apart: untouched.
    expect(collisionShifts([{ x: 0, y: 0, width: 100, height: 50 }, { x: 500, y: 10, width: 100, height: 50 }], 1080)).toEqual([0, 0]);
    const p = newProject();
    const swapped = swapBilingualOrder(p);
    expect(swapped.frenchStyle.y).toBe(p.chineseStyle.y);
    expect(swapped.chineseStyle.y).toBe(p.frenchStyle.y);
    expect(swapped.chineseStyle.background).toEqual(p.chineseStyle.background);
    expect(swapBilingualOrder(swapped)).toEqual(p);
  });
});

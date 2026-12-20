// Persistent local storage of model chunks, shared by every self-hosted model. Used by the main thread
// (download, import, delete) and by the inference workers (load). One backend per browser, never both, so a
// model is stored once:
//   1. OPFS (origin private file system): <root>/vew-models/<model id>/<version>/<chunk>, plus record.json
//   2. IndexedDB "vew-model-chunks" (keys <model id>/<version>/<chunk>) when OPFS writing is unavailable.
// The service worker never caches chunks, and chunks are fetched with cache: 'no-store', so the HTTP cache does
// not keep a second copy. User projects live elsewhere (IndexedDB "vew"), and nothing here ever touches them.
import { pathFromStorage, storageName, type ModelManifest } from './types';

export interface InstallRecord<M extends ModelManifest = ModelManifest> {
  id: string;
  version: string;
  manifestSha: string;
  manifest: M;
  /** Chunks stored and verified (path → SHA-256). */
  verified: Record<string, string>;
  /** True only when every chunk and every reconstructed file was verified. */
  installed: boolean;
  installedAt?: number;
  /** Source of the files: downloaded from this site, or imported from disk. */
  source?: 'download' | 'import';
  /** Last full verification and last use by an inference worker (ms since epoch). */
  verifiedAt?: number;
  lastUsedAt?: number;
}

export interface ChunkStore {
  readonly kind: 'opfs' | 'idb';
  read(path: string): Promise<Uint8Array<ArrayBuffer> | null>;
  write(path: string, data: Uint8Array<ArrayBuffer>): Promise<void>;
  remove(path: string): Promise<void>;
  /** Stored chunk names with their sizes (excluding record.json). */
  list(): Promise<{ path: string; size: number }[]>;
  readRecord(): Promise<InstallRecord | null>;
  writeRecord(r: InstallRecord): Promise<void>;
  /** Deletes this version's chunks and record. */
  clear(): Promise<void>;
}

const RECORD = 'record.json';

async function opfsWritable(): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return false;
    const root = await navigator.storage.getDirectory();
    // createWritable is needed on the main thread (Safari added it late); workers only read.
    return typeof FileSystemFileHandle !== 'undefined' && 'createWritable' in FileSystemFileHandle.prototype && !!root;
  } catch { return false; }
}

class OpfsStore implements ChunkStore {
  readonly kind = 'opfs' as const;
  constructor(private id: string, private version: string) {}
  private async dir(create: boolean): Promise<FileSystemDirectoryHandle | null> {
    try {
      let d = await navigator.storage.getDirectory();
      for (const name of ['vew-models', this.id, this.version]) d = await d.getDirectoryHandle(name, { create });
      return d;
    } catch (e) {
      if ((e as DOMException).name === 'NotFoundError') return null;
      throw e;
    }
  }
  async read(path: string) {
    const d = await this.dir(false);
    if (!d) return null;
    try {
      const f = await (await d.getFileHandle(storageName(path))).getFile();
      return new Uint8Array(await f.arrayBuffer());
    } catch (e) {
      if ((e as DOMException).name === 'NotFoundError') return null;
      throw e;
    }
  }
  async write(path: string, data: Uint8Array<ArrayBuffer>) {
    const d = (await this.dir(true))!;
    const h = await d.getFileHandle(storageName(path), { create: true });
    const w = await h.createWritable();
    try { await w.write(data); await w.close(); } catch (e) { await w.abort().catch(() => {}); throw e; }
  }
  async remove(path: string) {
    const d = await this.dir(false);
    if (d) await d.removeEntry(storageName(path)).catch(() => {});
  }
  async list() {
    const d = await this.dir(false);
    const out: { path: string; size: number }[] = [];
    if (!d) return out;
    for await (const [name, h] of (d as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
      if (h.kind === 'file' && name !== RECORD) out.push({ path: pathFromStorage(name), size: (await (h as FileSystemFileHandle).getFile()).size });
    }
    return out;
  }
  async readRecord() {
    const b = await this.read(RECORD);
    if (!b) return null;
    try { return JSON.parse(new TextDecoder().decode(b)) as InstallRecord; } catch { return null; }
  }
  async writeRecord(r: InstallRecord) { await this.write(RECORD, new TextEncoder().encode(JSON.stringify(r)) as Uint8Array<ArrayBuffer>); }
  async clear() {
    try {
      const parent = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('vew-models')).getDirectoryHandle(this.id);
      await parent.removeEntry(this.version, { recursive: true });
    } catch { /* nothing stored */ }
  }
}

const IDB_NAME = 'vew-model-chunks';
function idb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => { req.result.createObjectStore('chunks'); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return idb().then((db) => new Promise<T>((resolve, reject) => {
    const t = db.transaction('chunks', mode);
    const r = fn(t.objectStore('chunks'));
    t.oncomplete = () => { db.close(); resolve(r.result); };
    t.onerror = t.onabort = () => { db.close(); reject(t.error ?? r.error); };
  }));
}

class IdbStore implements ChunkStore {
  readonly kind = 'idb' as const;
  constructor(private id: string, private version: string) {}
  private key(path: string) { return `${this.id}/${this.version}/${path}`; }
  async read(path: string) {
    const v = await tx<ArrayBuffer | undefined>('readonly', (s) => s.get(this.key(path)) as IDBRequest<ArrayBuffer | undefined>);
    return v ? new Uint8Array(v) : null;
  }
  async write(path: string, data: Uint8Array<ArrayBuffer>) {
    const copy = data.byteOffset === 0 && data.byteLength === data.buffer.byteLength ? data.buffer : data.slice().buffer;
    await tx('readwrite', (s) => s.put(copy, this.key(path)));
  }
  async remove(path: string) { await tx('readwrite', (s) => s.delete(this.key(path))); }
  async list() {
    const prefix = this.key('');
    const keys = await tx<IDBValidKey[]>('readonly', (s) => s.getAllKeys(IDBKeyRange.bound(prefix, prefix + '\uffff')));
    const out: { path: string; size: number }[] = [];
    for (const k of keys) {
      const path = String(k).slice(prefix.length);
      if (path === RECORD) continue;
      const v = await tx<ArrayBuffer>('readonly', (s) => s.get(k) as IDBRequest<ArrayBuffer>);
      out.push({ path, size: v?.byteLength ?? 0 });
    }
    return out;
  }
  async readRecord() {
    const v = await tx<string | undefined>('readonly', (s) => s.get(this.key(RECORD)) as IDBRequest<string | undefined>);
    try { return v ? (JSON.parse(v) as InstallRecord) : null; } catch { return null; }
  }
  async writeRecord(r: InstallRecord) { await tx('readwrite', (s) => s.put(JSON.stringify(r), this.key(RECORD))); }
  async clear() {
    const prefix = this.key('');
    await tx('readwrite', (s) => s.delete(IDBKeyRange.bound(prefix, prefix + '\uffff')));
  }
}

const stores = new Map<string, Promise<ChunkStore>>();

/**
 * The store for a model version. In workers (read only) OPFS is used when it holds the record; otherwise the
 * IndexedDB store. On the main thread OPFS is chosen when it supports writing.
 */
export function chunkStore(id: string, version: string): Promise<ChunkStore> {
  const key = `${id}/${version}`;
  let s = stores.get(key);
  if (!s) {
    s = (async () => {
      const inWorker = typeof window === 'undefined';
      if (inWorker) {
        const opfs = new OpfsStore(id, version);
        try { if (await opfs.readRecord()) return opfs; } catch { /* no OPFS */ }
        if (typeof indexedDB !== 'undefined') return new IdbStore(id, version);
        return opfs;
      }
      if (await opfsWritable()) return new OpfsStore(id, version);
      return new IdbStore(id, version);
    })();
    stores.set(key, s);
  }
  return s;
}

/** Removes every stored copy of a version from both backends (used by Delete, and for old versions). */
export async function purgeVersion(id: string, version: string): Promise<void> {
  await new OpfsStore(id, version).clear().catch(() => {});
  if (typeof indexedDB !== 'undefined') await new IdbStore(id, version).clear().catch(() => {});
}

/** Versions of a model present in OPFS (to find and remove older releases after an update). */
export async function storedVersions(id: string): Promise<string[]> {
  try {
    const d = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('vew-models')).getDirectoryHandle(id);
    const out: string[] = [];
    for await (const [name, h] of (d as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) if (h.kind === 'directory') out.push(name);
    return out;
  } catch { return []; }
}

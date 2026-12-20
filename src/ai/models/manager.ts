// Download manager shared by the self-hosted models: started only by an explicit user action (Download, Resume,
// Retry, Repair, Update, Import). It reads and verifies the versioned manifest (pinned SHA-256), checks free
// space, skips chunks already stored and verified, downloads the missing ones (at most three at a time) from
// this site's static assets, checks each chunk's size and SHA-256 before storing it, then verifies every
// reconstructed file and only then marks the model installed. A corrupted chunk is downloaded again on its own.
// An older version stays usable until its replacement is completely installed and verified.
import { modelBase } from './registry';
import { chunkStore, purgeVersion, storedVersions, type ChunkStore, type InstallRecord } from './store';
import { allParts, parseManifestFor, sha256Hex, type ManifestPart, type ModelDescriptor, type ModelManifest } from './types';

export type ModelStatus = 'unknown' | 'not-installed' | 'partial' | 'downloading' | 'paused' | 'verifying' | 'installed' | 'error' | 'update-available';

export interface ModelInstallState {
  status: ModelStatus;
  /** Bytes stored and verified plus bytes received for chunks in flight. */
  loaded: number;
  total: number;
  /** Bytes per second over the last few seconds (network only). */
  speed: number;
  /** Seconds left at the current speed, when known. */
  eta?: number;
  partsDone: number;
  partsTotal: number;
  error?: string;
  /** Chunks that failed verification (repaired on their own by Retry/Repair). */
  corrupted: string[];
  backend?: 'opfs' | 'idb';
  manifest?: ModelManifest;
  installedAt?: number;
  /** An older version is installed and this release can replace it. */
  outdated?: string;
}

const CONCURRENCY = 3;
const ATTEMPTS = 3;

export class StorageError extends Error {}

type Listener = (s: ModelInstallState) => void;

/** Storage access, injectable for tests. */
export interface StorageDeps {
  store(version: string): Promise<ChunkStore>;
  purge(version: string): Promise<void>;
  versions(): Promise<string[]>;
}
export const storageFor = (d: ModelDescriptor): StorageDeps => ({ store: (v) => chunkStore(d.id, v), purge: (v) => purgeVersion(d.id, v), versions: () => storedVersions(d.id) });

export class ModelManager {
  state: ModelInstallState;
  private listeners = new Set<Listener>();
  private abort?: AbortController;
  private samples: { t: number; bytes: number }[] = [];
  private networkBytes = 0;
  private running?: Promise<void>;

  private base: string;
  private fetcher: typeof fetch;
  private deps: StorageDeps;

  constructor(readonly descriptor: ModelDescriptor, base?: string, fetcher?: typeof fetch, deps?: StorageDeps) {
    this.base = base ?? modelBase(descriptor);
    this.fetcher = fetcher ?? ((...a) => fetch(...a));
    this.deps = deps ?? storageFor(descriptor);
    this.state = { status: 'unknown', loaded: 0, total: descriptor.bytesHint, speed: 0, partsDone: 0, partsTotal: descriptor.partsHint, corrupted: [] };
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }
  private set(patch: Partial<ModelInstallState>) {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn(this.state);
  }

  get busy() { return this.state.status === 'downloading' || this.state.status === 'verifying'; }

  /** Reads the local install state (no network). */
  async refresh(): Promise<ModelInstallState> {
    if (this.busy) return this.state;
    const store = await this.deps.store(this.descriptor.version);
    const record = await store.readRecord();
    const outdated = (await this.deps.versions()).find((v) => v !== this.descriptor.version);
    if (!record) {
      const stored = await store.list();
      const bytes = stored.reduce((n, f) => n + f.size, 0);
      this.set({ status: outdated ? 'update-available' : bytes ? 'partial' : 'not-installed', loaded: bytes, partsDone: 0, backend: store.kind, outdated, error: undefined, eta: undefined, speed: 0 });
      return this.state;
    }
    const parts = allParts(record.manifest);
    const done = parts.filter((p) => record.verified[p.path] === p.sha256);
    const loaded = done.reduce((n, p) => n + p.bytes, 0);
    const current = record.manifestSha === this.descriptor.manifestSha256;
    this.set({
      status: record.installed && current ? 'installed' : !current ? 'update-available' : this.state.status === 'paused' ? 'paused' : this.state.status === 'error' ? 'error' : 'partial',
      loaded, total: record.manifest.totalBytes, partsDone: done.length, partsTotal: parts.length, manifest: record.manifest,
      backend: store.kind, installedAt: record.installedAt, outdated, corrupted: record.installed ? [] : this.state.corrupted, speed: 0, eta: undefined,
    });
    return this.state;
  }

  /** Fetches and verifies the manifest (5 KB, no user data) to show the real size before downloading. */
  async readManifest(): Promise<ModelManifest | undefined> {
    if (this.state.manifest) return this.state.manifest;
    try {
      const r = await this.fetcher(new URL('manifest.json', this.base), { cache: 'no-cache', credentials: 'same-origin' });
      if (!r.ok || /text\/html/.test(r.headers.get('content-type') ?? '')) return undefined;
      const m = await parseManifestFor(this.descriptor, new Uint8Array(await r.arrayBuffer()));
      this.set({ manifest: m, total: m.totalBytes, partsTotal: allParts(m).length });
      return m;
    } catch { return undefined; }
  }

  /** Download / Resume / Retry / Repair / Update: stores whatever is missing or corrupted. */
  download(): Promise<void> {
    if (this.running) return this.running;
    this.running = this.run().finally(() => { this.running = undefined; });
    return this.running;
  }

  /** Stops the transfer and keeps every verified chunk (Resume continues from there). */
  pause() {
    if (this.state.status !== 'downloading') return;
    this.abort?.abort(new DOMException('paused', 'AbortError'));
  }

  /** Stops the transfer and deletes everything downloaded for this version. */
  async cancel() {
    this.abort?.abort(new DOMException('cancelled', 'AbortError'));
    await this.running?.catch(() => {});
    await this.deps.purge(this.descriptor.version);
    this.set({ status: 'not-installed', loaded: 0, partsDone: 0, speed: 0, eta: undefined, error: undefined, corrupted: [] });
  }

  /** Deletes the installed model (every version, both backends). Projects and subtitles are not touched. */
  async remove() {
    this.abort?.abort(new DOMException('cancelled', 'AbortError'));
    await this.running?.catch(() => {});
    for (const v of new Set([this.descriptor.version, ...(await this.deps.versions())])) await this.deps.purge(v);
    this.set({ status: 'not-installed', loaded: 0, partsDone: 0, speed: 0, eta: undefined, error: undefined, corrupted: [], installedAt: undefined, outdated: undefined });
  }

  /** Records that an inference worker loaded the model (shown as "last used"). */
  async touch() {
    try {
      const store = await this.deps.store(this.descriptor.version);
      const record = await store.readRecord();
      if (record?.installed) { record.lastUsedAt = Date.now(); await store.writeRecord(record); }
    } catch { /* informational only */ }
  }

  /** Marks chunks reported corrupted by the translation worker so Repair downloads only them. */
  async markCorrupted(paths: string[]) {
    const store = await this.deps.store(this.descriptor.version);
    const record = await store.readRecord();
    if (record) {
      for (const p of paths) delete record.verified[p];
      record.installed = false;
      await store.writeRecord(record);
    }
    for (const p of paths) await store.remove(p);
    await this.refresh();
    this.set({ status: 'error', corrupted: paths, error: `corrupted: ${paths.join(', ')}` });
  }

  private async manifestFor(store: ChunkStore, signal: AbortSignal): Promise<ModelManifest> {
    const record = await store.readRecord();
    if (record?.manifestSha === this.descriptor.manifestSha256) return record.manifest;
    const r = await this.fetcher(new URL('manifest.json', this.base), { cache: 'no-cache', credentials: 'same-origin', signal });
    if (!r.ok) throw new Error(`HTTP ${r.status} manifest.json`);
    if (/text\/html/.test(r.headers.get('content-type') ?? '')) throw new Error(`manifest.json not found at ${this.descriptor.path}`);
    return parseManifestFor(this.descriptor, new Uint8Array(await r.arrayBuffer()));
  }

  private tick(force = false) {
    const now = performance.now();
    this.samples.push({ t: now, bytes: this.networkBytes });
    while (this.samples.length > 2 && now - this.samples[0].t > 4000) this.samples.shift();
    const first = this.samples[0];
    const dt = (now - first.t) / 1000;
    const speed = dt > 0.5 ? (this.networkBytes - first.bytes) / dt : this.state.speed;
    if (force || this.samples.length % 4 === 0) {
      const left = this.state.total - this.state.loaded;
      this.set({ speed, eta: speed > 0 ? left / speed : undefined });
    }
  }

  private async run() {
    const abort = new AbortController();
    this.abort = abort;
    const signal = abort.signal;
    this.samples = []; this.networkBytes = 0;
    this.set({ status: 'downloading', error: undefined, speed: 0, eta: undefined });
    let store: ChunkStore | undefined;
    try {
      store = await this.deps.store(this.descriptor.version);
      const manifest = await this.manifestFor(store, signal);
      const parts = allParts(manifest);
      const record: InstallRecord = (await store.readRecord()) ?? { id: this.descriptor.id, version: this.descriptor.version, manifestSha: this.descriptor.manifestSha256, manifest, verified: {}, installed: false, source: 'download' };
      if (record.manifestSha !== this.descriptor.manifestSha256) Object.assign(record, { manifestSha: this.descriptor.manifestSha256, manifest, verified: {}, installed: false });
      record.installed = false;
      // Chunks on disk that the record does not list as verified are checked (recovers an interrupted write).
      const onDisk = new Map((await store.list()).map((f) => [f.path, f.size]));
      for (const p of parts) {
        if (record.verified[p.path] === p.sha256 && onDisk.get(p.path) === p.bytes) continue;
        delete record.verified[p.path];
        if (onDisk.get(p.path) === p.bytes) {
          const b = await store.read(p.path);
          if (b && (await sha256Hex(b)) === p.sha256) record.verified[p.path] = p.sha256;
        }
      }
      await store.writeRecord(record);
      const missing = parts.filter((p) => record.verified[p.path] !== p.sha256);
      const have = parts.filter((p) => !missing.includes(p)).reduce((n, p) => n + p.bytes, 0);
      this.set({ manifest, total: manifest.totalBytes, loaded: have, partsDone: parts.length - missing.length, partsTotal: parts.length, backend: store.kind, corrupted: [] });

      if (missing.length) {
        await this.checkSpace(missing.reduce((n, p) => n + p.bytes, 0));
        await navigator.storage?.persist?.().catch(() => false);
        const inflight = new Map<string, number>();
        let done = 0;
        const update = () => {
          const pending = [...inflight.values()].reduce((a, b) => a + b, 0);
          this.state = { ...this.state, loaded: have + done + pending };
          this.tick();
        };
        const queue = [...missing];
        const corrupted: string[] = [];
        const worker = async () => {
          for (let p = queue.shift(); p; p = queue.shift()) {
            if (signal.aborted) return;
            const bytes = await this.fetchPart(p, signal, (n) => { inflight.set(p!.path, n); update(); }, corrupted);
            inflight.delete(p.path);
            if (!bytes) continue;
            try { await store!.write(p.path, bytes); } catch (e) { throw storageError(e); }
            record.verified[p.path] = p.sha256;
            await store!.writeRecord(record);
            done += p.bytes;
            this.set({ partsDone: this.state.partsDone + 1 });
            update();
          }
        };
        const results = await Promise.allSettled(Array.from({ length: Math.min(CONCURRENCY, missing.length) }, worker));
        const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
        if (signal.aborted) throw signal.reason ?? new DOMException('aborted', 'AbortError');
        if (failed) throw failed.reason;
        if (corrupted.length) { this.set({ corrupted }); throw new Error(`SHA-256 mismatch after ${ATTEMPTS} attempts: ${corrupted.join(', ')}`); }
      }

      // Every reconstructed file must match its SHA-256 before the model counts as installed.
      this.set({ status: 'verifying', speed: 0, eta: undefined });
      const bad = await verifyReconstructed(store, manifest, signal);
      if (bad.length) {
        for (const p of bad) { delete record.verified[p]; await store.remove(p); }
        await store.writeRecord(record);
        this.set({ corrupted: bad });
        throw new Error(`Verification failed for ${bad.join(', ')}; press Retry to download only these chunks`);
      }
      record.installed = true;
      record.installedAt = Date.now();
      record.verifiedAt = record.installedAt;
      await store.writeRecord(record);
      // An update replaces older releases (only after the new one is complete).
      for (const v of await this.deps.versions()) if (v !== this.descriptor.version) await this.deps.purge(v);
      await this.warmRuntime();
      this.set({ status: 'installed', loaded: manifest.totalBytes, partsDone: parts.length, installedAt: record.installedAt, outdated: undefined, speed: 0, eta: undefined });
    } catch (e) {
      const reason = (e as Error)?.message;
      if ((e as DOMException)?.name === 'AbortError' && reason === 'paused') { await this.refresh(); this.set({ status: 'paused', speed: 0, eta: undefined }); return; }
      if ((e as DOMException)?.name === 'AbortError') { this.set({ speed: 0, eta: undefined }); return; }
      await this.refresh().catch(() => {});
      this.set({ status: 'error', error: reason ?? String(e), speed: 0, eta: undefined });
      throw e;
    } finally {
      if (this.abort === abort) this.abort = undefined;
    }
  }

  /**
   * Requests the small runtime files once so the service worker caches them (offline translation right after
   * installing, before the first translation). About 12 MB; the model chunks are not involved.
   */
  async warmRuntime() {
    for (const f of this.descriptor.runtimeFiles) {
      try { const r = await this.fetcher(new URL(f, this.base), { credentials: 'same-origin' }); await r.arrayBuffer(); } catch { /* offline: cached on first use instead */ }
    }
  }

  private async checkSpace(needed: number) {
    const est = await navigator.storage?.estimate?.().catch(() => undefined);
    if (!est?.quota) return;
    const free = est.quota - (est.usage ?? 0);
    // Keep 5 % headroom for projects; never free space by deleting anything.
    if (free < needed * 1.05) throw new StorageError(`Not enough storage: ${Math.round(needed / 1e6)} MB needed, ${Math.round(free / 1e6)} MB available`);
  }

  private async fetchPart(p: ManifestPart, signal: AbortSignal, progress: (n: number) => void, corrupted: string[]): Promise<Uint8Array<ArrayBuffer> | null> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      if (signal.aborted) throw signal.reason;
      try {
        const r = await this.fetcher(new URL(p.path, this.base), { cache: 'no-store', credentials: 'same-origin', signal });
        if (!r.ok || !r.body) throw new Error(`HTTP ${r.status} ${p.path}`);
        // Static asset SPA fallback answers a missing file with index.html: never take that for a chunk.
        if (/text\/html/.test(r.headers.get('content-type') ?? '')) throw new Error(`${p.path} not found on the server`);
        const buf = new Uint8Array(p.bytes);
        let offset = 0;
        const reader = r.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (offset + value.byteLength > p.bytes) { await reader.cancel(); throw new Error(`${p.path} is larger than ${p.bytes} bytes`); }
          buf.set(value, offset);
          offset += value.byteLength;
          this.networkBytes += value.byteLength;
          progress(offset);
        }
        if (offset !== p.bytes) throw new Error(`${p.path}: ${offset} of ${p.bytes} bytes`);
        if ((await sha256Hex(buf)) !== p.sha256) { lastError = new Error(`${p.path} SHA-256 mismatch`); progress(0); continue; }
        return buf;
      } catch (e) {
        if (signal.aborted) throw signal.reason;
        lastError = e;
        progress(0);
        if (attempt < ATTEMPTS) await new Promise((r) => setTimeout(r, 500 * attempt));
      }
    }
    if (String((lastError as Error)?.message).includes('SHA-256')) { corrupted.push(p.path); return null; }
    throw lastError;
  }

  /**
   * Imports model chunks from files the user picked (for example a copy of this folder from another machine).
   * Each file is matched by name, checked against the manifest's size and SHA-256, and stored.
   */
  async importFiles(files: File[]): Promise<{ imported: number; rejected: string[] }> {
    if (this.running) throw new Error('A download is in progress');
    const store = await this.deps.store(this.descriptor.version);
    let manifest: ModelManifest | undefined;
    const manifestFile = files.find((f) => f.name === 'manifest.json');
    if (manifestFile) manifest = await parseManifestFor(this.descriptor, new Uint8Array(await manifestFile.arrayBuffer()));
    manifest ??= (await store.readRecord())?.manifest ?? (await this.readManifest());
    if (!manifest) throw new Error('manifest.json is needed (select the whole model folder)');
    const record: InstallRecord = (await store.readRecord()) ?? { id: this.descriptor.id, version: this.descriptor.version, manifestSha: this.descriptor.manifestSha256, manifest, verified: {}, installed: false, source: 'import' };
    let imported = 0;
    const rejected: string[] = [];
    for (const p of allParts(manifest)) {
      const f = files.find((x) => ((x as File & { webkitRelativePath?: string }).webkitRelativePath || '').endsWith(`/${p.path}`)) ?? files.find((x) => x.name === p.path.split('/').pop());
      if (!f) continue;
      if (f.size !== p.bytes) { rejected.push(`${p.path} (size)`); continue; }
      const bytes = new Uint8Array(await f.arrayBuffer());
      if ((await sha256Hex(bytes)) !== p.sha256) { rejected.push(`${p.path} (SHA-256)`); continue; }
      try { await store.write(p.path, bytes); } catch (e) { throw storageError(e); }
      record.verified[p.path] = p.sha256;
      imported++;
    }
    record.installed = false;
    await store.writeRecord(record);
    await this.refresh();
    // Completes verification (and fetches nothing when every chunk was imported).
    if (allParts(manifest).every((p) => record.verified[p.path] === p.sha256)) await this.download();
    return { imported, rejected };
  }
}

function storageError(e: unknown): Error {
  const name = (e as DOMException)?.name;
  if (name === 'QuotaExceededError') return new StorageError('Storage is full: free some space in the browser (projects are never deleted automatically) and press Resume');
  return e as Error;
}

/** Re-reads every logical file from storage, joins its chunks and checks size and SHA-256. Returns bad chunks. */
export async function verifyReconstructed(store: ChunkStore, manifest: ModelManifest, signal?: AbortSignal): Promise<string[]> {
  const bad: string[] = [];
  for (const file of Object.values(manifest.files)) {
    if (signal?.aborted) throw signal.reason;
    const whole = new Uint8Array(file.bytes);
    let offset = 0;
    const fileBad: string[] = [];
    for (const p of file.parts) {
      const b = await store.read(p.path);
      if (!b || b.byteLength !== p.bytes || offset + b.byteLength > file.bytes) { fileBad.push(p.path); offset += p.bytes; continue; }
      whole.set(b, offset);
      offset += b.byteLength;
    }
    if (!fileBad.length && (await sha256Hex(whole)) === file.sha256) continue;
    // Find which chunk is at fault so only it is downloaded again.
    for (const p of file.parts) {
      if (fileBad.includes(p.path)) continue;
      const b = await store.read(p.path);
      if (!b || (await sha256Hex(b)) !== p.sha256) fileBad.push(p.path);
    }
    bad.push(...(fileBad.length ? fileBad : file.parts.map((p) => p.path)));
  }
  return bad;
}

const managers = new Map<string, ModelManager>();
/** The app-wide manager of a model: downloads continue when the AI dialog is closed. */
export function managerFor(d: ModelDescriptor): ModelManager {
  let m = managers.get(d.id);
  if (!m) { m = new ModelManager(d); managers.set(d.id, m); }
  return m;
}

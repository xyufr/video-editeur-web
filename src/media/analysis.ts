// Main-thread client of the analysis worker with bounded LRU caches, multi-level waveform mipmaps,
// MemoryBudgetManager integration, and strict ImageBitmap cleanup.
import type { BeatAnalysis } from '../core/beat';
import { memoryBudget } from '../engine/memoryBudget';
import { taskScheduler } from '../engine/scheduler';
import { perfMonitor } from '../perf/monitor';
import type { AnalysisRequest } from '../workers/analysis.worker';

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; partial?: (v: unknown) => void };

let worker: Worker | undefined;
let nextId = 1;
const pending = new Map<number, Pending>();

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('../workers/analysis.worker.ts', import.meta.url), { type: 'module', name: 'analysis' });
    perfMonitor.trackWorker('analysis', 1);
    worker.onmessage = (e: MessageEvent<{ id: number; result?: unknown; partial?: unknown; error?: string }>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      if (e.data.partial !== undefined) { p.partial?.(e.data.partial); return; }
      pending.delete(e.data.id);
      if (e.data.error) p.reject(new Error(e.data.error)); else p.resolve(e.data.result);
    };
  }
  return worker;
}

type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;

function call<T>(msg: WithoutId<AnalysisRequest>, partial?: (v: unknown) => void): Promise<T> {
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject, partial });
    getWorker().postMessage({ ...msg, id });
  });
}

export const PEAKS = 100;
export const PEAKS_MED = 20; // 5x decimated mipmap for medium zoom
export const PEAKS_LOW = 4;  // 25x decimated mipmap for zoomed-out timelines

export interface Waveform {
  peaks: Float32Array;
  peaks20: Float32Array;
  peaks4: Float32Array;
  duration: number;
  complete: boolean;
}

function decimateMax(src: Float32Array, factor: number): Float32Array {
  const len = Math.ceil(src.length / factor);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    let mx = 0;
    const end = Math.min(src.length, (i + 1) * factor);
    for (let j = i * factor; j < end; j++) if (src[j] > mx) mx = src[j];
    out[i] = mx;
  }
  return out;
}

function buildWaveform(raw: { peaks: Float32Array; duration: number }, complete: boolean): Waveform {
  return {
    peaks: raw.peaks,
    peaks20: decimateMax(raw.peaks, 5),
    peaks4: decimateMax(raw.peaks, 25),
    duration: raw.duration,
    complete,
  };
}

const MAX_WAVEFORMS = 32;
const waveforms = new Map<Blob, Promise<Waveform>>();
const waveformListeners = new Map<Blob, Set<(w: Waveform) => void>>();
export const latestWaveform = new Map<Blob, Waveform>();

function reportWaveformBytes() {
  let total = 0;
  for (const w of latestWaveform.values()) {
    total += w.peaks.byteLength + w.peaks20.byteLength + w.peaks4.byteLength;
  }
  memoryBudget.setBucket('waveform', total);
}

export function waveformFor(file: Blob, onUpdate?: (w: Waveform) => void): Promise<Waveform> {
  if (onUpdate) {
    const set = waveformListeners.get(file) ?? new Set();
    set.add(onUpdate);
    waveformListeners.set(file, set);
  }
  let p = waveforms.get(file);
  if (!p) {
    if (waveforms.size >= MAX_WAVEFORMS) {
      const oldest = waveforms.keys().next().value;
      if (oldest) forgetWaveform(oldest);
    }
    const notify = (w: Waveform) => {
      latestWaveform.set(file, w);
      reportWaveformBytes();
      waveformListeners.get(file)?.forEach((f) => f(w));
    };
    p = call<{ peaks: Float32Array; duration: number }>({ type: 'waveform', file }, (v) => notify(buildWaveform(v as { peaks: Float32Array; duration: number }, false)))
      .then((r) => { const w = buildWaveform(r, true); notify(w); return w; });
    waveforms.set(file, p);
  }
  return p;
}

export function unsubscribeWaveform(file: Blob, fn: (w: Waveform) => void): void {
  const set = waveformListeners.get(file);
  if (!set) return;
  set.delete(fn);
  if (set.size === 0) waveformListeners.delete(file);
}

function forgetWaveform(file: Blob) {
  waveforms.delete(file);
  latestWaveform.delete(file);
  waveformListeners.delete(file);
  reportWaveformBytes();
}

// ------------------------------------------------------------------ Bounded LRU Thumbnail Cache

export interface Thumb { time: number; bitmap: ImageBitmap }

interface ThumbEntry {
  file: Blob;
  time: number;
  bitmap: ImageBitmap;
  bytes: number;
}

const MAX_THUMBS = 220;
const MAX_THUMB_BYTES = 32 * 1024 * 1024; // 32 MiB hard cap

// Global LRU map keyed by `${fileId}:${time}` so eviction works globally across all open videos
const fileIds = new WeakMap<Blob, number>();
let nextFileId = 1;
const idOf = (file: Blob) => {
  let id = fileIds.get(file);
  if (!id) { id = nextFileId++; fileIds.set(file, id); }
  return id;
};

const thumbLru = new Map<string, ThumbEntry>();
const thumbByFile = new Map<Blob, Map<number, ImageBitmap>>();
const thumbPending = new Map<Blob, Set<number>>();
const thumbWaiters = new Map<Blob, Set<() => void>>();
const deferredThumbWaiters = new Set<() => void>();
let thumbTotalBytes = 0;

taskScheduler.onBackgroundReady(() => {
  if (!deferredThumbWaiters.size) return;
  const list = [...deferredThumbWaiters];
  deferredThumbWaiters.clear();
  for (const fn of list) fn();
});

function addThumbWaiter(file: Blob, fn: () => void) {
  let set = thumbWaiters.get(file);
  if (!set) { set = new Set(); thumbWaiters.set(file, set); }
  set.add(fn);
}

function flushThumbWaiters(file: Blob) {
  const set = thumbWaiters.get(file);
  if (!set?.size) return;
  const list = [...set];
  set.clear();
  for (const fn of list) fn();
}

function evictThumbKey(key: string): number {
  const entry = thumbLru.get(key);
  if (!entry) return 0;
  thumbLru.delete(key);
  thumbByFile.get(entry.file)?.delete(entry.time);
  try { entry.bitmap.close(); } catch { /* ignore */ }
  thumbTotalBytes = Math.max(0, thumbTotalBytes - entry.bytes);
  perfMonitor.trackResource('imageBitmaps', -1);
  return entry.bytes;
}

function enforceThumbLimits(targetFreeBytes = 0): number {
  let freed = 0;
  while (
    thumbLru.size > 0 &&
    (thumbLru.size > MAX_THUMBS || thumbTotalBytes > MAX_THUMB_BYTES || (targetFreeBytes > 0 && freed < targetFreeBytes))
  ) {
    const oldestKey = thumbLru.keys().next().value;
    if (!oldestKey) break;
    freed += evictThumbKey(oldestKey);
    perfMonitor.recordCacheEviction(1);
  }
  memoryBudget.setBucket('thumbnail', thumbTotalBytes);
  return freed;
}

// Register thumbnails as lowest-priority evictable cache in MemoryBudgetManager
memoryBudget.registerEvictor('thumbnails', 5, (targetBytes) => enforceThumbLimits(targetBytes));

/** Thumbnails at the given source times (seconds, already quantized by the caller). Missing ones are requested. */
export function thumbnails(file: Blob, times: number[], height: number, onReady: () => void): Map<number, ImageBitmap> {
  let cache = thumbByFile.get(file);
  if (!cache) { cache = new Map<number, ImageBitmap>(); thumbByFile.set(file, cache); }
  let inFlight = thumbPending.get(file);
  if (!inFlight) { inFlight = new Set<number>(); thumbPending.set(file, inFlight); }

  const fid = idOf(file);
  const missing: number[] = [];
  let hasInFlight = false;
  for (const t of times) {
    if (cache.has(t)) {
      // LRU touch
      const k = `${fid}:${t}`;
      const e = thumbLru.get(k);
      if (e) { thumbLru.delete(k); thumbLru.set(k, e); }
    } else if (inFlight.has(t)) {
      hasInFlight = true;
    } else {
      missing.push(t);
    }
  }

  if (hasInFlight) addThumbWaiter(file, onReady);

  // Defer new thumbnail extraction while rapidly scrubbing or exporting (P4 priority),
  // and wake callers as soon as background work resumes.
  if (missing.length) {
    if (taskScheduler.shouldDeferBackground()) {
      deferredThumbWaiters.add(onReady);
    } else {
      addThumbWaiter(file, onReady);
      // Limit batch size per call so worker stays responsive
      const batch = missing.slice(0, 16);
      batch.forEach((t) => inFlight!.add(t));
      void call<Thumb[]>({ type: 'thumbs', file, times: batch, height }).then((list) => {
        // File may have been forgotten/cleared while worker was decoding
        if (thumbByFile.get(file) !== cache) {
          for (const { bitmap } of list) { try { bitmap.close(); } catch { /* ignore */ } }
          return;
        }
        for (const { time, bitmap } of list) {
          const k = `${fid}:${time}`;
          if (thumbLru.has(k)) evictThumbKey(k);
          const bytes = bitmap.width * bitmap.height * 4;
          thumbLru.set(k, { file, time, bitmap, bytes });
          cache!.set(time, bitmap);
          thumbTotalBytes += bytes;
          perfMonitor.trackResource('imageBitmaps', 1);
        }
        enforceThumbLimits();
        batch.forEach((t) => inFlight!.delete(t));
        flushThumbWaiters(file);
      }).catch(() => {
        batch.forEach((t) => inFlight!.delete(t));
        flushThumbWaiters(file);
      });
    }
  }
  return cache;
}

export function detectBeats(file: Blob, start: number, end: number): Promise<BeatAnalysis | null> {
  return call<BeatAnalysis | null>({ type: 'beats', file, start, end });
}

export function forgetFile(file: Blob) {
  forgetWaveform(file);
  const fid = fileIds.get(file);
  const cache = thumbByFile.get(file);
  if (cache && fid !== undefined) {
    for (const time of [...cache.keys()]) evictThumbKey(`${fid}:${time}`);
  }
  thumbByFile.delete(file);
  thumbPending.delete(file);
  thumbWaiters.delete(file);
  memoryBudget.setBucket('thumbnail', thumbTotalBytes);
}

/** Release all cached thumbnails and waveforms (e.g., on project switch). */
export function clearAnalysisCaches() {
  for (const key of [...thumbLru.keys()]) evictThumbKey(key);
  thumbByFile.clear();
  thumbPending.clear();
  thumbWaiters.clear();
  deferredThumbWaiters.clear();
  waveforms.clear();
  latestWaveform.clear();
  waveformListeners.clear();
  memoryBudget.setBucket('thumbnail', 0);
  memoryBudget.setBucket('waveform', 0);
}

/** Exact sample peak of a source range (seconds), read from the full-resolution peak scan. */
export async function peakOf(file: Blob, start: number, end: number): Promise<number> {
  const w = await waveformFor(file);
  const i0 = Math.max(0, Math.floor(start * PEAKS)), i1 = Math.min(w.peaks.length, Math.ceil(end * PEAKS));
  let peak = 0;
  for (let i = i0; i < i1; i++) if (w.peaks[i] > peak) peak = w.peaks[i];
  return peak;
}

/** Gain that brings a range's sample peak to −1 dBFS, clamped to the target's volume range (music: 0–1, clips: 0–2). */
export function normalizeGain(peak: number, max = 2): number | undefined {
  if (!(peak > 1e-4)) return undefined;
  return Math.max(0.01, Math.min(max, Math.round((0.891 / peak) * 100) / 100));
}

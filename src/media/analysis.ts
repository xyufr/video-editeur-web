// Main-thread client of the analysis worker with small per-file caches.
import type { BeatAnalysis } from '../core/beat';
import type { AnalysisRequest } from '../workers/analysis.worker';

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; partial?: (v: unknown) => void };

let worker: Worker | undefined;
let nextId = 1;
const pending = new Map<number, Pending>();

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('../workers/analysis.worker.ts', import.meta.url), { type: 'module', name: 'analysis' });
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

export interface Waveform { peaks: Float32Array; duration: number; complete: boolean }

const waveforms = new Map<Blob, Promise<Waveform>>();
const waveformListeners = new Map<Blob, Set<(w: Waveform) => void>>();
export const latestWaveform = new Map<Blob, Waveform>();

export function waveformFor(file: Blob, onUpdate?: (w: Waveform) => void): Promise<Waveform> {
  if (onUpdate) {
    const set = waveformListeners.get(file) ?? new Set();
    set.add(onUpdate);
    waveformListeners.set(file, set);
  }
  let p = waveforms.get(file);
  if (!p) {
    const notify = (w: Waveform) => { latestWaveform.set(file, w); waveformListeners.get(file)?.forEach((f) => f(w)); };
    p = call<{ peaks: Float32Array; duration: number }>({ type: 'waveform', file }, (v) => notify({ ...(v as { peaks: Float32Array; duration: number }), complete: false }))
      .then((r) => { const w = { ...r, complete: true }; notify(w); return w; });
    waveforms.set(file, p);
  }
  return p;
}

export interface Thumb { time: number; bitmap: ImageBitmap }
const thumbCache = new Map<Blob, Map<number, ImageBitmap>>();
const thumbPending = new Map<Blob, Set<number>>();

/** Thumbnails at the given source times (seconds, already quantized by the caller). Missing ones are requested. */
export function thumbnails(file: Blob, times: number[], height: number, onReady: () => void): Map<number, ImageBitmap> {
  const cache = thumbCache.get(file) ?? new Map<number, ImageBitmap>();
  thumbCache.set(file, cache);
  const inFlight = thumbPending.get(file) ?? new Set<number>();
  thumbPending.set(file, inFlight);
  const missing = times.filter((t) => !cache.has(t) && !inFlight.has(t));
  if (missing.length) {
    missing.forEach((t) => inFlight.add(t));
    void call<Thumb[]>({ type: 'thumbs', file, times: missing, height }).then((list) => {
      for (const { time, bitmap } of list) cache.set(time, bitmap);
      missing.forEach((t) => inFlight.delete(t));
      onReady();
    }).catch(() => missing.forEach((t) => inFlight.delete(t)));
  }
  return cache;
}

export function detectBeats(file: Blob, start: number, end: number): Promise<BeatAnalysis | null> {
  return call<BeatAnalysis | null>({ type: 'beats', file, start, end });
}

export function forgetFile(file: Blob) {
  waveforms.delete(file);
  latestWaveform.delete(file);
  thumbCache.get(file)?.forEach((b) => b.close());
  thumbCache.delete(file);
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

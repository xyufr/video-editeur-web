// Fixed-capacity struct-of-arrays Ring Buffer for performance history.
// Zero per-sample object allocations on push; bounded memory (~130 KB for 1200 samples covering 300 s at 4 Hz).
import type { HistorySample } from './types';

export interface SeriesStats {
  current: number | null;
  min: number | null;
  max: number | null;
  avg: number | null;
  p95: number | null;
  count: number;
}

export type SeriesKey =
  | 'contentFps'
  | 'uiFps'
  | 'targetFps'
  | 'frameTimeMs'
  | 'decodeTimeMs'
  | 'gpuTimeMs'
  | 'jsHeapMB'
  | 'gpuEstMB'
  | 'droppedPct'
  | 'aiMs'
  | 'encodeFps'
  | 'longTasks';

const SERIES_KEYS: SeriesKey[] = [
  'contentFps', 'uiFps', 'targetFps', 'frameTimeMs', 'decodeTimeMs', 'gpuTimeMs',
  'jsHeapMB', 'gpuEstMB', 'droppedPct', 'aiMs', 'encodeFps', 'longTasks',
];

export class PerfRingBuffer {
  readonly capacity: number;
  private head = 0;
  private count = 0;
  private ts: Float64Array;
  private cols: Record<SeriesKey, Float32Array>;
  private scratchSort: Float32Array;

  constructor(capacity = 1200) {
    this.capacity = capacity;
    this.ts = new Float64Array(capacity);
    this.cols = {
      contentFps: new Float32Array(capacity),
      uiFps: new Float32Array(capacity),
      targetFps: new Float32Array(capacity),
      frameTimeMs: new Float32Array(capacity),
      decodeTimeMs: new Float32Array(capacity),
      gpuTimeMs: new Float32Array(capacity),
      jsHeapMB: new Float32Array(capacity),
      gpuEstMB: new Float32Array(capacity),
      droppedPct: new Float32Array(capacity),
      aiMs: new Float32Array(capacity),
      encodeFps: new Float32Array(capacity),
      longTasks: new Float32Array(capacity),
    };
    this.scratchSort = new Float32Array(capacity);
  }

  get length(): number {
    return this.count;
  }

  push(s: HistorySample): void {
    const idx = this.head;
    this.ts[idx] = s.ts;
    for (const k of SERIES_KEYS) this.cols[k][idx] = s[k];
    this.head = (idx + 1) % this.capacity;
    if (this.count < this.capacity) this.count++;
  }

  clear(): void {
    this.head = 0;
    this.count = 0;
  }

  /** Iterates samples within the last `windowSec` seconds in chronological order without allocating objects. */
  forEachInWindow(windowSec: number, now: number, fn: (ts: number, idx: number) => void): void {
    if (this.count === 0) return;
    const cutoff = now - windowSec * 1000;
    const start = (this.head - this.count + this.capacity) % this.capacity;
    for (let i = 0; i < this.count; i++) {
      const idx = (start + i) % this.capacity;
      const t = this.ts[idx];
      if (t >= cutoff) fn(t, idx);
    }
  }

  valueAt(key: SeriesKey, idx: number): number {
    return this.cols[key][idx];
  }

  /** Computes current, min, max, avg, P95 over the specified time window without GC churn. */
  stats(key: SeriesKey, windowSec: number, now: number): SeriesStats {
    const col = this.cols[key];
    let n = 0;
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    let last = NaN;
    this.forEachInWindow(windowSec, now, (_t, idx) => {
      const v = col[idx];
      if (!Number.isFinite(v)) return;
      this.scratchSort[n++] = v;
      if (v < min) min = v;
      if (v > max) max = v;
      sum += v;
      last = v;
    });
    if (n === 0) return { current: null, min: null, max: null, avg: null, p95: null, count: 0 };
    const slice = this.scratchSort.subarray(0, n);
    slice.sort();
    const p95 = slice[Math.min(n - 1, Math.floor(n * 0.95))];
    return { current: last, min, max, avg: sum / n, p95, count: n };
  }

  /** Exports chronological history array for JSON/CSV report generation. */
  toArray(windowSec?: number): HistorySample[] {
    const out: HistorySample[] = [];
    const now = Date.now();
    const cutoff = windowSec ? now - windowSec * 1000 : -Infinity;
    const start = (this.head - this.count + this.capacity) % this.capacity;
    for (let i = 0; i < this.count; i++) {
      const idx = (start + i) % this.capacity;
      const t = this.ts[idx];
      if (t < cutoff) continue;
      out.push({
        ts: t,
        contentFps: this.cols.contentFps[idx],
        uiFps: this.cols.uiFps[idx],
        targetFps: this.cols.targetFps[idx],
        frameTimeMs: this.cols.frameTimeMs[idx],
        decodeTimeMs: this.cols.decodeTimeMs[idx],
        gpuTimeMs: this.cols.gpuTimeMs[idx],
        jsHeapMB: this.cols.jsHeapMB[idx],
        gpuEstMB: this.cols.gpuEstMB[idx],
        droppedPct: this.cols.droppedPct[idx],
        aiMs: this.cols.aiMs[idx],
        encodeFps: this.cols.encodeFps[idx],
        longTasks: this.cols.longTasks[idx],
      });
    }
    return out;
  }
}

/** Fixed-capacity numeric rolling window for per-frame latency percentile calculation. */
export class NumberRing {
  private buf: Float64Array;
  private scratch: Float64Array;
  private head = 0;
  private count = 0;

  constructor(readonly capacity = 256) {
    this.buf = new Float64Array(capacity);
    this.scratch = new Float64Array(capacity);
  }

  push(v: number): void {
    if (!Number.isFinite(v) || v < 0) return;
    this.buf[this.head] = v;
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) this.count++;
  }

  clear(): void {
    this.head = 0;
    this.count = 0;
  }

  get length(): number {
    return this.count;
  }

  last(): number {
    if (this.count === 0) return 0;
    return this.buf[(this.head - 1 + this.capacity) % this.capacity];
  }

  mean(): number {
    if (this.count === 0) return 0;
    let sum = 0;
    for (let i = 0; i < this.count; i++) sum += this.buf[i];
    return sum / this.count;
  }

  percentiles(): { p50: number; p95: number; p99: number; mean: number } {
    const n = this.count;
    if (n === 0) return { p50: 0, p95: 0, p99: 0, mean: 0 };
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const v = this.buf[i];
      this.scratch[i] = v;
      sum += v;
    }
    const sorted = this.scratch.subarray(0, n);
    sorted.sort();
    return {
      p50: sorted[Math.min(n - 1, Math.floor(n * 0.5))],
      p95: sorted[Math.min(n - 1, Math.floor(n * 0.95))],
      p99: sorted[Math.min(n - 1, Math.floor(n * 0.99))],
      mean: sum / n,
    };
  }
}

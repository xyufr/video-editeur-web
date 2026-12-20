// Unified Memory Budget Manager tuned for 16 GB Apple Silicon Unified Memory & integrated-GPU laptops.
// Tracks managed caches separately from JS Heap; triggers LRU eviction callbacks when pressure rises.
import { perfMonitor } from '../perf/monitor';

export type CacheBucket = 'gpu' | 'frame' | 'thumbnail' | 'audio' | 'waveform' | 'ai' | 'export';
export type MemoryPressure = 'normal' | 'elevated' | 'critical';

interface Evictor {
  id: string;
  priority: number; // lower = evicted first (e.g. thumbnails before active frames)
  evict: (targetFreeBytes: number) => number;
}

// Conservative default budget for managed media/GPU caches (512 MiB on 16GB+, 256 MiB on <=8GB)
function defaultBudgetBytes(): number {
  const dm = (globalThis.navigator as (Navigator & { deviceMemory?: number }) | undefined)?.deviceMemory;
  if (dm && dm <= 4) return 192 * 1024 * 1024;
  if (dm && dm <= 8) return 320 * 1024 * 1024;
  return 512 * 1024 * 1024;
}

export class MemoryBudgetManager {
  readonly budgetBytes: number;
  private buckets: Record<CacheBucket, number> = {
    gpu: 0,
    frame: 0,
    thumbnail: 0,
    audio: 0,
    waveform: 0,
    ai: 0,
    export: 0,
  };
  private evictors = new Map<string, Evictor>();
  private pressure: MemoryPressure = 'normal';
  private reclaiming = false;

  constructor(budgetBytes = defaultBudgetBytes()) {
    this.budgetBytes = budgetBytes;
    perfMonitor.setMemoryGauges({ memoryBudgetBytes: budgetBytes });
  }

  setBucket(bucket: CacheBucket, bytes: number): void {
    this.buckets[bucket] = Math.max(0, Math.round(bytes));
    this.sync();
  }

  getBucket(bucket: CacheBucket): number {
    return this.buckets[bucket];
  }

  /** Total managed editor cache + estimated GPU texture bytes (excludes AI weights which are tracked separately). */
  get managedBytes(): number {
    return this.buckets.gpu + this.buckets.frame + this.buckets.thumbnail + this.buckets.audio + this.buckets.waveform;
  }

  get pressureLevel(): MemoryPressure {
    return this.pressure;
  }

  registerEvictor(id: string, priority: number, evict: (targetFreeBytes: number) => number): () => void {
    this.evictors.set(id, { id, priority, evict });
    return () => { this.evictors.delete(id); };
  }

  private sync(): void {
    const managed = this.managedBytes;
    const ratio = managed / this.budgetBytes;
    this.pressure = ratio >= 0.90 ? 'critical' : ratio >= 0.72 ? 'elevated' : 'normal';
    perfMonitor.setMemoryGauges({
      estimatedGpuBytes: this.buckets.gpu,
      frameCacheBytes: this.buckets.frame,
      thumbnailCacheBytes: this.buckets.thumbnail,
      audioCacheBytes: this.buckets.audio,
      waveformCacheBytes: this.buckets.waveform,
      aiModelMemoryEstimateBytes: this.buckets.ai,
      memoryBudgetBytes: this.budgetBytes,
      pressureLevel: this.pressure,
    });
    if (this.pressure === 'critical' && !this.reclaiming) {
      this.reclaim(managed - Math.round(this.budgetBytes * 0.7));
    }
  }

  /** Ask registered caches to evict cold entries in priority order. */
  reclaim(targetBytes: number): number {
    if (targetBytes <= 0 || this.reclaiming) return 0;
    this.reclaiming = true;
    try {
      const ordered = [...this.evictors.values()].sort((a, b) => a.priority - b.priority);
      let freed = 0;
      for (const ev of ordered) {
        if (freed >= targetBytes) break;
        const got = ev.evict(targetBytes - freed);
        if (got > 0) {
          freed += got;
          perfMonitor.recordCacheEviction(1);
        }
      }
      return freed;
    } finally {
      this.reclaiming = false;
    }
  }
}

export const memoryBudget = new MemoryBudgetManager();

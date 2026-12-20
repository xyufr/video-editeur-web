// Real-Time Performance Monitor Service (V2).
// Near-zero overhead when disabled: all observers, timers and high-frequency sampling remain inactive until enabled.
// Separates low-cost per-frame counters from periodic (250–2000 ms) aggregation & UI snapshot publication.
import { PerformanceDiagnostics } from './diagnostics';
import { NumberRing, PerfRingBuffer } from './ringBuffer';
import { perfStore } from './store';
import {
  PERF_THRESHOLDS,
  type AiMetrics,
  type ExportMetrics,
  type HistorySample,
  type LeakDetectionState,
  type LeakSuspect,
  type MemoryMetrics,
  type PerfSnapshot,
  type PlaybackStatus,
  type RenderingMetrics,
  type ResourceCounter,
  type StorageMetrics,
  type WorkersTasksMetrics,
} from './types';

type ResourceKey = 'videoFrames' | 'imageBitmaps' | 'textures' | 'framebuffers' | 'canvases' | 'decoders' | 'objectUrls' | 'tensors';
type WorkerKind = 'decoder' | 'ai' | 'export' | 'analysis' | 'other';

interface BaselineCapture {
  ts: number;
  jsHeapBytes: number | null;
  estimatedGpuBytes: number;
  videoFrames: number;
  textures: number;
  imageBitmaps: number;
  workers: number;
  decoders: number;
}

function emptyCounter(): ResourceCounter {
  return { created: 0, released: 0, live: 0 };
}

function cloneCounter(c: ResourceCounter): ResourceCounter {
  return { created: c.created, released: c.released, live: c.live };
}

function readJsHeap(): { used: number | null; limit: number | null } {
  const mem = (performance as Performance & { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
  if (!mem || !Number.isFinite(mem.usedJSHeapSize)) return { used: null, limit: null };
  return { used: mem.usedJSHeapSize, limit: mem.jsHeapSizeLimit };
}

export class PerformanceMonitorService {
  private startedAt = Date.now();
  private active = false;
  private monitoringPaused = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private storageTimer: ReturnType<typeof setInterval> | null = null;
  private lagTimer: ReturnType<typeof setTimeout> | null = null;
  private longTaskObs: PerformanceObserver | null = null;
  private visibilityBound = false;

  readonly history = new PerfRingBuffer(1200);
  private diagnostics = new PerformanceDiagnostics();

  // Frame latency rolling windows (zero allocation on push)
  private frameTimes = new NumberRing(256);
  private decodeTimes = new NumberRing(128);
  private cpuSubmitTimes = new NumberRing(128);
  private gpuTimes = new NumberRing(128);
  private seekLatencies = new NumberRing(64);

  // Sliding 1-second timestamp counters (ring arrays of ms timestamps)
  private contentFrameTs: number[] = [];
  private decodeFrameTs: number[] = [];
  private uiTickTs: number[] = [];
  private longTaskTs: number[] = [];

  // Rendering state
  private status: PlaybackStatus = 'idle';
  private renderer: RenderingMetrics['renderer'] = 'None';
  private gpuAdapter: string | null = null;
  private sourceRes: string | null = null;
  private projectRes: string | null = null;
  private previewRes: string | null = null;
  private previewQuality = 'auto';
  private previewScalePct = 100;
  private autoQualityReduced = false;
  private sourceFps: number | null = null;
  private projectFps = 30;
  private displayRefreshRate: number | null = null;
  private lastUiRafTs = 0;
  private rafDeltaRing = new NumberRing(60);
  private gpuTimerSupported = false;
  private droppedFrames = 0;
  private totalPresentedFrames = 0;
  private repeatedFrames = 0;
  private skippedFrames = 0;
  private activeVideoTracks = 0;
  private activeEffects = 0;
  private renderPassCount = 0;
  private drawCalls = 0;
  private contextLostCount = 0;
  private lastContentFps = 0;
  private lastUiFps = 0;
  private lastDecodeFps = 0;

  // Resource lifecycle counters (always lightweight O(1) increments even if HUD closed, so leak tracking stays accurate)
  private resources: Record<ResourceKey, ResourceCounter> = {
    videoFrames: emptyCounter(),
    imageBitmaps: emptyCounter(),
    textures: emptyCounter(),
    framebuffers: emptyCounter(),
    canvases: emptyCounter(),
    decoders: emptyCounter(),
    objectUrls: emptyCounter(),
    tensors: emptyCounter(),
  };

  // Memory & cache byte gauges
  private estimatedGpuBytes = 0;
  private frameCacheBytes = 0;
  private thumbnailCacheBytes = 0;
  private audioCacheBytes = 0;
  private waveformCacheBytes = 0;
  private wasmMemoryBytes: number | null = null;
  private aiModelMemoryEstimateBytes = 0;
  private memoryBudgetBytes = 512 * 1024 * 1024; // 512 MiB default managed cache budget
  private cacheEvictionCount = 0;
  private pressureLevel: MemoryMetrics['pressureLevel'] = 'normal';

  // Workers & tasks
  private workerCounts: Record<WorkerKind, number> = { decoder: 0, ai: 0, export: 0, analysis: 0, other: 0 };
  private pendingDecodeRequests = 0;
  private decoderQueueSize = 0;
  private encoderQueueSize = 0;
  private pendingSeekRequests = 0;
  private cancelledRequests = 0;
  private totalLongTasks = 0;
  private longTaskBusyMsWindow = 0;
  private eventLoopLagMs = 0;
  private schedulerMode = 'idle';

  // AI metrics
  private ai: AiMetrics = {
    state: 'idle',
    whisperModel: 'Whisper small (FP16)',
    whisperBackend: 'WebGPU + WASM',
    whisperPrecision: 'FP16',
    whisperStatus: 'Idle',
    whisperLoadProgressPct: null,
    whisperLoadMs: null,
    whisperInferenceMs: null,
    whisperRealtimeFactor: null,
    audioProcessedSec: 0,
    small100Model: 'SMaLL-100 (INT8)',
    translationBackend: 'CPU / WASM',
    wasmSimd: true,
    wasmThreads: 1,
    translationSpeedMsPerCue: null,
    translationTokensPerSec: null,
    translationSentencesPerSec: null,
    translationCacheHits: 0,
    pendingTranslationTasks: 0,
    modelCacheStatus: 'unknown',
    gpuDeviceLost: false,
  };

  // Export metrics
  private exp: ExportMetrics = {
    active: false,
    encoderType: 'WebCodecs VideoEncoder',
    hardwareAcceleration: 'prefer-hardware',
    codec: '—',
    outputResolution: '—',
    outputFps: 30,
    encodeFps: 0,
    exportSpeedX: 0,
    encodeQueueSize: 0,
    framesProcessed: 0,
    framesRemaining: 0,
    framesTotal: 0,
    elapsedMs: 0,
    etaMs: null,
    bytesWritten: 0,
    outputFileSize: 0,
    exportMemoryEstimateBytes: 0,
  };

  // Storage metrics
  private storage: StorageMetrics = {
    indexedDbBytes: null,
    opfsBytes: null,
    cacheStorageBytes: null,
    originUsageBytes: null,
    storageQuotaBytes: null,
    modelCacheBytes: null,
    availableBytes: null,
    offlineAvailable: typeof navigator !== 'undefined' ? 'serviceWorker' in navigator : false,
  };

  // Leak detection trend tracker (sampled every ~5s while enabled)
  private leakLastValues: Record<string, number> = {};
  private leakStreaks: Record<string, number> = {};
  private leakTickCounter = 0;
  private baseline: BaselineCapture | null = null;
  private isUnifiedMemory = typeof navigator !== 'undefined' && /Mac|Apple/i.test(navigator.platform || navigator.userAgent);

  constructor() {
    this.syncFromSettings();
    perfStore.subscribeSettings(() => this.syncFromSettings());
  }

  get isActive(): boolean {
    return this.active;
  }

  private syncFromSettings(): void {
    const s = perfStore.getSettings();
    const shouldRun = s.enabled || s.visible;
    if (shouldRun && !this.active) {
      this.start(s.refreshMs);
    } else if (!shouldRun && this.active) {
      this.stop(!s.retainHistoryOnClose);
    } else if (shouldRun && this.active) {
      this.restartPublishTimer(s.refreshMs);
    }
  }

  private start(refreshMs: number): void {
    this.active = true;
    this.installLongTaskObserver();
    this.startLagSampler();
    this.bindVisibility();
    this.restartPublishTimer(refreshMs);
    void this.sampleStorage();
    this.storageTimer = setInterval(() => { void this.sampleStorage(); }, 15_000);
    // Publish initial snapshot immediately so the HUD populates without waiting 1 s.
    this.publish();
  }

  private stop(clearHistory: boolean): void {
    this.active = false;
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    if (this.storageTimer) { clearInterval(this.storageTimer); this.storageTimer = null; }
    if (this.lagTimer) { clearTimeout(this.lagTimer); this.lagTimer = null; }
    if (this.longTaskObs) { try { this.longTaskObs.disconnect(); } catch { /* ignore */ } this.longTaskObs = null; }
    if (clearHistory) this.history.clear();
  }

  private restartPublishTimer(refreshMs: number): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => this.publish(), refreshMs);
  }

  private installLongTaskObserver(): void {
    if (this.longTaskObs || typeof PerformanceObserver === 'undefined') return;
    try {
      const obs = new PerformanceObserver((list) => {
        if (!this.active || this.monitoringPaused) return;
        const now = performance.now();
        for (const entry of list.getEntries()) {
          this.totalLongTasks++;
          this.longTaskTs.push(now);
          this.longTaskBusyMsWindow += entry.duration;
        }
        // Keep bounded
        if (this.longTaskTs.length > 512) this.longTaskTs.splice(0, this.longTaskTs.length - 512);
      });
      obs.observe({ type: 'longtask', buffered: false });
      this.longTaskObs = obs;
    } catch {
      // Browser does not support longtask entryType
    }
  }

  private startLagSampler(): void {
    if (this.lagTimer) clearTimeout(this.lagTimer);
    const interval = 500;
    let expected = performance.now() + interval;
    const step = () => {
      if (!this.active) return;
      const now = performance.now();
      const lag = Math.max(0, now - expected);
      this.eventLoopLagMs = this.eventLoopLagMs * 0.6 + lag * 0.4;
      expected = now + interval;
      this.lagTimer = setTimeout(step, interval);
    };
    this.lagTimer = setTimeout(step, interval);
  }

  private bindVisibility(): void {
    if (this.visibilityBound || typeof document === 'undefined') return;
    this.visibilityBound = true;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.status === 'playing') {
        this.status = 'hidden';
      }
    });
  }

  // ------------------------------------------------------------------ Recording API (low-cost hot path)

  setPlaybackStatus(status: PlaybackStatus): void {
    const next: PlaybackStatus = typeof document !== 'undefined' && document.hidden && status === 'playing' ? 'hidden' : status;
    const changed = next !== this.status;
    this.status = next;
    if (next === 'idle' || next === 'paused') {
      this.contentFrameTs.length = 0;
      this.uiTickTs.length = 0;
      this.decodeFrameTs.length = 0;
      this.lastContentFps = 0;
    }
    if (changed && this.active && !this.monitoringPaused) {
      this.publish(true);
    }
  }

  setRendererInfo(info: {
    renderer?: RenderingMetrics['renderer'];
    gpuAdapter?: string | null;
    gpuTimerSupported?: boolean;
    sourceResolution?: string | null;
    projectResolution?: string | null;
    previewResolution?: string | null;
    previewQuality?: string;
    previewScalePct?: number;
    autoQualityReduced?: boolean;
    sourceFps?: number | null;
    projectFps?: number;
  }): void {
    if (info.renderer !== undefined) this.renderer = info.renderer;
    if (info.gpuAdapter !== undefined) this.gpuAdapter = info.gpuAdapter;
    if (info.gpuTimerSupported !== undefined) this.gpuTimerSupported = info.gpuTimerSupported;
    if (info.sourceResolution !== undefined) this.sourceRes = info.sourceResolution;
    if (info.projectResolution !== undefined) this.projectRes = info.projectResolution;
    if (info.previewResolution !== undefined) this.previewRes = info.previewResolution;
    if (info.previewQuality !== undefined) this.previewQuality = info.previewQuality;
    if (info.previewScalePct !== undefined) this.previewScalePct = info.previewScalePct;
    if (info.autoQualityReduced !== undefined) this.autoQualityReduced = info.autoQualityReduced;
    if (info.sourceFps !== undefined) this.sourceFps = info.sourceFps;
    if (info.projectFps !== undefined) this.projectFps = info.projectFps;
  }

  /** Record a RAF / UI tick (distinct from content frame presentation). */
  recordUiTick(now = performance.now()): void {
    if (!this.active || this.monitoringPaused) return;
    if (this.lastUiRafTs > 0) {
      const dt = now - this.lastUiRafTs;
      if (dt > 4 && dt < 200) {
        this.rafDeltaRing.push(dt);
        if (this.rafDeltaRing.length >= 15) {
          const avgDt = this.rafDeltaRing.mean();
          if (avgDt > 0) this.displayRefreshRate = Math.round(1000 / avgDt);
        }
      }
    }
    this.lastUiRafTs = now;
    this.uiTickTs.push(now);
    if (this.uiTickTs.length > 240) this.uiTickTs.splice(0, this.uiTickTs.length - 120);
  }

  /** Record an actual composited preview frame. */
  recordFrame(sample: {
    frameTimeMs: number;
    decodeTimeMs: number;
    cpuSubmitTimeMs: number;
    gpuCompositeTimeMs?: number | null;
    contentChanged: boolean;
    dropped?: number;
    skipped?: number;
    activeVideoTracks: number;
    activeEffects: number;
    renderPassCount: number;
    drawCalls: number;
  }): void {
    const now = performance.now();
    this.activeVideoTracks = sample.activeVideoTracks;
    this.activeEffects = sample.activeEffects;
    this.renderPassCount = sample.renderPassCount;
    this.drawCalls = sample.drawCalls;

    if (!this.active || this.monitoringPaused) return;
    this.frameTimes.push(sample.frameTimeMs);
    if (sample.decodeTimeMs > 0) {
      this.decodeTimes.push(sample.decodeTimeMs);
      this.decodeFrameTs.push(now);
      if (this.decodeFrameTs.length > 240) this.decodeFrameTs.splice(0, this.decodeFrameTs.length - 120);
    }
    this.cpuSubmitTimes.push(sample.cpuSubmitTimeMs);
    if (sample.gpuCompositeTimeMs !== undefined && sample.gpuCompositeTimeMs !== null && Number.isFinite(sample.gpuCompositeTimeMs)) {
      this.gpuTimes.push(sample.gpuCompositeTimeMs);
    }

    if (this.status === 'playing') {
      if (sample.contentChanged) {
        this.totalPresentedFrames++;
        this.contentFrameTs.push(now);
        if (this.contentFrameTs.length > 240) this.contentFrameTs.splice(0, this.contentFrameTs.length - 120);
      } else {
        this.repeatedFrames++;
      }
      if (sample.dropped && sample.dropped > 0) this.droppedFrames += sample.dropped;
      if (sample.skipped && sample.skipped > 0) this.skippedFrames += sample.skipped;
    }
  }

  recordGpuTime(ms: number): void {
    if (!this.active || this.monitoringPaused || !Number.isFinite(ms) || ms < 0) return;
    this.gpuTimes.push(ms);
  }

  recordContextLost(): void {
    this.contextLostCount++;
  }

  recordSeekLatency(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    this.seekLatencies.push(ms);
  }

  // Resource lifecycle counters (O(1))
  trackResource(kind: ResourceKey, delta: 1 | -1): void {
    const c = this.resources[kind];
    if (delta > 0) { c.created += delta; c.live += delta; }
    else { c.released += -delta; c.live = Math.max(0, c.live + delta); }
  }

  setResourceLive(kind: ResourceKey, live: number): void {
    const c = this.resources[kind];
    const diff = live - c.live;
    if (diff > 0) c.created += diff;
    else if (diff < 0) c.released += -diff;
    c.live = Math.max(0, live);
  }

  setMemoryGauges(patch: Partial<{
    estimatedGpuBytes: number;
    frameCacheBytes: number;
    thumbnailCacheBytes: number;
    audioCacheBytes: number;
    waveformCacheBytes: number;
    wasmMemoryBytes: number | null;
    aiModelMemoryEstimateBytes: number;
    memoryBudgetBytes: number;
    pressureLevel: MemoryMetrics['pressureLevel'];
  }>): void {
    if (patch.estimatedGpuBytes !== undefined) this.estimatedGpuBytes = Math.max(0, patch.estimatedGpuBytes);
    if (patch.frameCacheBytes !== undefined) this.frameCacheBytes = Math.max(0, patch.frameCacheBytes);
    if (patch.thumbnailCacheBytes !== undefined) this.thumbnailCacheBytes = Math.max(0, patch.thumbnailCacheBytes);
    if (patch.audioCacheBytes !== undefined) this.audioCacheBytes = Math.max(0, patch.audioCacheBytes);
    if (patch.waveformCacheBytes !== undefined) this.waveformCacheBytes = Math.max(0, patch.waveformCacheBytes);
    if (patch.wasmMemoryBytes !== undefined) this.wasmMemoryBytes = patch.wasmMemoryBytes;
    if (patch.aiModelMemoryEstimateBytes !== undefined) this.aiModelMemoryEstimateBytes = Math.max(0, patch.aiModelMemoryEstimateBytes);
    if (patch.memoryBudgetBytes !== undefined) this.memoryBudgetBytes = Math.max(1, patch.memoryBudgetBytes);
    if (patch.pressureLevel !== undefined) this.pressureLevel = patch.pressureLevel;
  }

  recordCacheEviction(count = 1): void {
    this.cacheEvictionCount += count;
  }

  trackWorker(kind: WorkerKind, delta: 1 | -1): void {
    this.workerCounts[kind] = Math.max(0, this.workerCounts[kind] + delta);
  }

  setTaskCounters(patch: Partial<{
    pendingDecodeRequests: number;
    decoderQueueSize: number;
    encoderQueueSize: number;
    pendingSeekRequests: number;
    schedulerMode: string;
  }>): void {
    if (patch.pendingDecodeRequests !== undefined) this.pendingDecodeRequests = Math.max(0, patch.pendingDecodeRequests);
    if (patch.decoderQueueSize !== undefined) this.decoderQueueSize = Math.max(0, patch.decoderQueueSize);
    if (patch.encoderQueueSize !== undefined) this.encoderQueueSize = Math.max(0, patch.encoderQueueSize);
    if (patch.pendingSeekRequests !== undefined) this.pendingSeekRequests = Math.max(0, patch.pendingSeekRequests);
    if (patch.schedulerMode !== undefined) this.schedulerMode = patch.schedulerMode;
  }

  recordCancelledRequest(count = 1): void {
    this.cancelledRequests += count;
  }

  updateAi(patch: Partial<AiMetrics>): void {
    Object.assign(this.ai, patch);
    if (this.active && !this.monitoringPaused) this.publish();
  }

  updateExport(patch: Partial<ExportMetrics>): void {
    Object.assign(this.exp, patch);
    if (this.active && !this.monitoringPaused) this.publish();
  }

  setStorageModelBytes(bytes: number): void {
    this.storage.modelCacheBytes = bytes;
  }

  // ------------------------------------------------------------------ Controls

  setPausedMonitoring(paused: boolean): void {
    this.monitoringPaused = paused;
    this.publish(true);
  }

  resetStats(): void {
    this.history.clear();
    this.frameTimes.clear();
    this.decodeTimes.clear();
    this.cpuSubmitTimes.clear();
    this.gpuTimes.clear();
    this.seekLatencies.clear();
    this.contentFrameTs.length = 0;
    this.decodeFrameTs.length = 0;
    this.uiTickTs.length = 0;
    this.longTaskTs.length = 0;
    this.droppedFrames = 0;
    this.totalPresentedFrames = 0;
    this.repeatedFrames = 0;
    this.skippedFrames = 0;
    this.cancelledRequests = 0;
    this.totalLongTasks = 0;
    this.longTaskBusyMsWindow = 0;
    this.cacheEvictionCount = 0;
    this.leakLastValues = {};
    this.leakStreaks = {};
    this.diagnostics.reset();
    this.startedAt = Date.now();
    this.publish(true);
  }

  captureBaseline(): void {
    const heap = readJsHeap();
    const activeWorkers = this.totalActiveWorkers();
    this.baseline = {
      ts: Date.now(),
      jsHeapBytes: heap.used,
      estimatedGpuBytes: this.estimatedGpuBytes,
      videoFrames: this.resources.videoFrames.live,
      textures: this.resources.textures.live,
      imageBitmaps: this.resources.imageBitmaps.live,
      workers: activeWorkers,
      decoders: this.resources.decoders.live,
    };
    this.publish(true);
  }

  clearBaseline(): void {
    this.baseline = null;
    this.publish(true);
  }

  // ------------------------------------------------------------------ Sampling & Snapshot Aggregation

  private totalActiveWorkers(): number {
    return this.workerCounts.decoder + this.workerCounts.ai + this.workerCounts.export + this.workerCounts.analysis + this.workerCounts.other;
  }

  private countRecent(arr: number[], now: number, windowMs: number): number {
    const cutoff = now - windowMs;
    let firstValid = 0;
    while (firstValid < arr.length && arr[firstValid] < cutoff) firstValid++;
    if (firstValid > 0) arr.splice(0, firstValid);
    return arr.length;
  }

  private async sampleStorage(): Promise<void> {
    if (typeof navigator === 'undefined') return;
    try {
      const est = await navigator.storage?.estimate?.() as (StorageEstimate & { usageDetails?: Record<string, number> }) | undefined;
      if (est) {
        const usage = est.usage ?? null;
        const quota = est.quota ?? null;
        this.storage.originUsageBytes = usage;
        this.storage.storageQuotaBytes = quota;
        this.storage.availableBytes = usage !== null && quota !== null ? Math.max(0, quota - usage) : null;
        const d = est.usageDetails;
        if (d) {
          this.storage.indexedDbBytes = d.indexedDB ?? null;
          this.storage.cacheStorageBytes = d.caches ?? null;
          this.storage.opfsBytes = d.fileSystem ?? null;
        }
      }
      this.storage.offlineAvailable = 'serviceWorker' in navigator && !!(await navigator.serviceWorker.getRegistration?.().catch(() => null));
    } catch {
      // Storage API unavailable
    }
  }

  private evaluateLeaks(heapBytes: number | null): LeakDetectionState {
    // Check trend roughly every 5 publish ticks (~5 s at default 1000 ms refresh)
    this.leakTickCounter++;
    const shouldCheck = this.leakTickCounter % 5 === 0 && this.ai.state !== 'loading';
    if (shouldCheck) {
      const watched: [string, number][] = [
        ['VideoFrames', this.resources.videoFrames.live],
        ['Textures', this.resources.textures.live],
        ['ImageBitmaps', this.resources.imageBitmaps.live],
        ['Decoders', this.resources.decoders.live],
        ['Workers', this.totalActiveWorkers()],
      ];
      for (const [name, val] of watched) {
        const prev = this.leakLastValues[name];
        if (prev !== undefined && val > prev) this.leakStreaks[name] = (this.leakStreaks[name] ?? 0) + 1;
        else if (prev !== undefined && val <= prev) this.leakStreaks[name] = 0;
        this.leakLastValues[name] = val;
      }
      if (heapBytes !== null) {
        const mb = heapBytes / 1048576;
        const prev = this.leakLastValues.JSHeapMB;
        if (prev !== undefined && mb > prev + 4) this.leakStreaks.JSHeapMB = (this.leakStreaks.JSHeapMB ?? 0) + 1;
        else if (prev !== undefined && mb <= prev) this.leakStreaks.JSHeapMB = 0;
        this.leakLastValues.JSHeapMB = mb;
      }
    }

    const suspects: LeakSuspect[] = [];
    const checkSuspect = (resource: string, live: number, baseVal: number, minGrowth: number) => {
      const streak = this.leakStreaks[resource] ?? 0;
      const delta = live - baseVal;
      if (streak >= PERF_THRESHOLDS.leakConsecutiveWindows && live >= minGrowth) {
        suspects.push({ resource, live, deltaFromBaseline: delta, consecutiveGrowth: streak });
      }
    };
    checkSuspect('VideoFrames', this.resources.videoFrames.live, this.baseline?.videoFrames ?? 0, PERF_THRESHOLDS.leakMinGrowthItems);
    checkSuspect('Textures', this.resources.textures.live, this.baseline?.textures ?? 0, PERF_THRESHOLDS.leakMinGrowthItems);
    checkSuspect('ImageBitmaps', this.resources.imageBitmaps.live, this.baseline?.imageBitmaps ?? 0, 260);
    checkSuspect('Decoders', this.resources.decoders.live, this.baseline?.decoders ?? 0, 12);
    checkSuspect('Workers', this.totalActiveWorkers(), this.baseline?.workers ?? 0, 8);

    const status: LeakDetectionState['status'] = suspects.length > 0
      ? 'suspected'
      : Object.values(this.leakStreaks).some((n) => n >= 3) ? 'watching' : 'clean';

    const baselineDelta = this.baseline ? {
      jsHeapBytes: heapBytes !== null && this.baseline.jsHeapBytes !== null ? heapBytes - this.baseline.jsHeapBytes : null,
      estimatedGpuBytes: this.estimatedGpuBytes - this.baseline.estimatedGpuBytes,
      videoFrames: this.resources.videoFrames.live - this.baseline.videoFrames,
      textures: this.resources.textures.live - this.baseline.textures,
      imageBitmaps: this.resources.imageBitmaps.live - this.baseline.imageBitmaps,
      workers: this.totalActiveWorkers() - this.baseline.workers,
      decoders: this.resources.decoders.live - this.baseline.decoders,
    } : null;

    return { status, suspects, baselineCapturedAt: this.baseline?.ts ?? null, baselineDelta };
  }

  /** Builds a fresh snapshot on demand (used by publish and report exporter). */
  buildSnapshot(): PerfSnapshot {
    const nowPerf = performance.now();
    const nowWall = Date.now();
    const refreshMs = perfStore.getSettings().refreshMs;

    // 1-second sliding FPS counts
    const rawContentFps = this.status === 'playing' ? this.countRecent(this.contentFrameTs, nowPerf, 1000) : 0;
    const rawUiFps = this.status === 'playing' || this.status === 'scrubbing' ? this.countRecent(this.uiTickTs, nowPerf, 1000) : 0;
    const rawDecodeFps = this.countRecent(this.decodeFrameTs, nowPerf, 1000);
    // Light smoothing only while playing
    this.lastContentFps = this.status === 'playing' ? (this.lastContentFps > 0 ? this.lastContentFps * 0.35 + rawContentFps * 0.65 : rawContentFps) : 0;
    this.lastUiFps = rawUiFps > 0 ? (this.lastUiFps > 0 ? this.lastUiFps * 0.35 + rawUiFps * 0.65 : rawUiFps) : 0;
    this.lastDecodeFps = rawDecodeFps;

    const targetFps = this.sourceFps && this.sourceFps > 1 ? Math.min(this.sourceFps, this.projectFps) : this.projectFps;
    const frameBudgetMs = 1000 / Math.max(1, targetFps);
    const ft = this.frameTimes.percentiles();
    const sk = this.seekLatencies.percentiles();
    const totalAttempts = this.totalPresentedFrames + this.droppedFrames;
    const droppedPct = totalAttempts > 0 ? (this.droppedFrames / totalAttempts) * 100 : 0;

    const rendering: RenderingMetrics = {
      status: this.status,
      renderer: this.renderer,
      gpuAdapter: this.gpuAdapter,
      sourceResolution: this.sourceRes,
      projectResolution: this.projectRes,
      previewResolution: this.previewRes,
      dpr: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
      previewQuality: this.previewQuality,
      previewScalePct: this.previewScalePct,
      autoQualityReduced: this.autoQualityReduced,
      targetFps: Number(targetFps.toFixed(2)),
      sourceFps: this.sourceFps ? Number(this.sourceFps.toFixed(2)) : null,
      projectFps: Number(this.projectFps.toFixed(2)),
      contentFps: Number(this.lastContentFps.toFixed(2)),
      decodeFps: Number(this.lastDecodeFps.toFixed(1)),
      uiFps: Number(this.lastUiFps.toFixed(1)),
      displayRefreshRate: this.displayRefreshRate,
      frameBudgetMs: Number(frameBudgetMs.toFixed(2)),
      frameTimeMs: Number(this.frameTimes.last().toFixed(2)),
      frameTimeP50: Number(ft.p50.toFixed(2)),
      frameTimeP95: Number(ft.p95.toFixed(2)),
      frameTimeP99: Number(ft.p99.toFixed(2)),
      decodeTimeMs: Number(this.decodeTimes.mean().toFixed(2)),
      cpuSubmitTimeMs: Number(this.cpuSubmitTimes.mean().toFixed(2)),
      gpuCompositeTimeMs: this.gpuTimerSupported && this.gpuTimes.length > 0 ? Number(this.gpuTimes.mean().toFixed(2)) : null,
      gpuTimerSupported: this.gpuTimerSupported,
      droppedFrames: this.droppedFrames,
      totalPresentedFrames: this.totalPresentedFrames,
      droppedPct: Number(droppedPct.toFixed(2)),
      repeatedFrames: this.repeatedFrames,
      skippedFrames: this.skippedFrames,
      seekLatencyMs: this.seekLatencies.length > 0 ? Number(this.seekLatencies.last().toFixed(1)) : null,
      seekLatencyP50: this.seekLatencies.length > 0 ? Number(sk.p50.toFixed(1)) : null,
      seekLatencyP95: this.seekLatencies.length > 0 ? Number(sk.p95.toFixed(1)) : null,
      activeVideoTracks: this.activeVideoTracks,
      activeEffects: this.activeEffects,
      renderPassCount: this.renderPassCount,
      drawCalls: this.drawCalls,
      contextLostCount: this.contextLostCount,
    };

    const heap = readJsHeap();
    const trackedTotalBytes = this.frameCacheBytes + this.thumbnailCacheBytes + this.audioCacheBytes + this.waveformCacheBytes + this.estimatedGpuBytes;
    const budgetUtilizationPct = this.memoryBudgetBytes > 0 ? (trackedTotalBytes / this.memoryBudgetBytes) * 100 : 0;

    const memory: MemoryMetrics = {
      jsHeapUsedBytes: heap.used,
      jsHeapLimitBytes: heap.limit,
      jsHeapAccuracy: heap.used !== null ? 'measured' : 'unavailable',
      estimatedGpuBytes: this.estimatedGpuBytes,
      videoFrames: cloneCounter(this.resources.videoFrames),
      imageBitmaps: cloneCounter(this.resources.imageBitmaps),
      textures: cloneCounter(this.resources.textures),
      framebuffers: cloneCounter(this.resources.framebuffers),
      canvases: cloneCounter(this.resources.canvases),
      decoders: cloneCounter(this.resources.decoders),
      objectUrls: cloneCounter(this.resources.objectUrls),
      tensors: cloneCounter(this.resources.tensors),
      frameCacheBytes: this.frameCacheBytes,
      thumbnailCacheBytes: this.thumbnailCacheBytes,
      audioCacheBytes: this.audioCacheBytes,
      waveformCacheBytes: this.waveformCacheBytes,
      wasmMemoryBytes: this.wasmMemoryBytes,
      aiModelMemoryEstimateBytes: this.aiModelMemoryEstimateBytes,
      memoryBudgetBytes: this.memoryBudgetBytes,
      trackedTotalBytes,
      budgetUtilizationPct: Number(budgetUtilizationPct.toFixed(1)),
      cacheEvictionCount: this.cacheEvictionCount,
      pressureLevel: this.pressureLevel,
      unifiedMemoryNote: this.isUnifiedMemory,
    };

    const longTasksLastMin = this.countRecent(this.longTaskTs, nowPerf, 60_000);
    const busyPct = Math.min(100, (this.longTaskBusyMsWindow / Math.max(1, refreshMs)) * 100);
    this.longTaskBusyMsWindow = 0;

    const workers: WorkersTasksMetrics = {
      activeWorkers: this.totalActiveWorkers(),
      decoderWorkers: this.workerCounts.decoder,
      aiWorkers: this.workerCounts.ai,
      exportWorkers: this.workerCounts.export,
      analysisWorkers: this.workerCounts.analysis,
      pendingDecodeRequests: this.pendingDecodeRequests,
      decoderQueueSize: this.decoderQueueSize,
      encoderQueueSize: this.exp.active ? this.exp.encodeQueueSize : this.encoderQueueSize,
      pendingSeekRequests: this.pendingSeekRequests,
      cancelledRequests: this.cancelledRequests,
      mainThreadLongTasks: this.totalLongTasks,
      mainThreadLongTasksLastMin: longTasksLastMin,
      mainThreadBusyPctEstimate: Number(busyPct.toFixed(1)),
      eventLoopLagMs: Number(this.eventLoopLagMs.toFixed(1)),
      schedulerMode: this.schedulerMode,
    };

    const leaks = this.evaluateLeaks(heap.used);
    const health = this.diagnostics.evaluateHealth(rendering, memory);
    const insights = this.diagnostics.generateInsights(nowWall, rendering, memory, workers, this.ai, leaks);

    return {
      timestamp: nowWall,
      uptimeSec: Math.max(0, Math.round((nowWall - this.startedAt) / 1000)),
      pausedMonitoring: this.monitoringPaused,
      health,
      rendering,
      memory,
      workers,
      ai: { ...this.ai },
      export: { ...this.exp },
      storage: { ...this.storage },
      insights,
      leaks,
    };
  }

  private publish(force = false): void {
    if (this.monitoringPaused && !force) return;
    const snap = this.buildSnapshot();
    if (!this.monitoringPaused) {
      const sample: HistorySample = {
        ts: snap.timestamp,
        contentFps: snap.rendering.contentFps,
        uiFps: snap.rendering.uiFps,
        targetFps: snap.rendering.targetFps,
        frameTimeMs: snap.rendering.frameTimeMs,
        decodeTimeMs: snap.rendering.decodeTimeMs,
        gpuTimeMs: snap.rendering.gpuCompositeTimeMs ?? NaN,
        jsHeapMB: snap.memory.jsHeapUsedBytes !== null ? snap.memory.jsHeapUsedBytes / 1048576 : NaN,
        gpuEstMB: snap.memory.estimatedGpuBytes / 1048576,
        droppedPct: snap.rendering.droppedPct,
        aiMs: snap.ai.whisperInferenceMs ?? snap.ai.translationSpeedMsPerCue ?? 0,
        encodeFps: snap.export.active ? snap.export.encodeFps : 0,
        longTasks: snap.workers.mainThreadLongTasksLastMin,
      };
      this.history.push(sample);
    }
    perfStore.publishSnapshot(snap);
  }
}

export const perfMonitor = new PerformanceMonitorService();

// Expose read-only test handle when test mode is active (for E2E/benchmark verification).
try {
  if (typeof localStorage !== 'undefined' && localStorage.getItem('vew.test') === '1') {
    (globalThis as unknown as { __vewPerf?: unknown }).__vewPerf = {
      monitor: perfMonitor,
      store: perfStore,
    };
  }
} catch { /* ignore */ }

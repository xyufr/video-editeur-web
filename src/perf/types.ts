// Core types and centralized threshold configuration for the Real-Time Performance Monitor V2.
// Every metric is explicitly tagged as 'measured', 'estimated', or 'unavailable' — nothing is fabricated.

export type MetricAccuracy = 'measured' | 'estimated' | 'unavailable';
export type HealthLevel = 'good' | 'warn' | 'critical' | 'idle' | 'paused';
export type PlaybackStatus = 'idle' | 'paused' | 'playing' | 'scrubbing' | 'hidden';
export type OverlayMode = 'micro' | 'compact' | 'detailed' | 'graph';
export type RefreshIntervalMs = 250 | 500 | 1000 | 2000;
export type TimeWindowSec = 30 | 60 | 120 | 300;
export type ShortcutPreset = 'Mod+Shift+P' | 'Alt+Shift+P';

export interface PerfSettings {
  enabled: boolean;
  visible: boolean;
  mode: OverlayMode;
  refreshMs: RefreshIntervalMs;
  opacity: number;
  clickThrough: boolean;
  pinned: boolean;
  collapsed: boolean;
  minimized: boolean;
  timeWindowSec: TimeWindowSec;
  position: { x: number; y: number } | null;
  size: { w: number; h: number } | null;
  shortcut: ShortcutPreset;
  // Section & display toggles (accessible from Settings → Diagnostics)
  showFps: boolean;
  showMemory: boolean;
  showGpu: boolean;
  showAi: boolean;
  showExport: boolean;
  showGraphs: boolean;
  showWarnings: boolean;
  retainHistoryOnClose: boolean;
}

export const DEFAULT_PERF_SETTINGS: PerfSettings = {
  enabled: false,
  visible: false,
  mode: 'compact',
  refreshMs: 1000,
  opacity: 0.9,
  clickThrough: false,
  pinned: false,
  collapsed: false,
  minimized: false,
  timeWindowSec: 60,
  position: null,
  size: null,
  shortcut: 'Mod+Shift+P',
  showFps: true,
  showMemory: true,
  showGpu: true,
  showAi: true,
  showExport: true,
  showGraphs: true,
  showWarnings: true,
  retainHistoryOnClose: false,
};

/** Centralized health thresholds with hysteresis margins so status badges never flicker. */
export const PERF_THRESHOLDS = {
  fps: {
    goodRatio: 0.95,
    warnRatio: 0.80,
    hysteresisRatio: 0.03,
  },
  droppedPct: {
    goodMax: 1.0,
    warnMax: 5.0,
    hysteresisPct: 0.3,
  },
  frameTime: {
    goodBudgetRatio: 0.80,
    warnBudgetRatio: 1.00,
    hysteresisRatio: 0.05,
  },
  memory: {
    goodRatio: 0.70,
    warnRatio: 0.90,
    hysteresisRatio: 0.03,
  },
  seekP95WarnMs: 150,
  seekP95CritMs: 350,
  longTaskWarnPerMin: 5,
  pendingDecodeWarn: 8,
  insightCooldownMs: 15_000,
  leakConsecutiveWindows: 6,
  leakMinGrowthItems: 12,
  leakMinHeapGrowthMB: 32,
} as const;

export interface ResourceCounter {
  created: number;
  released: number;
  live: number;
}

export interface RenderingMetrics {
  status: PlaybackStatus;
  renderer: 'WebGL 2' | 'Canvas 2D' | 'None';
  gpuAdapter: string | null;
  sourceResolution: string | null;
  projectResolution: string | null;
  previewResolution: string | null;
  dpr: number;
  previewQuality: string;
  previewScalePct: number;
  autoQualityReduced: boolean;
  targetFps: number;
  sourceFps: number | null;
  projectFps: number;
  contentFps: number;
  decodeFps: number;
  uiFps: number;
  displayRefreshRate: number | null;
  frameBudgetMs: number;
  frameTimeMs: number;
  frameTimeP50: number;
  frameTimeP95: number;
  frameTimeP99: number;
  decodeTimeMs: number;
  cpuSubmitTimeMs: number;
  gpuCompositeTimeMs: number | null;
  gpuTimerSupported: boolean;
  droppedFrames: number;
  totalPresentedFrames: number;
  droppedPct: number;
  repeatedFrames: number;
  skippedFrames: number;
  seekLatencyMs: number | null;
  seekLatencyP50: number | null;
  seekLatencyP95: number | null;
  activeVideoTracks: number;
  activeEffects: number;
  renderPassCount: number;
  drawCalls: number;
  contextLostCount: number;
}

export interface MemoryMetrics {
  jsHeapUsedBytes: number | null;
  jsHeapLimitBytes: number | null;
  jsHeapAccuracy: MetricAccuracy;
  estimatedGpuBytes: number;
  videoFrames: ResourceCounter;
  imageBitmaps: ResourceCounter;
  textures: ResourceCounter;
  framebuffers: ResourceCounter;
  canvases: ResourceCounter;
  decoders: ResourceCounter;
  objectUrls: ResourceCounter;
  tensors: ResourceCounter;
  frameCacheBytes: number;
  thumbnailCacheBytes: number;
  audioCacheBytes: number;
  waveformCacheBytes: number;
  wasmMemoryBytes: number | null;
  aiModelMemoryEstimateBytes: number;
  memoryBudgetBytes: number;
  trackedTotalBytes: number;
  budgetUtilizationPct: number;
  cacheEvictionCount: number;
  pressureLevel: 'normal' | 'elevated' | 'critical';
  unifiedMemoryNote: boolean;
}

export interface WorkersTasksMetrics {
  activeWorkers: number;
  decoderWorkers: number;
  aiWorkers: number;
  exportWorkers: number;
  analysisWorkers: number;
  pendingDecodeRequests: number;
  decoderQueueSize: number;
  encoderQueueSize: number;
  pendingSeekRequests: number;
  cancelledRequests: number;
  mainThreadLongTasks: number;
  mainThreadLongTasksLastMin: number;
  mainThreadBusyPctEstimate: number;
  eventLoopLagMs: number;
  schedulerMode: string;
}

export interface AiMetrics {
  state: 'idle' | 'loading' | 'transcribing' | 'translating' | 'error';
  whisperModel: string;
  whisperBackend: string;
  whisperPrecision: string;
  whisperStatus: string;
  whisperLoadProgressPct: number | null;
  whisperLoadMs: number | null;
  whisperInferenceMs: number | null;
  whisperRealtimeFactor: number | null;
  audioProcessedSec: number;
  small100Model: string;
  translationBackend: string;
  wasmSimd: boolean;
  wasmThreads: number;
  translationSpeedMsPerCue: number | null;
  translationTokensPerSec: number | null;
  translationSentencesPerSec: number | null;
  translationCacheHits: number;
  pendingTranslationTasks: number;
  modelCacheStatus: string;
  gpuDeviceLost: boolean;
}

export interface ExportMetrics {
  active: boolean;
  encoderType: string;
  hardwareAcceleration: string;
  codec: string;
  outputResolution: string;
  outputFps: number;
  encodeFps: number;
  exportSpeedX: number;
  encodeQueueSize: number;
  framesProcessed: number;
  framesRemaining: number;
  framesTotal: number;
  elapsedMs: number;
  etaMs: number | null;
  bytesWritten: number;
  outputFileSize: number;
  exportMemoryEstimateBytes: number;
}

export interface StorageMetrics {
  indexedDbBytes: number | null;
  opfsBytes: number | null;
  cacheStorageBytes: number | null;
  originUsageBytes: number | null;
  storageQuotaBytes: number | null;
  modelCacheBytes: number | null;
  availableBytes: number | null;
  offlineAvailable: boolean;
}

export type InsightSeverity = 'confirmed' | 'potential' | 'ok';

export interface PerformanceInsight {
  id: string;
  severity: InsightSeverity;
  messageKey: string;
  args?: (string | number)[];
  metricValue?: string;
  timestamp: number;
}

export interface LeakSuspect {
  resource: string;
  live: number;
  deltaFromBaseline: number;
  consecutiveGrowth: number;
}

export interface LeakDetectionState {
  status: 'clean' | 'watching' | 'suspected';
  suspects: LeakSuspect[];
  baselineCapturedAt: number | null;
  baselineDelta: {
    jsHeapBytes: number | null;
    estimatedGpuBytes: number;
    videoFrames: number;
    textures: number;
    imageBitmaps: number;
    workers: number;
    decoders: number;
  } | null;
}

export interface HealthSummary {
  overall: HealthLevel;
  fps: HealthLevel;
  frameTime: HealthLevel;
  dropped: HealthLevel;
  memory: HealthLevel;
}

export interface PerfSnapshot {
  timestamp: number;
  uptimeSec: number;
  pausedMonitoring: boolean;
  health: HealthSummary;
  rendering: RenderingMetrics;
  memory: MemoryMetrics;
  workers: WorkersTasksMetrics;
  ai: AiMetrics;
  export: ExportMetrics;
  storage: StorageMetrics;
  insights: PerformanceInsight[];
  leaks: LeakDetectionState;
}

export interface HistorySample {
  ts: number;
  contentFps: number;
  uiFps: number;
  targetFps: number;
  frameTimeMs: number;
  decodeTimeMs: number;
  gpuTimeMs: number; // NaN when unavailable
  jsHeapMB: number;  // NaN when unavailable
  gpuEstMB: number;
  droppedPct: number;
  aiMs: number;
  encodeFps: number;
  longTasks: number;
}

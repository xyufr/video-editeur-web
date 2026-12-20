// Local-only, privacy-safe performance report exporter (JSON, CSV, Clipboard Summary).
// Strictly excludes user media filenames, file paths, video/audio/subtitle contents, tokens, or PII.
import type { Capabilities } from '../engine/capabilities';
import { perfMonitor } from './monitor';
import { perfStore } from './store';
import type { PerfSnapshot } from './types';

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

export function reportFilename(ext: 'json' | 'csv', now = new Date()): string {
  const y = now.getFullYear();
  const m = pad(now.getMonth() + 1);
  const d = pad(now.getDate());
  const hh = pad(now.getHours());
  const mm = pad(now.getMinutes());
  const ss = pad(now.getSeconds());
  return `video-editor-performance-${y}${m}${d}-${hh}${mm}${ss}.${ext}`;
}

export interface SanitizedPerformanceReport {
  schemaVersion: 2;
  generatedAt: string;
  privacyNotice: string;
  windowSeconds: number;
  browser: {
    platform: string;
    hardwareConcurrency: number;
    deviceMemoryGB: number | null;
    crossOriginIsolated: boolean;
    dpr: number;
  };
  capabilities: Partial<Capabilities> | null;
  snapshot: PerfSnapshot;
  history: ReturnType<typeof perfMonitor.history.toArray>;
}

export function buildJsonReport(caps?: Capabilities | null): SanitizedPerformanceReport {
  const snap = perfStore.getSnapshot() ?? perfMonitor.buildSnapshot();
  const windowSeconds = perfStore.getSettings().timeWindowSec;
  const g = globalThis as typeof globalThis & { navigator?: Navigator & { deviceMemory?: number } };
  return {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    privacyNotice: 'Generated locally in browser. Contains performance metrics only; excludes filenames, paths, media content, subtitles, and user identifiers.',
    windowSeconds,
    browser: {
      platform: g.navigator?.platform ?? 'unknown',
      hardwareConcurrency: g.navigator?.hardwareConcurrency ?? 0,
      deviceMemoryGB: g.navigator?.deviceMemory ?? null,
      crossOriginIsolated: globalThis.crossOriginIsolated === true,
      dpr: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
    },
    capabilities: caps ? {
      webCodecs: caps.webCodecs,
      webgl2: caps.webgl2,
      webgpu: caps.webgpu,
      webgpuAdapter: caps.webgpuAdapter,
      offscreenCanvas: caps.offscreenCanvas,
      fileSystemAccess: caps.fileSystemAccess,
      opfs: caps.opfs,
      wasmSimd: caps.wasmSimd,
      crossOriginIsolated: caps.crossOriginIsolated,
      hardwareConcurrency: caps.hardwareConcurrency,
    } : null,
    snapshot: snap,
    history: perfMonitor.history.toArray(windowSeconds),
  };
}

export function buildCsvReport(): string {
  const windowSeconds = perfStore.getSettings().timeWindowSec;
  const rows = perfMonitor.history.toArray(windowSeconds);
  const header = [
    'timestamp_iso', 'content_fps', 'ui_fps', 'target_fps', 'frame_time_ms',
    'decode_time_ms', 'gpu_time_ms', 'js_heap_mb', 'gpu_est_mb',
    'dropped_pct', 'ai_ms', 'encode_fps', 'long_tasks_1m',
  ].join(',');
  const fmt = (v: number) => (Number.isFinite(v) ? v.toFixed(2) : '');
  const lines = rows.map((r) => [
    new Date(r.ts).toISOString(),
    fmt(r.contentFps),
    fmt(r.uiFps),
    fmt(r.targetFps),
    fmt(r.frameTimeMs),
    fmt(r.decodeTimeMs),
    fmt(r.gpuTimeMs),
    fmt(r.jsHeapMB),
    fmt(r.gpuEstMB),
    fmt(r.droppedPct),
    fmt(r.aiMs),
    fmt(r.encodeFps),
    String(Math.round(r.longTasks)),
  ].join(','));
  return [header, ...lines].join('\n');
}

export function buildSummaryText(): string {
  const snap = perfStore.getSnapshot() ?? perfMonitor.buildSnapshot();
  const r = snap.rendering;
  const m = snap.memory;
  const w = snap.workers;
  const heapMb = m.jsHeapUsedBytes !== null ? `${(m.jsHeapUsedBytes / 1048576).toFixed(1)} MB (Measured)` : 'N/A (Unavailable)';
  const gpuMb = `${(m.estimatedGpuBytes / 1048576).toFixed(1)} MB (Estimated)`;
  const gpuTime = r.gpuCompositeTimeMs !== null ? `${r.gpuCompositeTimeMs.toFixed(2)} ms (Measured)` : `N/A (CPU Submit: ${r.cpuSubmitTimeMs.toFixed(2)} ms)`;
  return [
    `Video Éditeur Performance Summary (${new Date(snap.timestamp).toISOString()})`,
    `Status: ${r.status.toUpperCase()} | Health: ${snap.health.overall.toUpperCase()} | Renderer: ${r.renderer}${r.gpuAdapter ? ` (${r.gpuAdapter})` : ''}`,
    `FPS: Content ${r.contentFps.toFixed(2)} / ${r.targetFps} | UI ${r.uiFps.toFixed(1)} | Dropped: ${r.droppedPct.toFixed(2)}% (${r.droppedFrames})`,
    `Frame Time: ${r.frameTimeMs.toFixed(2)} ms (P50 ${r.frameTimeP50.toFixed(2)} / P95 ${r.frameTimeP95.toFixed(2)} / P99 ${r.frameTimeP99.toFixed(2)} ms; Budget ${r.frameBudgetMs.toFixed(2)} ms)`,
    `Decode: ${r.decodeTimeMs.toFixed(2)} ms | GPU Composite: ${gpuTime}`,
    `Preview: ${r.previewResolution ?? 'N/A'} (Quality: ${r.previewQuality} ${r.previewScalePct}%) | Seek P95: ${r.seekLatencyP95 !== null ? `${r.seekLatencyP95} ms` : 'N/A'}`,
    `Memory: JS Heap ${heapMb} | Est. GPU ${gpuMb} | VideoFrames ${m.videoFrames.live} | Textures ${m.textures.live} | Bitmaps ${m.imageBitmaps.live}`,
    `Workers: ${w.activeWorkers} active | Long Tasks (1m): ${w.mainThreadLongTasksLastMin} | Event Loop Lag: ${w.eventLoopLagMs} ms`,
    `AI: ${snap.ai.state} | Whisper: ${snap.ai.whisperStatus} | SMaLL-100: ${snap.ai.translationSpeedMsPerCue !== null ? `${snap.ai.translationSpeedMsPerCue.toFixed(0)} ms/cue` : 'Idle'}`,
    snap.export.active ? `Export: ${snap.export.codec} ${snap.export.outputResolution} @ ${snap.export.encodeFps.toFixed(1)} fps (${snap.export.exportSpeedX.toFixed(2)}x)` : 'Export: Idle',
  ].join('\n');
}

function triggerLocalDownload(content: string, filename: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportPerformanceJson(caps?: Capabilities | null): void {
  const report = buildJsonReport(caps);
  triggerLocalDownload(JSON.stringify(report, null, 2), reportFilename('json'), 'application/json');
}

export function exportPerformanceCsv(): void {
  const csv = buildCsvReport();
  triggerLocalDownload(csv, reportFilename('csv'), 'text/csv;charset=utf-8');
}

import { describe, expect, it, beforeEach } from 'vitest';
import { PerfRingBuffer, NumberRing } from '../../src/perf/ringBuffer';
import { PerformanceDiagnostics } from '../../src/perf/diagnostics';
import { buildCsvReport, buildJsonReport, buildSummaryText, reportFilename } from '../../src/perf/exporter';
import { perfMonitor } from '../../src/perf/monitor';
import { perfStore } from '../../src/perf/store';
import { MemoryBudgetManager } from '../../src/engine/memoryBudget';
import { taskScheduler } from '../../src/engine/scheduler';

describe('PerfRingBuffer & NumberRing', () => {
  it('bounds capacity and computes accurate window stats', () => {
    const rb = new PerfRingBuffer(5);
    const base = Date.now();
    for (let i = 0; i < 8; i++) {
      rb.push({
        ts: base + i * 1000,
        contentFps: 20 + i,
        uiFps: 60,
        targetFps: 30,
        frameTimeMs: 10 + i,
        decodeTimeMs: 3,
        gpuTimeMs: NaN,
        jsHeapMB: 100 + i,
        gpuEstMB: 20,
        droppedPct: 0,
        aiMs: 0,
        encodeFps: 0,
        longTasks: 0,
      });
    }
    expect(rb.length).toBe(5);
    const st = rb.stats('contentFps', 60, base + 8000);
    expect(st.count).toBe(5);
    expect(st.min).toBe(23);
    expect(st.max).toBe(27);
    expect(st.current).toBe(27);
    expect(rb.stats('gpuTimeMs', 60, base + 8000).current).toBeNull();
  });

  it('computes P50/P95/P99 latency percentiles accurately', () => {
    const nr = new NumberRing(100);
    for (let i = 1; i <= 100; i++) nr.push(i);
    const p = nr.percentiles();
    expect(p.p50).toBe(51);
    expect(p.p95).toBe(96);
    expect(p.p99).toBe(100);
    expect(p.mean).toBeCloseTo(50.5, 1);
  });
});

describe('PerformanceDiagnostics & FPS budget rules', () => {
  it('treats 25fps video playing at 25fps on 60Hz display as good (not degraded)', () => {
    const diag = new PerformanceDiagnostics();
    const snap = perfMonitor.buildSnapshot();
    const rendering = {
      ...snap.rendering,
      status: 'playing' as const,
      targetFps: 25,
      sourceFps: 25,
      projectFps: 30,
      contentFps: 24.9,
      uiFps: 60,
      frameBudgetMs: 40,
      frameTimeP95: 14,
      droppedPct: 0,
      totalPresentedFrames: 50,
    };
    const health = diag.evaluateHealth(rendering, snap.memory);
    expect(health.fps).toBe('good');
    expect(health.overall).toBe('good');
  });

  it('reports paused and idle states without false drop alarms', () => {
    const diag = new PerformanceDiagnostics();
    const snap = perfMonitor.buildSnapshot();
    expect(diag.evaluateHealth({ ...snap.rendering, status: 'idle' }, snap.memory).overall).toBe('idle');
    expect(diag.evaluateHealth({ ...snap.rendering, status: 'paused' }, snap.memory).overall).toBe('paused');
  });
});

describe('PerformanceReportExporter privacy & format', () => {
  beforeEach(() => {
    perfMonitor.resetStats();
  });

  it('generates formatted filenames and sanitized JSON/CSV/summary without PII', () => {
    const name = reportFilename('json', new Date(2026, 11, 20, 9, 5, 3));
    expect(name).toBe('video-editor-performance-20261220-090503.json');

    const json = buildJsonReport(null);
    expect(json.schemaVersion).toBe(2);
    expect(json.privacyNotice).toContain('excludes filenames');
    expect(JSON.stringify(json)).not.toContain('local:');

    const csv = buildCsvReport();
    expect(csv.split('\n')[0]).toContain('content_fps,ui_fps,target_fps');

    const summary = buildSummaryText();
    expect(summary).toContain('Video Éditeur Performance Summary');
  });

  it('tracks resource lifecycle and baseline deltas cleanly', () => {
    perfStore.updateSettings({ enabled: true });
    perfMonitor.captureBaseline();
    perfMonitor.trackResource('videoFrames', 1);
    perfMonitor.trackResource('videoFrames', 1);
    let snap = perfMonitor.buildSnapshot();
    expect(snap.leaks.baselineDelta?.videoFrames).toBe(2);
    perfMonitor.trackResource('videoFrames', -1);
    perfMonitor.trackResource('videoFrames', -1);
    snap = perfMonitor.buildSnapshot();
    expect(snap.leaks.baselineDelta?.videoFrames).toBe(0);
    perfMonitor.clearBaseline();
    perfStore.updateSettings({ enabled: false });
  });
});

describe('MemoryBudgetManager', () => {
  it('triggers priority-ordered eviction under critical pressure', () => {
    const mgr = new MemoryBudgetManager(1000);
    const evicted: string[] = [];
    mgr.registerEvictor('frames', 20, () => { evicted.push('frames'); return 100; });
    mgr.registerEvictor('thumbs', 5, () => { evicted.push('thumbs'); return 400; });
    mgr.setBucket('gpu', 950);
    expect(mgr.pressureLevel).toBe('critical');
    expect(evicted[0]).toBe('thumbs');
  });

  it('prevents infinite recursion when evictors update buckets while pressure stays critical', () => {
    const mgr = new MemoryBudgetManager(1000);
    let thumbCalls = 0;
    let frameCalls = 0;
    mgr.registerEvictor('thumbs', 5, () => {
      thumbCalls++;
      // Re-enters setBucket while gpu alone still exceeds 90% critical threshold
      mgr.setBucket('thumbnail', 0);
      return 10;
    });
    mgr.registerEvictor('frames', 20, () => {
      frameCalls++;
      mgr.setBucket('frame', 0);
      return 10;
    });
    mgr.setBucket('thumbnail', 10);
    mgr.setBucket('frame', 10);
    expect(() => mgr.setBucket('gpu', 950)).not.toThrow();
    expect(thumbCalls).toBe(1);
    expect(frameCalls).toBe(1);
    expect(mgr.pressureLevel).toBe('critical');
  });
});

describe('UnifiedTaskScheduler background resume', () => {
  it('notifies listeners once scrubbing and exporting both finish', () => {
    let woken = 0;
    const off = taskScheduler.onBackgroundReady(() => { woken++; });
    try {
      taskScheduler.setScrubbing(true);
      taskScheduler.setExporting(true);
      expect(taskScheduler.shouldDeferBackground()).toBe(true);
      taskScheduler.setScrubbing(false);
      expect(woken).toBe(0); // still exporting
      taskScheduler.setExporting(false);
      expect(woken).toBe(1);
    } finally {
      off();
      taskScheduler.setScrubbing(false);
      taskScheduler.setExporting(false);
    }
  });
});

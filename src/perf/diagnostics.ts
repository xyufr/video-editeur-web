// Health evaluation (with hysteresis) and evidence-backed Performance Insights with deduplication & cooldown.
import {
  PERF_THRESHOLDS,
  type AiMetrics,
  type HealthLevel,
  type HealthSummary,
  type LeakDetectionState,
  type MemoryMetrics,
  type PerformanceInsight,
  type RenderingMetrics,
  type WorkersTasksMetrics,
} from './types';

function evalHigherBetter(value: number, goodMin: number, warnMin: number, hyst: number, prev: HealthLevel): HealthLevel {
  if (prev === 'good') {
    if (value < warnMin - hyst) return 'critical';
    if (value < goodMin - hyst) return 'warn';
    return 'good';
  }
  if (prev === 'warn') {
    if (value >= goodMin + hyst) return 'good';
    if (value < warnMin - hyst) return 'critical';
    return 'warn';
  }
  if (prev === 'critical') {
    if (value >= goodMin + hyst) return 'good';
    if (value >= warnMin + hyst) return 'warn';
    return 'critical';
  }
  return value >= goodMin ? 'good' : value >= warnMin ? 'warn' : 'critical';
}

function evalLowerBetter(value: number, goodMax: number, warnMax: number, hyst: number, prev: HealthLevel): HealthLevel {
  if (prev === 'good') {
    if (value > warnMax + hyst) return 'critical';
    if (value > goodMax + hyst) return 'warn';
    return 'good';
  }
  if (prev === 'warn') {
    if (value <= goodMax - hyst) return 'good';
    if (value > warnMax + hyst) return 'critical';
    return 'warn';
  }
  if (prev === 'critical') {
    if (value <= goodMax - hyst) return 'good';
    if (value <= warnMax - hyst) return 'warn';
    return 'critical';
  }
  return value <= goodMax ? 'good' : value <= warnMax ? 'warn' : 'critical';
}

export class PerformanceDiagnostics {
  private prevHealth: HealthSummary = { overall: 'idle', fps: 'idle', frameTime: 'idle', dropped: 'good', memory: 'good' };
  private lastShown = new Map<string, number>();

  reset(): void {
    this.prevHealth = { overall: 'idle', fps: 'idle', frameTime: 'idle', dropped: 'good', memory: 'good' };
    this.lastShown.clear();
  }

  evaluateHealth(rendering: RenderingMetrics, memory: MemoryMetrics): HealthSummary {
    const T = PERF_THRESHOLDS;
    const memRatio = memory.memoryBudgetBytes > 0 ? memory.trackedTotalBytes / memory.memoryBudgetBytes : 0;
    const memoryLevel = evalLowerBetter(memRatio, T.memory.goodRatio, T.memory.warnRatio, T.memory.hysteresisRatio, this.prevHealth.memory);

    if (rendering.status === 'idle') {
      this.prevHealth = { overall: 'idle', fps: 'idle', frameTime: 'idle', dropped: 'good', memory: memoryLevel };
      return this.prevHealth;
    }
    if (rendering.status === 'paused' || rendering.status === 'hidden') {
      this.prevHealth = { overall: 'paused', fps: 'paused', frameTime: 'paused', dropped: this.prevHealth.dropped, memory: memoryLevel };
      return this.prevHealth;
    }

    const target = Math.max(1, rendering.targetFps);
    const budget = 1000 / target;
    const fpsRatio = rendering.contentFps > 0 ? rendering.contentFps / target : 1;
    const fpsLevel = rendering.totalPresentedFrames < 8
      ? 'good'
      : evalHigherBetter(fpsRatio, T.fps.goodRatio, T.fps.warnRatio, T.fps.hysteresisRatio, this.prevHealth.fps);

    const ftRatio = budget > 0 ? rendering.frameTimeP95 / budget : 0;
    const frameTimeLevel = rendering.frameTimeP95 <= 0
      ? 'good'
      : evalLowerBetter(ftRatio, T.frameTime.goodBudgetRatio, T.frameTime.warnBudgetRatio, T.frameTime.hysteresisRatio, this.prevHealth.frameTime);

    const droppedLevel = rendering.totalPresentedFrames < 10
      ? 'good'
      : evalLowerBetter(rendering.droppedPct, T.droppedPct.goodMax, T.droppedPct.warnMax, T.droppedPct.hysteresisPct, this.prevHealth.dropped);

    const levels = [fpsLevel, frameTimeLevel, droppedLevel, memoryLevel];
    const overall: HealthLevel = levels.includes('critical') ? 'critical' : levels.includes('warn') ? 'warn' : 'good';

    this.prevHealth = { overall, fps: fpsLevel, frameTime: frameTimeLevel, dropped: droppedLevel, memory: memoryLevel };
    return this.prevHealth;
  }

  /** Generates deduplicated, evidence-backed diagnostics. Only emits when actual metrics cross thresholds. */
  generateInsights(
    now: number,
    rendering: RenderingMetrics,
    memory: MemoryMetrics,
    workers: WorkersTasksMetrics,
    ai: AiMetrics,
    leaks: LeakDetectionState,
  ): PerformanceInsight[] {
    const out: PerformanceInsight[] = [];
    const budget = rendering.frameBudgetMs;

    const push = (id: string, severity: PerformanceInsight['severity'], messageKey: string, metricValue?: string, args?: (string | number)[]) => {
      const prev = this.lastShown.get(id);
      // Keep active warnings visible without spamming new toast timestamps; deduplicate by id.
      const ts = prev && now - prev < PERF_THRESHOLDS.insightCooldownMs ? prev : now;
      this.lastShown.set(id, ts);
      out.push({ id, severity, messageKey, args, metricValue, timestamp: ts });
    };

    // 1. Decode slower than playback budget
    if (rendering.status === 'playing' && rendering.decodeTimeMs > budget * 0.75) {
      push('slow-decode', rendering.decodeTimeMs > budget ? 'confirmed' : 'potential', 'Video decoding is slower than playback.', `${rendering.decodeTimeMs.toFixed(1)} ms`);
    }

    // 2. GPU / render exceeds frame budget
    const renderCost = rendering.gpuCompositeTimeMs ?? rendering.cpuSubmitTimeMs;
    if (rendering.status === 'playing' && renderCost > budget * 0.7) {
      push('gpu-budget', renderCost > budget ? 'confirmed' : 'potential', 'GPU rendering exceeds frame budget.', `${renderCost.toFixed(1)} ms`);
    }

    // 3. High cache / memory budget utilization
    if (memory.budgetUtilizationPct >= 80) {
      push('high-mem', memory.budgetUtilizationPct >= 92 ? 'confirmed' : 'potential', 'High frame cache memory usage.', `${Math.round(memory.budgetUtilizationPct)}%`);
    }

    // 4. Too many pending decode requests
    if (workers.pendingDecodeRequests >= PERF_THRESHOLDS.pendingDecodeWarn) {
      push('decode-queue', 'potential', 'Too many pending decode requests.', String(workers.pendingDecodeRequests));
    }

    // 5. AI inference competing with live playback
    if (rendering.status === 'playing' && (ai.state === 'transcribing' || ai.state === 'translating') && (rendering.droppedPct > 1.5 || rendering.frameTimeP95 > budget)) {
      push('ai-contention', 'confirmed', 'AI inference is affecting playback.', `${rendering.droppedPct.toFixed(1)}%`);
    }

    // 6. Frequent main-thread long tasks
    if (workers.mainThreadLongTasksLastMin >= PERF_THRESHOLDS.longTaskWarnPerMin) {
      push('long-tasks', workers.mainThreadLongTasksLastMin >= 15 ? 'confirmed' : 'potential', 'Main thread is frequently blocked.', `${workers.mainThreadLongTasksLastMin}/min`);
    }

    // 7. Possible resource leak
    if (leaks.status === 'suspected' && leaks.suspects.length > 0) {
      const top = leaks.suspects[0];
      push('resource-leak', 'potential', 'Possible video frame resource leak.', `${top.resource}: ${top.live}`);
    }

    // 8. Auto preview quality reduced
    if (rendering.autoQualityReduced) {
      push('auto-quality-down', 'ok', 'Preview resolution reduced automatically.', `${rendering.previewScalePct}%`);
    }

    // 9. Model cached locally
    if (ai.modelCacheStatus === 'installed' || ai.modelCacheStatus === 'cached') {
      push('model-cached', 'ok', 'Model is already cached locally.');
    }

    // 10. Healthy operating state when nothing is wrong
    if (out.every((i) => i.severity === 'ok')) {
      push('healthy', 'ok', 'Playback and resources are within budget.');
    }

    return out;
  }
}

// Unified priority task scheduler for coordinating Interactive UI, Live Preview, Export, Local AI, and Background Analysis.
// P0: User input, playhead, audio sync
// P1: Real-time preview decode & GPU composite
// P2: Export pipeline
// P3: Local AI (Whisper WebGPU, SMaLL-100 WASM)
// P4: Thumbnails, waveforms, background preprocessing
import { perfMonitor } from '../perf/monitor';

export type TaskPriority = 0 | 1 | 2 | 3 | 4;
export type SchedulerMode = 'idle' | 'playing' | 'scrubbing' | 'exporting' | 'ai';

class UnifiedTaskScheduler {
  private mode: SchedulerMode = 'idle';
  private playing = false;
  private scrubbing = false;
  private exporting = false;
  private aiRunning = false;
  private backgroundReadyListeners = new Set<() => void>();

  get currentMode(): SchedulerMode {
    return this.mode;
  }

  get isInteractiveBusy(): boolean {
    return this.scrubbing || this.playing;
  }

  get isExporting(): boolean {
    return this.exporting;
  }

  get isAiActive(): boolean {
    return this.aiRunning;
  }

  setPlaying(v: boolean): void {
    this.playing = v;
    this.recompute();
  }

  setScrubbing(v: boolean): void {
    const wasDeferred = this.shouldDeferBackground();
    this.scrubbing = v;
    this.recompute();
    if (wasDeferred && !this.shouldDeferBackground()) this.notifyBackgroundReady();
  }

  setExporting(v: boolean): void {
    const wasDeferred = this.shouldDeferBackground();
    this.exporting = v;
    this.recompute();
    if (wasDeferred && !this.shouldDeferBackground()) this.notifyBackgroundReady();
  }

  onBackgroundReady(fn: () => void): () => void {
    this.backgroundReadyListeners.add(fn);
    return () => { this.backgroundReadyListeners.delete(fn); };
  }

  private notifyBackgroundReady(): void {
    for (const fn of this.backgroundReadyListeners) fn();
  }

  setAiRunning(v: boolean): void {
    this.aiRunning = v;
    this.recompute();
  }

  private recompute(): void {
    if (this.scrubbing) this.mode = 'scrubbing';
    else if (this.exporting) this.mode = 'exporting';
    else if (this.playing) this.mode = 'playing';
    else if (this.aiRunning) this.mode = 'ai';
    else this.mode = 'idle';
    perfMonitor.setTaskCounters({ schedulerMode: this.mode });
  }

  /**
   * Cooperative yield point for P3 (AI) and P4 (thumbnails/waveforms) work.
   * When P0/P1 (scrubbing/playing) or P2 (export) is active, background work yields briefly so live interaction stays responsive.
   */
  async yieldIfBusy(priority: TaskPriority, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return;
    if (priority <= 1) return;
    if (priority === 4 && (this.scrubbing || this.exporting)) {
      await new Promise((r) => setTimeout(r, 80));
      return;
    }
    if (priority === 3 && this.scrubbing) {
      await new Promise((r) => setTimeout(r, 40));
      return;
    }
    if (priority === 3 && this.playing) {
      // Yield one frame slice between AI chunks/sentences so live playback stays smooth
      await new Promise((r) => setTimeout(r, 12));
    }
  }

  /** Whether P4 background work (e.g. thumbnail extraction) should defer right now. */
  shouldDeferBackground(): boolean {
    return this.scrubbing || this.exporting;
  }
}

export const taskScheduler = new UnifiedTaskScheduler();

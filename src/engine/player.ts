// Preview playback engine (V2).
// - True Dirty Rendering: RAF loop stops completely when paused & clean (zero idle CPU wakeups)
// - Shared MediaInputs between FrameRenderer & AudioReaders (halves open demuxers)
// - Coalesced Rapid Scrubbing (Latest-Request-Wins + generation ID + low-res scrub preview + high-res settle)
// - Dynamic Auto Preview Quality with rolling P95, hysteresis, cooldowns, memory & AI pressure awareness
// - Accurate FPS separation (content presentation FPS vs UI FPS vs source/project FPS) & real dropped-frame accounting
// - Decoupled high-frequency playhead listener (for 60Hz DOM/CSS-transform playhead without 60Hz React re-renders)
import { speed } from '../core/project';
import type { Project } from '../core/types';
import { perfMonitor } from '../perf/monitor';
import { NumberRing } from '../perf/ringBuffer';
import { AudioReaders, mixOutput, OUTPUT_RATE } from './audio';
import { createCompositor } from './compositor';
import { MediaInputs } from './frames';
import { memoryBudget } from './memoryBudget';
import { FrameRenderer, type MediaResolver } from './render';
import { taskScheduler } from './scheduler';
import type { CueBox } from './subtitleRenderer';

export type PreviewQuality = 'auto' | 'full' | 'half' | 'quarter';

export interface PlayerEvents {
  /** Low-frequency / committed time updates (seek, pause, ~5 Hz during playback) for store sync. */
  time?(ms: number): void;
  /** High-frequency 60 Hz playhead ticks for direct DOM/transform updates (no React re-render). */
  playheadTick?(ms: number): void;
  playing?(playing: boolean): void;
  frame?(info: { cueBoxes: CueBox[]; width: number; height: number; missing: string[]; renderMs: number }): void;
  audioErrors?(errors: string[]): void;
}

const CHUNK_MS = 500;
const AHEAD_MS = 1500;
const STORE_TIME_SYNC_MS = 200; // Sync Zustand playhead at 5 Hz during playback instead of 60 Hz
const AUTO_SCALE_STEPS = [1.0, 0.75, 0.5, 0.25] as const;
const DOWNGRADE_COOLDOWN_MS = 2500;
const UPGRADE_COOLDOWN_MS = 5000;
const SCRUB_SETTLE_MS = 140;

export class PreviewPlayer {
  private sharedInputs: MediaInputs;
  private renderer: FrameRenderer;
  private readers: AudioReaders;
  private project?: Project;
  private ms = 0;
  private playing = false;
  private scrubbing = false;
  private ctx?: AudioContext;
  private gain?: GainNode;
  private clockStart = 0;
  private timelineStart = 0;
  private scheduledUntil = 0;
  private nodes = new Set<AudioBufferSourceNode>();
  private raf = 0;
  private rendering = false;
  private dirty = true;
  private session = 0;
  private renderGen = 0;
  private outputSize = { width: 1920, height: 1080 };
  private quality: PreviewQuality = 'auto';
  private displaySize = { width: 960, height: 540 };
  private volume = 1;
  private lastStoreSyncTs = 0;
  private scrubSettleTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingSeekStartTs: number | null = null;
  private lastSourceFps: number | null = null;
  private lastPresentedTimelineMs = -1;
  private disposed = false;

  // Dynamic auto-quality state (hysteresis + cooldown + rolling P95)
  private autoStepIndex = 0; // 0 = 1.0, 1 = 0.75, 2 = 0.5, 3 = 0.25
  private lastAutoChangeTs = 0;
  private autoFrameRing = new NumberRing(60);
  private consecutivePressureTicks = 0;
  private consecutiveHealthyTicks = 0;

  showSubtitles = true;

  constructor(
    readonly canvas: HTMLCanvasElement,
    resolver: MediaResolver,
    private events: PlayerEvents = {},
    preferCompositor: 'auto' | 'canvas2d' = 'auto',
  ) {
    this.sharedInputs = new MediaInputs();
    const comp = createCompositor(canvas, preferCompositor, true);
    comp.onContextRestored = () => { this.invalidate(); };
    this.renderer = new FrameRenderer(comp, resolver, true, this.sharedInputs, true);
    this.readers = new AudioReaders(resolver, this.sharedInputs, true);
    this.loop = this.loop.bind(this);

    const caps = comp.capabilities;
    perfMonitor.setRendererInfo({
      renderer: caps.backend === 'webgl2' ? 'WebGL 2' : 'Canvas 2D',
      gpuAdapter: caps.gpuAdapter ?? null,
      gpuTimerSupported: !!caps.gpuTimerQuery,
      previewQuality: this.quality,
    });
    this.wakeLoop();
  }

  get backend() { return this.renderer.compositor.capabilities; }
  get time() { return this.ms; }
  get isPlaying() { return this.playing; }

  setResolver(resolver: MediaResolver) {
    this.renderer.setResolver(resolver);
    this.readers.setResolver(resolver);
    this.invalidate();
  }

  setEvents(events: PlayerEvents) { this.events = events; }

  setProject(p: Project) {
    const changed = this.project !== p;
    this.project = p;
    if (changed) {
      this.renderer.prune(p);
      this.readers.prune(p);
      const fr = p.web?.frameRate;
      const projectFps = fr ? fr.num / fr.den : 30;
      perfMonitor.setRendererInfo({ projectFps });
      perfMonitor.setPlaybackStatus(p.duration <= 0 ? 'idle' : this.playing ? 'playing' : 'paused');
      this.invalidate();
      if (this.playing) this.restartAudio();
    }
  }

  /** Live-preview a draft project (e.g. while dragging a style slider or subtitle handle) without pruning decoders or resetting audio. */
  previewProject(p: Project) {
    if (this.project === p) return;
    this.project = p;
    this.invalidate();
  }

  setOutputSize(width: number, height: number) {
    if (this.outputSize.width === width && this.outputSize.height === height) return;
    this.outputSize = { width, height };
    perfMonitor.setRendererInfo({ projectResolution: `${width}×${height}` });
    this.invalidate();
  }

  setDisplaySize(width: number, height: number) {
    if (this.displaySize.width === width && this.displaySize.height === height) return;
    this.displaySize = { width, height };
    this.invalidate();
  }

  setQuality(q: PreviewQuality) {
    if (this.quality === q) return;
    this.quality = q;
    this.autoStepIndex = 0;
    this.autoFrameRing.clear();
    perfMonitor.setRendererInfo({ previewQuality: q, autoQualityReduced: false });
    this.invalidate();
  }

  setVolume(v: number) { this.volume = v; if (this.gain) this.gain.gain.value = v; }

  invalidate() {
    this.dirty = true;
    this.wakeLoop();
  }

  private wakeLoop() {
    if (this.disposed || this.raf) return;
    this.raf = requestAnimationFrame(this.loop);
  }

  renderSize(): { width: number; height: number; scalePct: number } {
    const { width: W, height: H } = this.outputSize;
    let f = 1;
    if (this.quality === 'half') f = 0.5;
    else if (this.quality === 'quarter') f = 0.25;
    else if (this.quality === 'auto') {
      const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
      const displayFit = Math.min(1, Math.max((this.displaySize.width * dpr) / W, (this.displaySize.height * dpr) / H, 0.25));
      if (!this.playing && !this.scrubbing) {
        // Restore crisp high-quality static frame when paused
        f = displayFit;
      } else if (this.scrubbing) {
        // Fast lower-res preview while rapidly scrubbing (especially helpful for 4K)
        const scrubCap = W * H >= 3840 * 2160 ? 0.35 : 0.5;
        f = Math.min(displayFit, scrubCap);
      } else {
        f = Math.min(displayFit, AUTO_SCALE_STEPS[this.autoStepIndex]);
      }
    }
    const width = Math.max(2, Math.round((W * f) / 2) * 2);
    const height = Math.max(2, Math.round((H * f) / 2) * 2);
    return { width, height, scalePct: Math.round(f * 100) };
  }

  /** Immediate exact seek (used by click, step frame, Home/End). */
  seek(ms: number) {
    const p = this.project;
    this.ms = Math.max(0, p ? Math.min(ms, p.duration) : ms);
    this.pendingSeekStartTs = performance.now();
    this.renderGen++;
    if (this.playing) this.restartAudio(this.ms);
    this.events.playheadTick?.(this.ms);
    this.events.time?.(this.ms);
    this.invalidate();
  }

  /** Begin high-frequency scrubbing (coalesced Latest-Request-Wins + fast preview scale). */
  scrubStart() {
    if (this.scrubSettleTimer) { clearTimeout(this.scrubSettleTimer); this.scrubSettleTimer = null; }
    this.scrubbing = true;
    taskScheduler.setScrubbing(true);
    perfMonitor.setPlaybackStatus('scrubbing');
  }

  /** Coalesced scrub update during pointermove. */
  scrubTo(ms: number) {
    const p = this.project;
    const clamped = Math.max(0, p ? Math.min(ms, p.duration) : ms);
    this.ms = clamped;
    this.renderGen++;
    if (!this.scrubbing) this.scrubStart();
    if (this.pendingSeekStartTs === null) this.pendingSeekStartTs = performance.now();
    perfMonitor.setTaskCounters({ pendingSeekRequests: 1 });
    this.events.playheadTick?.(clamped);
    this.invalidate();

    // If caller doesn't call scrubEnd explicitly, settle after brief idle
    if (this.scrubSettleTimer) clearTimeout(this.scrubSettleTimer);
    this.scrubSettleTimer = setTimeout(() => this.scrubEnd(), SCRUB_SETTLE_MS);
  }

  /** Finish scrubbing and decode exact full-quality target frame. */
  scrubEnd() {
    if (this.scrubSettleTimer) { clearTimeout(this.scrubSettleTimer); this.scrubSettleTimer = null; }
    if (!this.scrubbing) return;
    this.scrubbing = false;
    taskScheduler.setScrubbing(false);
    perfMonitor.setTaskCounters({ pendingSeekRequests: 0 });
    perfMonitor.setPlaybackStatus(this.project && this.project.duration > 0 ? (this.playing ? 'playing' : 'paused') : 'idle');
    if (this.playing) this.restartAudio(this.ms);
    this.events.time?.(this.ms);
    this.invalidate();
  }

  async play() {
    const p = this.project;
    if (!p || this.playing) return;
    if (this.ms >= p.duration - 1) this.ms = 0;
    this.ctx ??= new AudioContext({ sampleRate: OUTPUT_RATE, latencyHint: 'playback' });
    if (!this.gain) { this.gain = this.ctx.createGain(); this.gain.gain.value = this.volume; this.gain.connect(this.ctx.destination); }
    await this.ctx.resume();
    if (this.playing) return;
    this.playing = true;
    this.lastPresentedTimelineMs = this.ms;
    taskScheduler.setPlaying(true);
    perfMonitor.setPlaybackStatus('playing');
    this.restartAudio(this.ms);
    this.events.playing?.(true);
    this.wakeLoop();
  }

  pause() {
    if (!this.playing) return;
    this.ms = this.clockMs();
    this.playing = false;
    taskScheduler.setPlaying(false);
    perfMonitor.setPlaybackStatus(this.project && this.project.duration > 0 ? 'paused' : 'idle');
    this.stopAudio();
    // Restore crisp full-quality frame on pause
    this.autoStepIndex = 0;
    this.invalidate();
    this.events.playing?.(false);
    this.events.playheadTick?.(this.ms);
    this.events.time?.(this.ms);
  }

  toggle() { if (this.playing) this.pause(); else void this.play(); }

  private clockMs(): number {
    if (!this.playing || !this.ctx || !this.project) return this.ms;
    const elapsed = Math.max(0, this.ctx.currentTime - this.clockStart) * 1000;
    return Math.min(this.project.duration, this.timelineStart + elapsed * speed(this.project));
  }

  private stopAudio() {
    this.session++;
    for (const n of this.nodes) { try { n.stop(); } catch { /* already stopped */ } n.disconnect(); }
    this.nodes.clear();
  }

  private restartAudio(from?: number) {
    if (!this.ctx) return;
    const now = from ?? (this.playing ? this.clockMs() : this.ms);
    this.stopAudio();
    this.timelineStart = now;
    this.ms = now;
    this.clockStart = this.ctx.currentTime + 0.12;
    this.scheduledUntil = 0;
    void this.schedule(this.session);
  }

  private async schedule(session: number) {
    const ctx = this.ctx, p = this.project;
    if (!ctx || !p) return;
    while (session === this.session && this.playing) {
      const playedMs = Math.max(0, (ctx.currentTime - this.clockStart) * 1000);
      const s = speed(p);
      const outputEnd = (p.duration - this.timelineStart) / s;
      if (this.scheduledUntil >= outputEnd) return;
      if (this.scheduledUntil - playedMs > AHEAD_MS) { await new Promise((r) => setTimeout(r, 100)); continue; }
      const from = this.scheduledUntil, to = Math.min(outputEnd, from + CHUNK_MS);
      const a = this.timelineStart / s + from, b = this.timelineStart / s + to;
      const project = this.project!;
      const { data, errors } = await mixOutput(project, this.readers, a, b, true);
      this.readers.reportBudget();
      if (errors.length) this.events.audioErrors?.(errors);
      if (session !== this.session || !this.playing) return;
      this.scheduledUntil = to;
      const frames = data[0].length;
      if (!frames) continue;
      const when = this.clockStart + from / 1000;
      if (when < ctx.currentTime - 0.01) continue;
      const buffer = ctx.createBuffer(2, frames, OUTPUT_RATE);
      buffer.copyToChannel(data[0] as Float32Array<ArrayBuffer>, 0);
      buffer.copyToChannel(data[1] as Float32Array<ArrayBuffer>, 1);
      const node = ctx.createBufferSource();
      node.buffer = buffer;
      node.connect(this.gain!);
      node.onended = () => { this.nodes.delete(node); node.disconnect(); };
      node.start(Math.max(when, ctx.currentTime));
      this.nodes.add(node);
    }
  }

  private updateAutoQuality(renderMs: number, activeTracks: number, activeEffects: number, now: number) {
    if (this.quality !== 'auto' || !this.playing || this.scrubbing) return;
    this.autoFrameRing.push(renderMs);
    if (this.autoFrameRing.length < 15) return;

    const fr = this.project?.web?.frameRate;
    const projectFps = fr ? fr.num / fr.den : 30;
    const targetFps = this.lastSourceFps && this.lastSourceFps > 1 ? Math.min(this.lastSourceFps, projectFps) : projectFps;
    const budgetMs = 1000 / Math.max(1, targetFps);
    const p95 = this.autoFrameRing.percentiles().p95;
    const memPressure = memoryBudget.pressureLevel !== 'normal';
    const aiBusy = taskScheduler.isAiActive;
    const heavyScene = activeTracks >= 3 || activeEffects >= 4 || (this.outputSize.width * this.outputSize.height >= 3840 * 2160);

    const underPressure = p95 > budgetMs * (heavyScene || aiBusy ? 0.85 : 1.0) || memPressure;
    const plentyHeadroom = p95 < budgetMs * 0.55 && !memPressure && !aiBusy;

    if (underPressure) {
      this.consecutivePressureTicks++;
      this.consecutiveHealthyTicks = 0;
      if (
        this.consecutivePressureTicks >= 12 &&
        this.autoStepIndex < AUTO_SCALE_STEPS.length - 1 &&
        now - this.lastAutoChangeTs >= DOWNGRADE_COOLDOWN_MS
      ) {
        this.autoStepIndex++;
        this.lastAutoChangeTs = now;
        this.consecutivePressureTicks = 0;
        this.autoFrameRing.clear();
      }
    } else if (plentyHeadroom) {
      this.consecutiveHealthyTicks++;
      this.consecutivePressureTicks = 0;
      if (
        this.consecutiveHealthyTicks >= 30 &&
        this.autoStepIndex > 0 &&
        now - this.lastAutoChangeTs >= UPGRADE_COOLDOWN_MS
      ) {
        this.autoStepIndex--;
        this.lastAutoChangeTs = now;
        this.consecutiveHealthyTicks = 0;
        this.autoFrameRing.clear();
      }
    } else {
      this.consecutivePressureTicks = 0;
      this.consecutiveHealthyTicks = 0;
    }
  }

  private loop() {
    this.raf = 0;
    if (this.disposed) return;
    const p = this.project;
    if (!p) return;

    const now = performance.now();
    if (this.playing) {
      perfMonitor.recordUiTick(now);
      const t = this.clockMs();
      if (t >= p.duration) { this.ms = p.duration; this.pause(); return; }
      this.ms = t;
      this.dirty = true;
      this.events.playheadTick?.(t);
      if (now - this.lastStoreSyncTs >= STORE_TIME_SYNC_MS) {
        this.lastStoreSyncTs = now;
        this.events.time?.(t);
      }
    } else if (this.scrubbing) {
      perfMonitor.recordUiTick(now);
    }

    if (this.dirty && !this.rendering) {
      this.dirty = false;
      this.rendering = true;
      const gen = this.renderGen;
      const started = performance.now();
      const { width, height, scalePct } = this.renderSize();
      const ms = this.ms;
      const wasPlaying = this.playing;
      const seekStarted = this.pendingSeekStartTs;
      this.pendingSeekStartTs = null;

      const fr = p.web?.frameRate;
      const projectFps = fr ? fr.num / fr.den : 30;
      const frameMs = 1000 / Math.max(1, projectFps);

      this.renderer.render(p, ms, width, height, { subtitles: this.showSubtitles, frameMs })
        .then((r) => {
          const totalMs = performance.now() - started;
          if (r.sourceFps) this.lastSourceFps = r.sourceFps;
          perfMonitor.setRendererInfo({
            sourceResolution: r.sourceResolution ?? null,
            previewResolution: `${width}×${height}`,
            previewQuality: this.quality,
            previewScalePct: scalePct,
            autoQualityReduced: this.quality === 'auto' && (this.autoStepIndex > 0 || this.scrubbing),
            sourceFps: this.lastSourceFps,
            projectFps,
          });

          // Estimate dropped source frames only when playing & tab visible & timeline jumped > 1.75 source frame intervals
          let dropped = 0;
          if (wasPlaying && !document.hidden && r.contentChanged && this.lastPresentedTimelineMs >= 0) {
            const targetFps = this.lastSourceFps && this.lastSourceFps > 1 ? Math.min(this.lastSourceFps, projectFps) : projectFps;
            const expectedStepMs = (1000 / Math.max(1, targetFps)) * speed(p);
            const deltaMs = ms - this.lastPresentedTimelineMs;
            if (deltaMs > expectedStepMs * 1.75 && deltaMs < 1500) {
              dropped = Math.max(0, Math.round(deltaMs / expectedStepMs) - 1);
            }
          }
          if (r.contentChanged) this.lastPresentedTimelineMs = ms;

          if (seekStarted !== null && gen === this.renderGen) {
            perfMonitor.recordSeekLatency(performance.now() - seekStarted);
            perfMonitor.setTaskCounters({ pendingSeekRequests: 0 });
          }

          perfMonitor.recordFrame({
            frameTimeMs: totalMs,
            decodeTimeMs: r.decodeMs,
            cpuSubmitTimeMs: r.cpuSubmitMs,
            gpuCompositeTimeMs: r.gpuTimeMs,
            contentChanged: r.contentChanged,
            dropped,
            activeVideoTracks: r.activeVideoTracks,
            activeEffects: r.activeEffects,
            renderPassCount: r.renderPasses,
            drawCalls: r.drawCalls,
          });

          this.updateAutoQuality(totalMs, r.activeVideoTracks, r.activeEffects, performance.now());

          // Ignore stale render results if a newer seek arrived while decoding
          if (gen === this.renderGen) {
            this.events.frame?.({ cueBoxes: r.cueBoxes, width, height, missing: r.missing, renderMs: totalMs });
          }
        })
        .catch((e: unknown) => console.error('preview render failed', e))
        .finally(() => {
          this.rendering = false;
          // If dirty became true during render or we are playing, schedule next frame immediately!
          if (this.playing || this.dirty) this.wakeLoop();
        });
    }

    // True Dirty Rendering: ONLY keep RAF alive while playing or while a dirty frame is still pending!
    if (this.playing || this.dirty) {
      this.wakeLoop();
    }
  }

  dispose() {
    this.disposed = true;
    if (this.raf) { cancelAnimationFrame(this.raf); this.raf = 0; }
    if (this.scrubSettleTimer) { clearTimeout(this.scrubSettleTimer); this.scrubSettleTimer = null; }
    this.stopAudio();
    taskScheduler.setPlaying(false);
    taskScheduler.setScrubbing(false);
    perfMonitor.setPlaybackStatus('idle');
    void this.ctx?.close();
    this.renderer.dispose();
    this.readers.dispose();
    this.sharedInputs.dispose();
  }
}

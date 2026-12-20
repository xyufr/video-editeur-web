// Preview playback. The AudioContext is the master clock: audio is mixed in short chunks (the same `mixOutput`
// export uses) and scheduled ahead; video frames are composited for the clock time on every animation frame
// with the shared FrameRenderer. If decoding falls behind, frames are skipped, never the audio.
import { speed } from '../core/project';
import type { Project } from '../core/types';
import { AudioReaders, mixOutput, OUTPUT_RATE } from './audio';
import { createCompositor } from './compositor';
import { FrameRenderer, type MediaResolver } from './render';
import type { CueBox } from './subtitleRenderer';

export type PreviewQuality = 'auto' | 'full' | 'half' | 'quarter';

export interface PlayerEvents {
  time?(ms: number): void;
  playing?(playing: boolean): void;
  frame?(info: { cueBoxes: CueBox[]; width: number; height: number; missing: string[]; renderMs: number }): void;
  audioErrors?(errors: string[]): void;
}

const CHUNK_MS = 500;
const AHEAD_MS = 1500;

export class PreviewPlayer {
  private renderer: FrameRenderer;
  private readers: AudioReaders;
  private project?: Project;
  private ms = 0;
  private playing = false;
  private ctx?: AudioContext;
  private gain?: GainNode;
  private clockStart = 0; // AudioContext time matching `timelineStart`
  private timelineStart = 0;
  private scheduledUntil = 0; // output ms (relative to playback start) already scheduled
  private nodes = new Set<AudioBufferSourceNode>();
  private raf = 0;
  private rendering = false;
  private dirty = true;
  private session = 0;
  private outputSize = { width: 1920, height: 1080 };
  private quality: PreviewQuality = 'auto';
  private displaySize = { width: 960, height: 540 };
  private volume = 1;
  showSubtitles = true;

  constructor(readonly canvas: HTMLCanvasElement, resolver: MediaResolver, private events: PlayerEvents = {}) {
    this.renderer = new FrameRenderer(createCompositor(canvas), resolver, true);
    this.readers = new AudioReaders(resolver);
    this.loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this.loop);
  }

  get backend() { return this.renderer.compositor.capabilities; }
  get time() { return this.ms; }
  get isPlaying() { return this.playing; }

  setResolver(resolver: MediaResolver) { this.renderer.setResolver(resolver); this.readers.setResolver(resolver); this.invalidate(); }
  setEvents(events: PlayerEvents) { this.events = events; }

  setProject(p: Project) {
    const changed = this.project !== p;
    this.project = p;
    if (changed) {
      this.renderer.prune(p);
      this.readers.prune(p);
      this.invalidate();
      if (this.playing) this.restartAudio();
    }
  }

  setOutputSize(width: number, height: number) { this.outputSize = { width, height }; this.invalidate(); }
  setDisplaySize(width: number, height: number) { this.displaySize = { width, height }; this.invalidate(); }
  setQuality(q: PreviewQuality) { this.quality = q; this.invalidate(); }
  setVolume(v: number) { this.volume = v; if (this.gain) this.gain.gain.value = v; }
  invalidate() { this.dirty = true; }

  renderSize(): { width: number; height: number } {
    const { width: W, height: H } = this.outputSize;
    let f = 1;
    if (this.quality === 'half') f = 0.5;
    else if (this.quality === 'quarter') f = 0.25;
    else if (this.quality === 'auto') {
      const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
      f = Math.min(1, Math.max(this.displaySize.width * dpr / W, this.displaySize.height * dpr / H, 0.2));
    }
    return { width: Math.max(2, Math.round((W * f) / 2) * 2), height: Math.max(2, Math.round((H * f) / 2) * 2) };
  }

  seek(ms: number) {
    const p = this.project;
    this.ms = Math.max(0, p ? Math.min(ms, p.duration) : ms);
    if (this.playing) this.restartAudio(this.ms);
    this.invalidate();
    this.events.time?.(this.ms);
  }

  async play() {
    const p = this.project;
    if (!p || this.playing) return;
    if (this.ms >= p.duration - 1) this.ms = 0;
    this.ctx ??= new AudioContext({ sampleRate: OUTPUT_RATE, latencyHint: 'playback' });
    if (!this.gain) { this.gain = this.ctx.createGain(); this.gain.gain.value = this.volume; this.gain.connect(this.ctx.destination); }
    await this.ctx.resume();
    if (this.playing) return; // a second play() while resume() was pending
    this.playing = true;
    // Start from the paused position: the clock fields still hold the previous playback session.
    this.restartAudio(this.ms);
    this.events.playing?.(true);
  }

  pause() {
    if (!this.playing) return;
    this.ms = this.clockMs();
    this.playing = false;
    this.stopAudio();
    this.invalidate();
    this.events.playing?.(false);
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

  /** Restarts the audio schedule and the clock at `from` (default: where the clock is now). */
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
      // Output-time chunk → output time measured from the timeline origin for mixOutput.
      const a = this.timelineStart / s + from, b = this.timelineStart / s + to;
      const project = this.project!;
      const { data, errors } = await mixOutput(project, this.readers, a, b, true);
      if (errors.length) this.events.audioErrors?.(errors);
      if (session !== this.session || !this.playing) return;
      this.scheduledUntil = to;
      const frames = data[0].length;
      if (!frames) continue;
      const when = this.clockStart + from / 1000;
      if (when < ctx.currentTime - 0.01) continue; // too late: drop this chunk, keep the clock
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

  private loop() {
    this.raf = requestAnimationFrame(this.loop);
    const p = this.project;
    if (!p) return;
    if (this.playing) {
      const t = this.clockMs();
      if (t >= p.duration) { this.ms = p.duration; this.pause(); return; }
      this.ms = t;
      this.dirty = true;
      this.events.time?.(t);
    }
    if (!this.dirty || this.rendering) return;
    this.dirty = false;
    this.rendering = true;
    const started = performance.now();
    const { width, height } = this.renderSize();
    const ms = this.ms;
    this.renderer.render(p, ms, width, height, { subtitles: this.showSubtitles })
      .then((r) => this.events.frame?.({ cueBoxes: r.cueBoxes, width, height, missing: r.missing, renderMs: performance.now() - started }))
      .catch((e: unknown) => console.error('preview render failed', e))
      .finally(() => { this.rendering = false; });
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.stopAudio();
    void this.ctx?.close();
    this.renderer.dispose();
    this.readers.dispose();
  }
}

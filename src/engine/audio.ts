// Timeline audio: bounded decoding of only the needed ranges, resampling to the output rate, per-clip speed
// (pitch preserved), volume, fades and music mixing. Preview (chunks scheduled on an AudioContext) and export
// (chunks fed to the encoder) both call `mixOutput`, so they hear the same mix.
// Rules follow EditedAsset in the native VideoComposition.swift: clip audio fades in over
// max(transition, fadeIn) and out over max(next clip's transition, fadeOut); music plays at its absolute
// start for at most the project duration; project speed scales everything with pitch preserved.
import { AudioSampleSink, type InputAudioTrack } from 'mediabunny';
import { clipDuration, speedSegments, sourceTimeAtOffset } from '../core/clipSpeed';
import { isVideoMuted, layers, music, musicDuration, placements, speed } from '../core/project';
import type { Project, VideoClip } from '../core/types';
import { MediaInputs } from './frames';
import { memoryBudget } from './memoryBudget';
import type { MediaResolver } from './render';
import { resample, timeStretch } from './stretch';

export const OUTPUT_RATE = 48000;
const READ_AHEAD_S = 6;
export const MAX_AUDIO_CACHE_S = 12;

export interface DecodedAudioWindow {
  start: number;
  rate: number;
  data: Float32Array[];
}

export type AudioWindowDecoder = (start: number, end: number) => Promise<DecodedAudioWindow | null>;

export class AudioReader {
  private acquired = false;
  private track?: Promise<InputAudioTrack | null>;
  private sink?: AudioSampleSink;
  private cache?: DecodedAudioWindow;
  private scratch = new Float32Array(0);
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private inputs: MediaInputs, private file: Blob, private decodeOverride?: AudioWindowDecoder) {}

  get cacheBytes(): number {
    if (!this.cache) return 0;
    return this.cache.data.reduce((sum, ch) => sum + ch.byteLength, 0);
  }

  private async ensure(): Promise<AudioSampleSink | null> {
    if (this.sink) return this.sink;
    if (!this.acquired) { this.inputs.acquire(this.file); this.acquired = true; }
    this.track ??= this.inputs.getPrimaryAudioTrack(this.file);
    const track = await this.track;
    if (!track) return null;
    if (!(await track.canDecode())) throw new Error('audio-codec-unsupported');
    this.sink = new AudioSampleSink(track);
    return this.sink;
  }

  /** Decode [start, end) seconds at the source rate, stereo. */
  private async decode(start: number, end: number): Promise<DecodedAudioWindow | null> {
    if (this.decodeOverride) return this.decodeOverride(start, end);
    const sink = await this.ensure();
    if (!sink) return null;
    let rate = 0;
    let data: Float32Array[] = [];
    for await (const sample of sink.samples(Math.max(0, start), end)) {
      try {
        if (!rate) {
          rate = sample.sampleRate;
          const frames = Math.max(1, Math.ceil((end - start) * rate));
          data = [new Float32Array(frames), new Float32Array(frames)];
        }
        const offset = Math.round((sample.timestamp - start) * rate);
        const n = sample.numberOfFrames;
        if (this.scratch.length < n) this.scratch = new Float32Array(n);
        const tmp = this.scratch.subarray(0, n);
        for (let c = 0; c < 2; c++) {
          const plane = Math.min(c, sample.numberOfChannels - 1);
          sample.copyTo(tmp, { planeIndex: plane, format: 'f32-planar' });
          const dst = data[c];
          const from = Math.max(0, -offset), to = Math.min(n, dst.length - offset);
          for (let i = from; i < to; i++) dst[offset + i] = tmp[i];
        }
      } finally {
        sample.close();
      }
    }
    if (!rate) return { start, rate: OUTPUT_RATE, data: [new Float32Array(1), new Float32Array(1)] };
    return { start, rate, data };
  }

  /** Read a single window whose duration fits within MAX_AUDIO_CACHE_S. */
  private async readWindow(start: number, end: number, rate: number, frames: number): Promise<Float32Array[]> {
    if (frames <= 0 || end <= start) return [new Float32Array(Math.max(0, frames)), new Float32Array(Math.max(0, frames))];
    const covered = (c: DecodedAudioWindow) => start >= c.start - 1e-6 && end <= c.start + c.data[0].length / c.rate + 1e-6;
    if (!this.cache || !covered(this.cache)) {
      // Read ahead (sequential preview/export) while keeping each cached PCM window bounded to MAX_AUDIO_CACHE_S.
      const ahead = Math.max(end, start + READ_AHEAD_S);
      this.cache = (await this.decode(Math.max(0, start - 0.05), ahead)) ?? undefined;
    }
    const c = this.cache;
    if (!c) return [new Float32Array(frames), new Float32Array(frames)];
    const i0 = Math.max(0, Math.round((start - c.start) * c.rate));
    const i1 = Math.max(i0, Math.min(c.data[0].length, Math.round((end - c.start) * c.rate)));
    return c.data.map((ch) => (c.rate === rate && i1 - i0 === frames ? ch.slice(i0, i1) : resample(ch.subarray(i0, i1), frames)));
  }

  /** Stereo audio for [start, end) seconds of the source at `rate`, exactly round((end-start)*rate) frames. */
  read(start: number, end: number, rate = OUTPUT_RATE, frames = Math.max(0, Math.round((end - start) * rate))): Promise<Float32Array[]> {
    const run = this.queue.then(async () => {
      if (frames <= 0 || end <= start) return [new Float32Array(Math.max(0, frames)), new Float32Array(Math.max(0, frames))];
      const totalDuration = end - start;
      if (totalDuration <= MAX_AUDIO_CACHE_S) {
        return this.readWindow(start, end, rate, frames);
      }
      // Requests longer than MAX_AUDIO_CACHE_S (e.g. 30 s Whisper chunks or sped-up clips) are decoded in
      // bounded sub-windows so the full range is preserved without truncating/stretching or bloating cache memory.
      const out = [new Float32Array(frames), new Float32Array(frames)];
      let cursor = start;
      let frameOffset = 0;
      while (frameOffset < frames && cursor < end - 1e-9) {
        const subEnd = Math.min(end, cursor + MAX_AUDIO_CACHE_S);
        const nextFrameOffset = subEnd >= end - 1e-9 ? frames : Math.min(frames, Math.round(((subEnd - start) / totalDuration) * frames));
        const subFrames = nextFrameOffset - frameOffset;
        if (subFrames > 0) {
          const chunk = await this.readWindow(cursor, subEnd, rate, subFrames);
          out[0].set(chunk[0], frameOffset);
          out[1].set(chunk[1], frameOffset);
          frameOffset = nextFrameOffset;
        }
        cursor = subEnd;
      }
      return out;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  clearCache() { this.cache = undefined; }

  close() {
    if (this.acquired) { this.acquired = false; this.inputs.release(this.file); }
    this.cache = undefined;
    this.scratch = new Float32Array(0);
  }
}

export class AudioReaders {
  private readers = new Map<Blob, AudioReader>();
  private inputs: MediaInputs;
  private ownsInputs: boolean;
  private trackBudget: boolean;

  constructor(private resolver: MediaResolver, sharedInputs?: MediaInputs, trackBudget = false) {
    this.inputs = sharedInputs ?? new MediaInputs();
    this.ownsInputs = !sharedInputs;
    this.trackBudget = trackBudget;
  }

  setResolver(resolver: MediaResolver) { this.resolver = resolver; }

  reader(path: string): AudioReader | undefined {
    const media = this.resolver.media(path);
    if (!media || media.kind === 'image') return undefined;
    let r = this.readers.get(media.file);
    if (!r) { r = new AudioReader(this.inputs, media.file); this.readers.set(media.file, r); }
    return r;
  }

  reportBudget() {
    if (!this.trackBudget) return;
    let total = 0;
    for (const r of this.readers.values()) total += r.cacheBytes;
    memoryBudget.setBucket('audio', total);
  }

  /** Close readers of files the project no longer uses. */
  prune(p: Project) {
    const used = new Set<Blob>();
    const paths = [...(p.videoClips ?? []).map((c) => c.path), ...(p.videoLayers ?? []).map((l) => l.clip.path), ...(p.backgroundMusic ?? []).map((m) => m.path)];
    for (const path of paths) { const m = this.resolver.media(path); if (m) used.add(m.file); }
    for (const [file, r] of this.readers) if (!used.has(file)) { r.close(); this.readers.delete(file); }
    this.reportBudget();
  }

  dispose() {
    for (const r of this.readers.values()) r.close();
    this.readers.clear();
    if (this.ownsInputs) this.inputs.dispose();
    if (this.trackBudget) memoryBudget.setBucket('audio', 0);
  }
}

interface Envelope { start: number; end: number; volume: number; fadeIn: number; fadeOut: number }

function gainAt(env: Envelope, t: number): number {
  let g = env.volume;
  if (env.fadeIn > 0) g *= Math.min(1, Math.max(0, (t - env.start) / env.fadeIn));
  if (env.fadeOut > 0) g *= Math.min(1, Math.max(0, (env.end - t) / env.fadeOut));
  return g;
}

function addInto(dst: Float32Array[], src: Float32Array[], at: number, env: Envelope, t0: number, rate: number) {
  const n = Math.min(src[0].length, dst[0].length - at);
  for (let i = Math.max(0, -at); i < n; i++) {
    const g = gainAt(env, t0 + ((at + i) * 1000) / rate);
    dst[0][at + i] += src[0][i] * g;
    dst[1][at + i] += src[1][i] * g;
  }
}

async function mixClip(out: Float32Array[], clip: VideoClip, start: number, env: Envelope, a: number, b: number, readers: AudioReaders, rate: number, errors: Set<string>) {
  const reader = readers.reader(clip.path);
  if (!reader) return;
  const from = Math.max(a, start), to = Math.min(b, start + clipDuration(clip));
  if (to <= from) return;
  let segmentStart = 0;
  for (const seg of speedSegments(clip)) {
    const segEnd = segmentStart + seg.duration;
    const o0 = Math.max(from - start, segmentStart), o1 = Math.min(to - start, segEnd);
    if (o1 > o0) {
      let s0 = sourceTimeAtOffset(clip, o0), s1 = sourceTimeAtOffset(clip, o1);
      if (s1 <= s0) s1 = s0 + (o1 - o0) * seg.speed;
      if (clip.reverse) [s0, s1] = [clip.sourceStart + clip.sourceEnd - s1, clip.sourceStart + clip.sourceEnd - s0];
      const at = Math.round(((start + o0 - a) * rate) / 1000);
      const frames = Math.round(((start + o1 - a) * rate) / 1000) - at;
      if (frames > 0) {
        try {
          const sourceFrames = Math.max(1, Math.round(((s1 - s0) * rate) / 1000));
          let pcm = await reader.read(s0 / 1000, s1 / 1000, rate, sourceFrames);
          if (clip.reverse) pcm = pcm.map((ch) => ch.slice().reverse());
          const stretched = sourceFrames === frames ? pcm : timeStretch(pcm, frames);
          addInto(out, stretched, at, env, a, rate);
        } catch (e) {
          errors.add(`${clip.path}: ${(e as Error).message}`);
        }
      }
    }
    segmentStart = segEnd;
  }
}

/** Mix the timeline-time range [a, b) ms at `rate`. */
export async function mixTimeline(p: Project, readers: AudioReaders, a: number, b: number, rate = OUTPUT_RATE): Promise<{ data: Float32Array[]; errors: string[] }> {
  const frames = Math.max(0, Math.round(((b - a) * rate) / 1000));
  const out = [new Float32Array(frames), new Float32Array(frames)];
  const errors = new Set<string>();
  const jobs: Promise<void>[] = [];
  const main = placements(p);
  if (!isVideoMuted(p)) {
    main.forEach((pl, i) => {
      const end = pl.start + clipDuration(pl.clip);
      if (end <= a || pl.start >= b) return;
      const outgoing = i + 1 < main.length ? main[i + 1].clip.transition : 0;
      const env = { start: pl.start, end, volume: pl.clip.volume ?? 1, fadeIn: Math.max(pl.clip.transition, pl.clip.effects.fadeIn), fadeOut: Math.max(outgoing, pl.clip.effects.fadeOut) };
      jobs.push(mixClip(out, pl.clip, pl.start, env, a, b, readers, rate, errors));
    });
  }
  for (const l of layers(p)) {
    if (l.muted) continue;
    const end = l.start + clipDuration(l.clip);
    if (end <= a || l.start >= b) continue;
    const env = { start: l.start, end, volume: l.clip.volume ?? 1, fadeIn: l.clip.effects.fadeIn, fadeOut: l.clip.effects.fadeOut };
    jobs.push(mixClip(out, l.clip, l.start, env, a, b, readers, rate, errors));
  }
  if (!p.web?.mutedMusic) {
    for (const m of music(p)) {
      if (m.start >= p.duration) continue;
      const end = m.start + Math.min(musicDuration(m), p.duration - m.start);
      const from = Math.max(a, m.start), to = Math.min(b, end);
      if (to <= from) continue;
      const reader = readers.reader(m.path);
      if (!reader) continue;
      jobs.push((async () => {
        const at = Math.round(((from - a) * rate) / 1000);
        const n = Math.round(((to - a) * rate) / 1000) - at;
        if (n <= 0) return;
        try {
          const s0 = m.sourceStart + (from - m.start);
          const pcm = await reader.read(s0 / 1000, (s0 + (to - from)) / 1000, rate, n);
          addInto(out, pcm, at, { start: m.start, end, volume: m.volume, fadeIn: m.fadeIn ?? 0, fadeOut: m.fadeOut ?? 0 }, a, rate);
        } catch (e) { errors.add(`${m.path}: ${(e as Error).message}`); }
      })());
    }
  }
  await Promise.all(jobs);
  return { data: out, errors: [...errors] };
}

/**
 * Mix the output-time range [a, b) ms. With `applySpeed`, output time t shows timeline time t × project speed
 * (pitch preserved), like the exported file.
 */
export async function mixOutput(p: Project, readers: AudioReaders, a: number, b: number, applySpeed: boolean, rate = OUTPUT_RATE): Promise<{ data: Float32Array[]; errors: string[] }> {
  const s = applySpeed ? speed(p) : 1;
  const frames = Math.max(0, Math.round(((b - a) * rate) / 1000));
  if (s === 1) {
    const r = await mixTimeline(p, readers, a, b, rate);
    for (const ch of r.data) limit(ch);
    return r;
  }
  const r = await mixTimeline(p, readers, a * s, b * s, rate);
  const data = timeStretch(r.data, frames);
  for (const ch of data) limit(ch);
  return { data, errors: r.errors };
}

/** Gentle limiter: transparent below 0.9, soft knee above, never exceeds ±1. */
export function limit(ch: Float32Array) {
  for (let i = 0; i < ch.length; i++) {
    const x = ch[i], ax = Math.abs(x);
    if (ax > 0.9) ch[i] = Math.sign(x) * (0.9 + 0.1 * Math.tanh((ax - 0.9) / 0.1));
  }
}

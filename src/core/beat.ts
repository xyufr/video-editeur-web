// Port of SubtitleCore/BeatDetection.swift: onset envelope, autocorrelation tempo (60–200 BPM, weighted to
// 120) and dynamic-programming beat tracking (Ellis 2007), plus `cuttingToBeat`.
import { clipDuration, sourceTimeAtOffset } from './clipSpeed';
import { replacingClips } from './editing';
import { clipGap, clips, isVideoLocked } from './project';
import type { Project, VideoClip } from './types';
import { invalid } from './util';

export interface BeatAnalysis { bpm: number; beats: number[] }

const FRAME_RATE = 100;

export function analyzeBeats(samples: Float32Array, sampleRate: number): BeatAnalysis | undefined {
  if (!(sampleRate >= 4000 && Number.isFinite(sampleRate) && samples.length / sampleRate >= 2)) return undefined;
  const envelope = onsetEnvelope(samples, sampleRate);
  if (envelope.length < 200) return undefined;
  const period = tempoPeriod(envelope);
  if (period === undefined) return undefined;
  const frames = trackBeats(envelope, period);
  if (frames.length < 2) return undefined;
  const beats = frames.map((f) => Math.round((f / FRAME_RATE) * 1000) + 10);
  return { bpm: Math.round(((60 * FRAME_RATE) / period) * 10) / 10, beats };
}

export function onsetEnvelope(samples: Float32Array, sampleRate: number): Float64Array {
  const hop = Math.max(1, Math.round(sampleRate / FRAME_RATE)), window = hop * 2;
  const count = Math.max(0, Math.trunc((samples.length - window) / hop) + 1);
  if (count <= 1) return new Float64Array(0);
  const hops = count + 1;
  const eHop = new Float64Array(hops), dHop = new Float64Array(hops);
  for (let h = 0; h < hops; h++) {
    const start = h * hop, end = start + hop;
    let e = 0, d = 0, previous = samples[start];
    for (let i = start; i < end; i++) {
      const x = samples[i]; e += x * x;
      const diff = x - previous; d += diff * diff; previous = x;
    }
    eHop[h] = e; dHop[h] = d;
  }
  const inv = 1 / window;
  const full = new Float64Array(count), bright = new Float64Array(count);
  for (let f = 0; f < count; f++) {
    const mid = (f + 1) * hop;
    const seam = samples[mid] - samples[mid - 1];
    full[f] = Math.log(1e-10 + (eHop[f] + eHop[f + 1]) * inv);
    bright[f] = Math.log(1e-10 + (dHop[f] + dHop[f + 1] + seam * seam) * inv);
  }
  const onset = new Float64Array(count);
  for (let i = 1; i < count; i++) onset[i] = Math.max(0, full[i] - full[i - 1]) + Math.max(0, bright[i] - bright[i - 1]);
  const radius = 25;
  const prefix = new Float64Array(count + 1);
  for (let i = 0; i < count; i++) prefix[i + 1] = prefix[i] + onset[i];
  const result = new Float64Array(count);
  let peak = 0;
  for (let i = 0; i < count; i++) {
    const a = Math.max(0, i - radius), b = Math.min(count, i + radius + 1);
    result[i] = Math.max(0, onset[i] - (prefix[b] - prefix[a]) / (b - a));
    if (result[i] > peak) peak = result[i];
  }
  if (!(peak > 0)) return new Float64Array(0);
  for (let i = 0; i < count; i++) result[i] /= peak;
  return result;
}

export function tempoPeriod(envelope: Float64Array): number | undefined {
  const minLag = Math.trunc((60 * FRAME_RATE) / 200), maxLag = Math.trunc((60 * FRAME_RATE) / 60);
  if (!(envelope.length > maxLag * 2)) return undefined;
  let mean = 0;
  for (const v of envelope) mean += v;
  mean /= envelope.length;
  const n = envelope.length;
  const centered = new Float64Array(n);
  for (let i = 0; i < n; i++) centered[i] = envelope[i] - mean;
  const scores = new Float64Array(maxLag + 2);
  for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
    let sum = 0;
    for (let i = lag; i < n; i++) sum += centered[i] * centered[i - lag];
    scores[lag] = sum / (n - lag);
  }
  let bestLag = -1, bestScore = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = (60 * FRAME_RATE) / lag;
    const weight = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120), 2));
    const s = scores[lag] * weight;
    if (s > 0 && s > bestScore) { bestLag = lag; bestScore = s; }
  }
  if (bestLag < 0) return undefined;
  const a = scores[bestLag - 1], b = scores[bestLag], c = scores[bestLag + 1], den = a - 2 * b + c;
  const shift = den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den)) : 0;
  return bestLag + shift;
}

export function trackBeats(envelope: Float64Array, period: number, tightness = 100): number[] {
  const n = envelope.length;
  const score = Float64Array.from(envelope);
  const previous = new Int32Array(n).fill(-1);
  const low = Math.round(period / 2), high = Math.round(period * 2);
  const penalties = new Float64Array(Math.max(0, high - low + 1));
  for (let d = low; d <= high; d++) { const gap = Math.log(d / period); penalties[d - low] = tightness * gap * gap; }
  for (let t = 0; t < n; t++) {
    let bestScore = -Infinity, bestIndex = -1;
    const from = Math.max(0, t - high), to = t - low;
    for (let p = from; p <= to; p++) {
      const s = score[p] - penalties[t - p - low];
      if (s > bestScore) { bestScore = s; bestIndex = p; }
    }
    if (bestIndex >= 0 && bestScore > 0) { score[t] = envelope[t] + bestScore; previous[t] = bestIndex; }
  }
  const tailStart = Math.max(0, n - Math.round(period) - 1);
  if (tailStart >= n) return [];
  let t = tailStart;
  for (let i = tailStart; i < n; i++) if (score[i] > score[t]) t = i;
  const frames = [t];
  while (previous[t] >= 0) { t = previous[t]; frames.push(t); }
  return frames.reverse();
}

/** Every `every`-th beat (starting with the first) as a cut point. */
export function cutPoints(beats: number[], every: number): number[] {
  const sorted = [...new Set(beats.filter((b) => b >= 0))].sort((a, b) => a - b);
  return sorted.filter((_, i) => i % Math.max(1, every) === 0);
}

/** Shortens main-track clips so every cut lands on a cut point (absolute timeline ms). */
export function cuttingToBeat(p: Project, points: number[], maxPointsPerClip?: number, minimumLength = 200): { project: Project; aligned: number } {
  if (isVideoLocked(p)) throw invalid('视频轨道已锁定，请先解锁');
  const list = clips(p);
  if (list.length === 0) throw invalid('主视频轨道没有片段');
  const sorted = [...new Set(points)].sort((a, b) => a - b);
  if (sorted.length === 0) throw invalid('没有检测到节拍');
  const result: VideoClip[] = [];
  let aligned = 0;
  let cursor = clipGap(list[0]);
  list.forEach((original, i) => {
    const clip: VideoClip = { ...original, effects: { ...original.effects }, transition: 0 };
    if (i > 0) delete clip.timelineGap;
    const naturalEnd = cursor + clipDuration(clip);
    const first = sorted.findIndex((x) => x >= cursor + minimumLength);
    let candidates: number[] = [];
    if (first >= 0) for (let k = first; k < sorted.length && sorted[k] <= naturalEnd; k++) candidates.push(sorted[k]);
    if (maxPointsPerClip !== undefined && maxPointsPerClip > 0) candidates = candidates.slice(0, maxPointsPerClip);
    if (candidates.length) {
      clip.sourceEnd = sourceTimeAtOffset(clip, candidates[candidates.length - 1] - cursor);
      aligned++;
    }
    const d = clipDuration(clip);
    clip.effects.fadeIn = Math.min(clip.effects.fadeIn, d);
    clip.effects.fadeOut = Math.min(clip.effects.fadeOut, d - clip.effects.fadeIn);
    result.push(clip);
    cursor += d;
  });
  return { project: replacingClips(p, result), aligned };
}

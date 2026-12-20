// Port of SubtitleCore/ClipSpeed.swift: constant speed and speed ramps, source↔timeline time mapping.
import type { SpeedPoint, SpeedSegment, VideoClip } from './types';
import { round } from './util';

export const SPEED_RANGE = { min: 0.1, max: 10 } as const;

export type SpeedRampPreset = 'montage' | 'hero' | 'bulletTime' | 'jumpCut' | 'flashIn' | 'flashOut';
export const SPEED_RAMP_PRESETS: readonly SpeedRampPreset[] = ['montage', 'hero', 'bulletTime', 'jumpCut', 'flashIn', 'flashOut'];
export const SPEED_RAMP_TITLE_KEYS: Record<SpeedRampPreset, string> = {
  montage: '蒙太奇', hero: '英雄时刻', bulletTime: '子弹时间', jumpCut: '跳接', flashIn: '闪进', flashOut: '闪出',
};

const SHAPES: Record<SpeedRampPreset, [number, number][]> = {
  montage: [[0, 2], [0.3, 2], [0.42, 0.5], [0.58, 0.5], [0.7, 2], [1, 2]],
  hero: [[0, 1.5], [0.35, 1.5], [0.45, 0.25], [0.65, 0.25], [0.75, 1.5], [1, 1.5]],
  bulletTime: [[0, 1], [0.3, 1], [0.4, 0.2], [0.8, 0.2], [0.9, 1], [1, 1]],
  jumpCut: [[0, 1], [0.3, 1], [0.32, 4], [0.68, 4], [0.7, 1], [1, 1]],
  flashIn: [[0, 5], [0.3, 1], [1, 1]],
  flashOut: [[0, 1], [0.7, 1], [1, 5]],
};

export function presetPoints(preset: SpeedRampPreset, sourceStart: number, sourceEnd: number, scale = 1): SpeedPoint[] {
  const length = sourceEnd - sourceStart;
  return SHAPES[preset].map(([p, s]) => ({
    time: sourceStart + round(p * length),
    speed: Math.min(SPEED_RANGE.max, Math.max(SPEED_RANGE.min, s * scale)),
  }));
}

/** Source milliseconds per ramp segment: 40 ms for short files, up to 200 ms for long ones. */
export function rampStep(length: number): number {
  return Math.max(40, Math.min(200, Math.trunc((length + 399) / 400)));
}

interface CurveEntry {
  segments: SpeedSegment[];
  timelineStarts: number[];
  totalDuration: number;
}

const curveCache = new Map<string, CurveEntry>();

function curveKey(clip: VideoClip, ramp: SpeedPoint[]): string {
  let key = `${clip.sourceDuration}|${clip.sourceStart}|${clip.sourceEnd}`;
  for (const p of ramp) key += `|${p.time}:${p.speed}`;
  return key;
}

function buildCurve(clip: VideoClip, ramp: SpeedPoint[]): CurveEntry {
  const sourceStart = clip.sourceStart, sourceEnd = clip.sourceEnd;
  if (sourceEnd <= sourceStart) return { segments: [], timelineStarts: [], totalDuration: 0 };
  const step = rampStep(Math.max(clip.sourceDuration, sourceEnd));
  const next = (t: number) => Math.min(sourceEnd, (Math.trunc(t / step) + 1) * step);
  const first = ramp[0], last = ramp[ramp.length - 1];
  let rampIndex = 1;
  const speedAt = (t: number): number => {
    if (t <= first.time) return first.speed;
    if (t >= last.time) return last.speed;
    while (rampIndex < ramp.length - 1 && ramp[rampIndex].time <= t) rampIndex++;
    const a = ramp[rampIndex - 1], b = ramp[rampIndex];
    if (b.time <= a.time) return b.speed;
    return a.speed + ((b.speed - a.speed) * (t - a.time)) / (b.time - a.time);
  };
  const segments: SpeedSegment[] = [];
  const timelineStarts: number[] = [];
  let total = 0;
  let a = sourceStart;
  while (a < sourceEnd) {
    let b = next(a);
    const s = round(speedAt(Math.trunc((a + b) / 2)) * 1000) / 1000;
    while (b < sourceEnd && round(speedAt(Math.trunc((b + next(b)) / 2)) * 1000) / 1000 === s) b = next(b);
    const dur = Math.max(1, round((b - a) / s));
    segments.push({ sourceStart: a, sourceEnd: b, speed: s, duration: dur });
    timelineStarts.push(total);
    total += dur;
    a = b;
  }
  return { segments, timelineStarts, totalDuration: total };
}

function curve(clip: VideoClip, ramp: SpeedPoint[]): CurveEntry {
  const key = curveKey(clip, ramp);
  const hit = curveCache.get(key);
  if (hit) return hit;
  const computed = buildCurve(clip, ramp);
  if (curveCache.size >= 256) curveCache.clear();
  curveCache.set(key, computed);
  return computed;
}

export const sourceLength = (c: VideoClip) => c.sourceEnd - c.sourceStart;
export const hasSpeedChange = (c: VideoClip) => c.speedRamp !== undefined || (c.speed ?? 1) !== 1;
export const playbackSpeed = (c: VideoClip) => c.speed ?? 1;

/** Length on the timeline: the source range played at the clip's speed. */
export function clipDuration(c: VideoClip): number {
  if (c.sourceEnd <= c.sourceStart) return 0;
  if (c.speedRamp && c.speedRamp.length > 0) return curve(c, c.speedRamp).totalDuration;
  if (c.speed !== undefined && c.speed !== 1) return Math.max(1, round((c.sourceEnd - c.sourceStart) / c.speed));
  return c.sourceEnd - c.sourceStart;
}

export function speedAtSource(c: VideoClip, t: number): number {
  const ramp = c.speedRamp;
  if (!ramp || ramp.length === 0) return playbackSpeed(c);
  const first = ramp[0], last = ramp[ramp.length - 1];
  if (t <= first.time) return first.speed;
  if (t >= last.time) return last.speed;
  const j = ramp.findIndex((p) => p.time > t);
  const a = ramp[j - 1], b = ramp[j];
  if (b.time <= a.time) return b.speed;
  return a.speed + ((b.speed - a.speed) * (t - a.time)) / (b.time - a.time);
}

export function speedSegments(c: VideoClip): SpeedSegment[] {
  if (c.sourceEnd <= c.sourceStart) return [];
  if (c.speedRamp && c.speedRamp.length > 0) return curve(c, c.speedRamp).segments;
  const s = playbackSpeed(c);
  return [{ sourceStart: c.sourceStart, sourceEnd: c.sourceEnd, speed: s, duration: Math.max(1, round((c.sourceEnd - c.sourceStart) / s)) }];
}

/** Source time shown `offset` ms after the clip starts on the timeline (forward playback). */
export function sourceTimeAtOffset(c: VideoClip, offset: number): number {
  if (!hasSpeedChange(c)) return c.sourceStart + offset;
  if (c.sourceEnd <= c.sourceStart) return c.sourceEnd;
  const ramp = c.speedRamp;
  if (!ramp || ramp.length === 0) {
    const dur = Math.max(1, round((c.sourceEnd - c.sourceStart) / playbackSpeed(c)));
    if (offset >= dur) return c.sourceEnd;
    const inside = (Math.max(0, offset) * (c.sourceEnd - c.sourceStart)) / dur;
    return Math.min(c.sourceEnd, c.sourceStart + round(inside));
  }
  const entry = curve(c, ramp);
  const { segments, timelineStarts: starts } = entry;
  if (segments.length === 0 || offset >= entry.totalDuration) return c.sourceEnd;
  const clamped = Math.max(0, offset);
  let lo = 0, hi = segments.length - 1;
  while (lo < hi) {
    const mid = Math.trunc((lo + hi + 1) / 2);
    if (starts[mid] <= clamped) lo = mid; else hi = mid - 1;
  }
  const s = segments[lo], elapsed = starts[lo];
  const inside = (Math.max(0, offset - elapsed) * (s.sourceEnd - s.sourceStart)) / s.duration;
  return Math.min(s.sourceEnd, s.sourceStart + round(inside));
}

/** Timeline offset (from the clip start) where source time `t` is shown. */
export function timelineOffsetOfSource(c: VideoClip, t: number): number {
  if (!hasSpeedChange(c)) return t - c.sourceStart;
  if (t <= c.sourceStart) return 0;
  if (c.sourceEnd <= c.sourceStart) return 0;
  const ramp = c.speedRamp;
  if (!ramp || ramp.length === 0) {
    const dur = Math.max(1, round((c.sourceEnd - c.sourceStart) / playbackSpeed(c)));
    if (t >= c.sourceEnd) return dur;
    return round(((t - c.sourceStart) * dur) / (c.sourceEnd - c.sourceStart));
  }
  const entry = curve(c, ramp);
  const { segments, timelineStarts: starts } = entry;
  if (segments.length === 0) return 0;
  if (t >= c.sourceEnd) return entry.totalDuration;
  let lo = 0, hi = segments.length - 1;
  while (lo < hi) {
    const mid = Math.trunc((lo + hi) / 2);
    if (segments[mid].sourceEnd > t) hi = mid; else lo = mid + 1;
  }
  const s = segments[lo];
  return starts[lo] + round(((t - s.sourceStart) * s.duration) / (s.sourceEnd - s.sourceStart));
}

/**
 * Source time displayed at `offset`, honouring the web `reverse` flag. Fractional milliseconds are kept for
 * frame-accurate decoding (export uses exact rational frame times).
 */
export function displaySourceTime(c: VideoClip, offset: number): number {
  const forward = sourceTimeAtOffset(c, offset);
  return c.reverse ? c.sourceStart + c.sourceEnd - forward : forward;
}

export function isSpeedValid(c: VideoClip): boolean {
  if (c.speed !== undefined && !(Number.isFinite(c.speed) && c.speed >= SPEED_RANGE.min && c.speed <= SPEED_RANGE.max)) return false;
  const ramp = c.speedRamp;
  if (!ramp) return true;
  if (c.speed !== undefined || ramp.length < 2 || ramp.length > 64) return false;
  for (const p of ramp) {
    if (!Number.isFinite(p.speed) || p.speed < SPEED_RANGE.min || p.speed > SPEED_RANGE.max || p.time < 0 || p.time > c.sourceDuration) return false;
  }
  for (let i = 1; i < ramp.length; i++) if (!(ramp[i - 1].time < ramp[i].time)) return false;
  return true;
}

/** Moves the left edge by `delta` timeline ms (positive trims, negative extends), keeping speed. */
export function movingStart(c: VideoClip, delta: number): [VideoClip, number] {
  const dur = clipDuration(c);
  const target = delta >= 0
    ? sourceTimeAtOffset(c, Math.min(delta, dur - 1))
    : c.sourceStart + round(delta * speedAtSource(c, c.sourceStart));
  const next = { ...c, sourceStart: Math.max(0, Math.min(c.sourceEnd - 1, target)) };
  return [next, dur - clipDuration(next)];
}

/** Moves the right edge by `delta` timeline ms (positive extends, negative trims), keeping speed. */
export function movingEnd(c: VideoClip, delta: number): VideoClip {
  const dur = clipDuration(c);
  const target = delta <= 0
    ? sourceTimeAtOffset(c, Math.max(1, dur + delta))
    : c.sourceEnd + round(delta * speedAtSource(c, c.sourceEnd));
  return { ...c, sourceEnd: Math.min(c.sourceDuration, Math.max(c.sourceStart + 1, target)) };
}

function clampFades(c: VideoClip): VideoClip {
  const d = clipDuration(c);
  const fadeIn = Math.min(c.effects.fadeIn, d);
  return { ...c, effects: { ...c.effects, fadeIn, fadeOut: Math.min(c.effects.fadeOut, d - fadeIn) } };
}

export function withSpeed(c: VideoClip, value: number): VideoClip {
  const next: VideoClip = { ...c };
  delete next.speedRamp;
  if (Math.abs(value - 1) < 0.0005) delete next.speed; else next.speed = value;
  return clampFades(next);
}

export function withRamp(c: VideoClip, points: SpeedPoint[] | undefined): VideoClip {
  const next: VideoClip = { ...c };
  delete next.speed;
  if (points) next.speedRamp = points; else delete next.speedRamp;
  return clampFades(next);
}

// Port of SubtitleCore/SplitScreen.swift: canvas shapes, split layouts, last-frame hold and dividers.
import { clipDuration, movingEnd } from './clipSpeed';
import { replacingClips } from './editing';
import { replacingLayers } from './layers';
import type { Size } from './geometry';
import { even } from './geometry';
import {
  allClips, clipGap, clips, isVideoHidden, isVideoLocked, layerLocked, layerTrackId, layers, newLayer, placementEnd, placements,
  renderPlacements,
} from './project';
import type { CanvasAspect, ClipPlacement, Project, VideoClip, VideoFrameRect } from './types';
import { invalid } from './util';
import { validate } from './validate';

export type SplitLayout = 'row' | 'column' | 'grid';

export function layoutSupports(layout: SplitLayout, count: number): boolean {
  return layout === 'grid' ? count === 4 : count >= 1 && count <= 4;
}

export function layoutCells(layout: SplitLayout, count: number): VideoFrameRect[] {
  if (!layoutSupports(layout, count)) return [];
  const share = 1 / count;
  switch (layout) {
    case 'row': return Array.from({ length: count }, (_, i) => ({ x: i * share, y: 0, width: share, height: 1 }));
    case 'column': return Array.from({ length: count }, (_, i) => ({ x: 0, y: 1 - (i + 1) * share, width: 1, height: share }));
    case 'grid': return [[0, 0.5], [0.5, 0.5], [0, 0], [0.5, 0]].map(([x, y]) => ({ x, y, width: 0.5, height: 0.5 }));
  }
}

export function fittedCells(layout: SplitLayout, aspects: number[]): { cells: VideoFrameRect[]; canvasRatio: number } | undefined {
  if (!layoutSupports(layout, aspects.length) || !aspects.every((a) => Number.isFinite(a) && a > 0.05 && a < 20)) return undefined;
  switch (layout) {
    case 'column': {
      const heights = aspects.map((a) => 1 / a), total = heights.reduce((s, h) => s + h, 0);
      let top = 1;
      const cells = heights.map((h) => { const share = h / total; top -= share; return { x: 0, y: Math.max(0, top), width: 1, height: share }; });
      return { cells, canvasRatio: 1 / total };
    }
    case 'row': {
      const total = aspects.reduce((s, a) => s + a, 0);
      let left = 0;
      const cells = aspects.map((a) => { const share = a / total; const cell = { x: left, y: 0, width: share, height: 1 }; left += share; return cell; });
      return { cells, canvasRatio: total };
    }
    case 'grid':
      return { cells: layoutCells('grid', 4), canvasRatio: aspects.reduce((s, a) => s + a, 0) / aspects.length };
  }
}

/** Output size for a canvas shape; keeps the largest source's long edge and even dimensions. */
export function canvasSize(aspect: CanvasAspect, source: Size, ratio?: number): Size {
  const long = Math.max(source.width, source.height);
  switch (aspect) {
    case 'fitVideos': {
      const r = ratio ?? source.width / Math.max(1, source.height);
      return r >= 1 ? { width: even(long), height: even(long / r) } : { width: even(long * r), height: even(long) };
    }
    case 'source': return { width: even(source.width), height: even(source.height) };
    case 'portrait': return { width: even((long * 9) / 16), height: even(long) };
    case 'landscape': return { width: even(long), height: even((long * 9) / 16) };
    case 'square': return { width: even(long), height: even(long) };
  }
}

export const projectCanvas = (p: Project): CanvasAspect => p.canvasAspect ?? 'source';

export function settingCanvas(p: Project, canvas: CanvasAspect, ratio?: number): Project {
  const next = { ...p };
  if (canvas === 'source') delete next.canvasAspect; else next.canvasAspect = canvas;
  if (canvas === 'fitVideos' && ratio !== undefined) next.canvasRatio = ratio; else delete next.canvasRatio;
  return next;
}

export function addingSplitScreen(p: Project, videos: VideoClip[], layout: SplitLayout, canvas: CanvasAspect, time: number, aspects?: number[]): Project {
  const fitted = canvas === 'fitVideos' && aspects ? fittedCells(layout, aspects) : undefined;
  if (canvas === 'fitVideos' && !fitted) throw invalid('无法读取视频比例，请选择其他画布');
  const cells = fitted?.cells ?? layoutCells(layout, videos.length);
  if (cells.length === 0 || cells.length !== videos.length || !(time >= 0 && time < 1e9)) throw invalid('分屏需要 1–4 个视频；2×2 需要 4 个');
  const framed = videos.map((v, i) => { const c: VideoClip = { ...v, frame: cells[i], transition: 0 }; delete c.timelineGap; return c; });
  let next = p;
  let start = time;
  if (clips(p).length === 0) {
    next = replacingClips(next, [framed.shift()!]);
    start = 0;
  }
  const added = framed.map((clip) => { const l = newLayer(clip, start); l.trackID = clip.id; return l; });
  next = settingCanvas(next, canvas, fitted?.canvasRatio);
  return replacingLayers(next, [...added, ...layers(next)]);
}

/** A split-screen cell that is the last clip on its track holds its final frame until the project ends. */
export function visibleEnd(p: Project, pl: ClipPlacement): number {
  const end = placementEnd(pl);
  if (!pl.clip.frame) return end;
  const layer = layers(p).find((l) => l.clip.id === pl.clip.id);
  const siblings: [string, number][] = layer
    ? layers(p).filter((l) => layerTrackId(l) === layerTrackId(layer)).map((l) => [l.clip.id, l.start])
    : placements(p).map((x) => [x.clip.id, x.start]);
  return siblings.some(([id, s]) => id !== pl.clip.id && s >= end) ? end : Math.max(end, p.duration);
}

function framedClips(p: Project, time: number): [string, VideoFrameRect][] {
  return renderPlacements(p).flatMap((pl) => {
    if (!pl.clip.frame || !(pl.start <= time && time < visibleEnd(p, pl))) return [];
    const hidden = layers(p).find((l) => l.clip.id === pl.clip.id)?.hidden ?? isVideoHidden(p);
    return hidden ? [] : [[pl.clip.id, pl.clip.frame] as [string, VideoFrameRect]];
  });
}

export interface SplitDivider { vertical: boolean; position: number; from: number; to: number; before: string[]; after: string[] }

export function splitDividers(p: Project, time: number): SplitDivider[] {
  const cells = framedClips(p, time);
  const eps = 1e-4;
  const result: SplitDivider[] = [];
  for (const vertical of [true, false]) {
    const low = (f: VideoFrameRect) => (vertical ? f.x : f.y);
    const high = (f: VideoFrameRect) => (vertical ? f.x + f.width : f.y + f.height);
    const spanLow = (f: VideoFrameRect) => (vertical ? f.y : f.x);
    const spanHigh = (f: VideoFrameRect) => (vertical ? f.y + f.height : f.x + f.width);
    const lines: number[] = [];
    for (const [, f] of cells) if (high(f) < 1 - eps && !lines.some((l) => Math.abs(l - high(f)) < eps)) lines.push(high(f));
    for (const line of lines.sort((a, b) => a - b)) {
      const before = cells.filter(([, f]) => Math.abs(high(f) - line) < eps), after = cells.filter(([, f]) => Math.abs(low(f) - line) < eps);
      const overlaps = before.some(([, b]) => after.some(([, a]) => Math.min(spanHigh(a), spanHigh(b)) - Math.max(spanLow(a), spanLow(b)) > eps));
      if (!overlaps) continue;
      const all = [...before, ...after];
      result.push({
        vertical, position: line,
        from: Math.min(...all.map(([, f]) => spanLow(f))), to: Math.max(...all.map(([, f]) => spanHigh(f))),
        before: before.map(([id]) => id), after: after.map(([id]) => id),
      });
    }
  }
  return result;
}

export function movingSplitDivider(p: Project, divider: SplitDivider, position: number): Project {
  const byId = new Map(allClips(p).map((c) => [c.id, c]));
  const v = divider.vertical;
  const before = divider.before.flatMap((id) => (byId.get(id)?.frame ? [byId.get(id)!.frame!] : []));
  const after = divider.after.flatMap((id) => (byId.get(id)?.frame ? [byId.get(id)!.frame!] : []));
  if (before.length === 0 || after.length === 0 || !Number.isFinite(position)) throw invalid('分屏画面位置无效');
  const minimum = Math.max(...before.map((f) => (v ? f.x : f.y))) + 0.05;
  const maximum = Math.min(...after.map((f) => (v ? f.x + f.width : f.y + f.height))) - 0.05;
  if (!(minimum <= maximum)) return p;
  const target = Math.min(maximum, Math.max(minimum, position));
  const moved = (f: VideoFrameRect, isBefore: boolean): VideoFrameRect => {
    const g = { ...f };
    if (v) { if (isBefore) g.width = target - f.x; else { g.width = f.x + f.width - target; g.x = target; } }
    else if (isBefore) g.height = target - f.y; else { g.height = f.y + f.height - target; g.y = target; }
    return g;
  };
  const trackOf = (id: string) => { const l = layers(p).find((x) => x.clip.id === id); return l ? layerTrackId(l) : undefined; };
  const changes: { track?: string; old: VideoFrameRect; next: VideoFrameRect }[] = [];
  for (const [ids, isBefore] of [[divider.before, true], [divider.after, false]] as const) {
    for (const id of ids) { const f = byId.get(id)?.frame; if (f) changes.push({ track: trackOf(id), old: f, next: moved(f, isBefore) }); }
  }
  const same = (a: VideoFrameRect, b: VideoFrameRect) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
  const updated = (clip: VideoClip, track?: string): VideoClip => {
    const f = clip.frame;
    const change = f ? changes.find((c) => c.track === track && same(c.old, f)) : undefined;
    return change ? { ...clip, frame: change.next } : clip;
  };
  const next: Project = {
    ...p,
    videoClips: clips(p).map((c) => updated(c)),
    videoLayers: layers(p).map((l) => ({ ...l, clip: updated(l.clip, layerTrackId(l)) })),
  };
  validate(next);
  return next;
}

export function splitGroup(p: Project, id: string): { track?: string; clip: string; start: number; end: number }[] {
  const anchor = renderPlacements(p).find((x) => x.clip.id === id);
  if (!anchor || !anchor.clip.frame) return [];
  const trackOf = new Map(layers(p).map((l) => [l.clip.id, layerTrackId(l)]));
  const tails = new Map<string, { clip: string; start: number; end: number; track?: string }>();
  for (const pl of renderPlacements(p)) {
    if (!pl.clip.frame || !(pl.start < placementEnd(anchor) && anchor.start < placementEnd(pl))) continue;
    const track = trackOf.get(pl.clip.id);
    const key = track ?? '__main__';
    const current = tails.get(key);
    if (current && current.end >= placementEnd(pl)) continue;
    tails.set(key, { clip: pl.clip.id, start: pl.start, end: placementEnd(pl), track });
  }
  return [...tails.values()].sort((a, b) => a.end - b.end);
}

export function endingTogether(p: Project, id: string): Project {
  const group = splitGroup(p, id);
  if (group.length <= 1) throw invalid('请先选中分屏中的一个视频');
  const target = Math.min(...group.map((g) => g.end));
  const mainClips = clips(p).map((c) => ({ ...c, effects: { ...c.effects } }));
  const layerValues = layers(p).map((l) => ({ ...l }));
  for (const member of group) {
    if (!(member.end > target)) continue;
    if (!(target - member.start >= 100)) throw invalid('视频开始得太晚，无法与最短的视频同时结束');
    const cut = member.end - target;
    const li = layerValues.findIndex((l) => l.clip.id === member.clip);
    if (li >= 0) {
      if (layerLocked(layerValues[li])) throw invalid('视频轨道已锁定，请先解锁');
      const c = movingEnd(layerValues[li].clip, -cut);
      c.effects = { ...c.effects, fadeOut: Math.min(c.effects.fadeOut, clipDuration(c) - c.effects.fadeIn) };
      layerValues[li] = { ...layerValues[li], clip: c };
    } else {
      const i = mainClips.findIndex((c) => c.id === member.clip);
      if (i < 0) continue;
      if (isVideoLocked(p)) throw invalid('视频轨道已锁定，请先解锁');
      const before = clipDuration(mainClips[i]);
      const c = movingEnd(mainClips[i], -cut);
      c.effects = { ...c.effects, fadeOut: Math.min(c.effects.fadeOut, clipDuration(c) - c.effects.fadeIn) };
      mainClips[i] = c;
      if (i + 1 < mainClips.length) mainClips[i + 1] = { ...mainClips[i + 1], timelineGap: clipGap(mainClips[i + 1]) + before - clipDuration(c) };
    }
  }
  let next = p;
  if (JSON.stringify(mainClips) !== JSON.stringify(clips(p))) next = replacingClips(next, mainClips);
  return replacingLayers(next, layerValues);
}


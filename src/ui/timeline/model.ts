// Timeline layout model: rows, items and edit previews. Pure functions so the canvas view stays thin.
import { clipDuration, movingEnd, movingStart } from '../../core/clipSpeed';
import { movingMainClip, replacingClips } from '../../core/editing';
import { replacingLayer, transferringClip, type TrackDestination } from '../../core/layers';
import { replacingMusic } from '../../core/music';
import {
  allowedRange, clips, isCueLocked, isLanguageLocked, isVideoLocked, languageVisible, layerLocked, layerTrackId, layerTracks, layers, music,
  musicDuration, placements, trackHidden, trackLocked, tracks,
} from '../../core/project';
import type { BackgroundMusic, Cue, Language, Project, VideoClip, VideoLayer } from '../../core/types';
import { validate } from '../../core/validate';

export type Row =
  | { kind: 'sub'; key: string; language: Language; trackID?: string; label: string; height: number; locked: boolean; hidden: boolean }
  | { kind: 'layer'; key: string; trackId: string; label: string; height: number; locked: boolean; hidden: boolean; muted: boolean }
  | { kind: 'main'; key: string; label: string; height: number; locked: boolean; hidden: boolean; muted: boolean }
  | { kind: 'music'; key: string; lane: number; label: string; height: number; locked: boolean; hidden: boolean; muted: boolean }
  /** Empty target under the main track: media dropped here becomes a new video track. */
  | { kind: 'drop'; key: string; label: string; height: number; locked: false; hidden: false };

export type Item =
  | { kind: 'cue'; id: string; start: number; end: number; cue: Cue; locked: boolean }
  | { kind: 'clip'; id: string; start: number; end: number; clip: VideoClip; layer?: VideoLayer; index: number; locked: boolean }
  | { kind: 'music'; id: string; start: number; end: number; music: BackgroundMusic; locked: boolean };

export const RULER_H = 26;
/** drag-and-drop type for a media library item (its id) dragged onto the timeline. */
export const MEDIA_DRAG_TYPE = 'application/x-vew-media';
const SUB_H = 30, LAYER_H = 52, MAIN_H = 68, MUSIC_H = 44, DROP_H = 40;
const LANG_LABEL: Record<Language, string> = { fr: 'FR', zh: '中文', en: 'EN' };

/** Subtitle language rows: only languages that have subtitles, so an empty project shows no FR / 中文 rows. */
export function subtitleRowLanguages(p: Project): Language[] {
  const langs: Language[] = ['fr', 'zh', 'en'];
  return langs.filter((l) => p.cues.some((c) => c.language === l && !c.trackID));
}

/** Music items with their display lane (stored lane, bumped down when items would overlap). */
export function musicLanes(p: Project): Map<string, number> {
  const lanes: [number, number][][] = [];
  const out = new Map<string, number>();
  for (const m of music(p)) {
    const end = m.start + musicDuration(m);
    let lane = Math.max(0, m.lane ?? 0);
    while ((lanes[lane] ?? []).some(([a, b]) => m.start < b && a < end)) lane++;
    (lanes[lane] ??= []).push([m.start, end]);
    out.set(m.id, lane);
  }
  return out;
}

export function buildRows(p: Project, labels: { main: string; music: string; layer: (n: number) => string }): Row[] {
  const rows: Row[] = [];
  for (const t of tracks(p)) rows.push({ kind: 'sub', key: `t:${t.id}`, language: 'fr', trackID: t.id, label: t.name, height: SUB_H, locked: trackLocked(t), hidden: trackHidden(t) });
  for (const l of subtitleRowLanguages(p)) rows.push({ kind: 'sub', key: `l:${l}`, language: l, label: LANG_LABEL[l], height: SUB_H, locked: isLanguageLocked(p, l), hidden: !languageVisible(p, l) });
  const lt = layerTracks(p);
  lt.forEach((track, i) => {
    const first = track[0];
    rows.push({ kind: 'layer', key: `v:${layerTrackId(first)}`, trackId: layerTrackId(first), label: labels.layer(lt.length - i + 1), height: LAYER_H, locked: layerLocked(first), hidden: first.hidden, muted: first.muted });
  });
  if (clips(p).length || !p.web?.hideEmptyMainTrack) rows.push({ kind: 'main', key: 'main', label: labels.main, height: MAIN_H, locked: isVideoLocked(p), hidden: p.hideVideoTrack ?? false, muted: p.muteVideoAudio ?? false });
  rows.push({ kind: 'drop', key: 'drop', label: '', height: DROP_H, locked: false, hidden: false });
  const lanes = musicLanes(p);
  const laneCount = Math.max(music(p).length ? 1 : 0, ...[...lanes.values()].map((l) => l + 1));
  for (let i = 0; i < laneCount; i++) rows.push({ kind: 'music', key: `m:${i}`, lane: i, label: `${labels.music}${laneCount > 1 ? ` ${i + 1}` : ''}`, height: MUSIC_H, locked: p.web?.lockedMusic ?? false, hidden: false, muted: p.web?.mutedMusic ?? false });
  return rows;
}

export function rowItems(p: Project, row: Row): Item[] {
  switch (row.kind) {
    case 'sub':
      return p.cues.filter((c) => (row.trackID ? c.trackID === row.trackID : !c.trackID && c.language === row.language))
        .map((cue) => ({ kind: 'cue', id: cue.id, start: cue.start, end: cue.end, cue, locked: isCueLocked(p, cue) }));
    case 'main':
      return placements(p).map((pl, index) => ({ kind: 'clip', id: pl.clip.id, start: pl.start, end: pl.start + clipDuration(pl.clip), clip: pl.clip, index, locked: isVideoLocked(p) }));
    case 'layer':
      return layers(p).filter((l) => layerTrackId(l) === row.trackId)
        .map((l, index) => ({ kind: 'clip', id: l.clip.id, start: l.start, end: l.start + clipDuration(l.clip), clip: l.clip, layer: l, index, locked: layerLocked(l) }));
    case 'music': {
      const lanes = musicLanes(p);
      return music(p).filter((m) => lanes.get(m.id) === row.lane)
        .map((m) => ({ kind: 'music', id: m.id, start: m.start, end: m.start + musicDuration(m), music: m, locked: p.web?.lockedMusic ?? false }));
    }
    case 'drop':
      return [];
  }
}

// ---------------------------------------------------------------- edit previews

export type DragMode = 'move' | 'trim-start' | 'trim-end';

/** The project after dragging `item` by `delta` ms (and to another lane for music). Throws when invalid. */
/** `destination` is the track under the pointer for a clip move; undefined keeps the clip on its own track. */
export function dragPreview(p: Project, item: Item, mode: DragMode, delta: number, targetLane?: number, mainDropTime?: number, destination?: TrackDestination): Project {
  const d = Math.round(delta);
  if (item.kind === 'cue') {
    const [lo, hi] = allowedRange(p, item.cue);
    let { start, end } = item.cue;
    if (mode === 'move') { const len = end - start; start = Math.max(lo, Math.min(hi - len, start + d)); end = start + len; }
    else if (mode === 'trim-start') start = Math.max(lo, Math.min(end - 100, start + d));
    else end = Math.min(hi, Math.max(start + 100, end + d));
    const next = { ...p, cues: p.cues.map((c) => (c.id === item.id ? { ...c, start, end } : c)) };
    validate(next);
    return next;
  }
  if (item.kind === 'music') {
    const m = item.music;
    let next: BackgroundMusic = { ...m };
    if (mode === 'move') { next.start = Math.max(0, m.start + d); if (targetLane !== undefined) next.lane = targetLane; }
    else if (mode === 'trim-start') {
      const dd = Math.max(-m.sourceStart, -m.start, Math.min(d, musicDuration(m) - 100));
      next = { ...next, start: m.start + dd, sourceStart: m.sourceStart + dd };
    } else next.sourceEnd = Math.min(m.sourceDuration, Math.max(m.sourceStart + 100, m.sourceEnd + d));
    return replacingMusic(p, music(p).map((x) => (x.id === m.id ? next : x)));
  }
  // clips
  if (mode === 'move' && destination) {
    const own = item.layer ? destination.kind === 'track' && destination.id === layerTrackId(item.layer) : destination.kind === 'main';
    if (!own) return transferringClip(p, item.id, destination, Math.max(0, item.start + d)); // to another track
  }
  if (item.layer) {
    const l = item.layer;
    if (mode === 'move') return replacingLayer(p, { ...l, start: Math.max(0, l.start + d) });
    if (mode === 'trim-start') {
      const [clip, shift] = movingStart(l.clip, Math.max(d, -l.start * 10));
      const start = l.start + shift;
      if (start < 0) throw new Error('range');
      return replacingLayer(p, { ...l, clip, start });
    }
    return replacingLayer(p, { ...l, clip: movingEnd(l.clip, d) });
  }
  const list = clips(p).slice();
  const i = list.findIndex((c) => c.id === item.id);
  if (mode === 'trim-start') { list[i] = movingStart(list[i], d)[0]; return replacingClips(p, list); }
  if (mode === 'trim-end') { list[i] = movingEnd(list[i], d); return replacingClips(p, list); }
  // Move along the main track to the drop time, leaving a gap; where it would overlap a clip, reorder instead.
  try { return movingMainClip(p, item.id, Math.max(0, item.start + d)); } catch { /* overlap: reorder below */ }
  const at = mainDropTime ?? item.start + d;
  const others = placements(p).filter((x) => x.clip.id !== item.id);
  let index = others.findIndex((x) => at < x.start + clipDuration(x.clip) / 2);
  if (index < 0) index = others.length;
  const moved = { ...list[i], transition: 0 };
  delete moved.timelineGap;
  const reordered = others.map((x) => x.clip);
  reordered.splice(index, 0, moved);
  if (reordered.length) reordered[0] = { ...reordered[0], transition: 0 };
  if (reordered.every((c, k) => c.id === list[k].id)) return p;
  return replacingClips(p, reordered);
}

export function snapPoints(p: Project, playhead: number, exclude: string, extra: number[] = []): number[] {
  const pts = new Set<number>([0, playhead, p.duration, ...extra]);
  for (const pl of placements(p)) if (pl.clip.id !== exclude) { pts.add(pl.start); pts.add(pl.start + clipDuration(pl.clip)); }
  for (const l of layers(p)) if (l.clip.id !== exclude) { pts.add(l.start); pts.add(l.start + clipDuration(l.clip)); }
  for (const m of music(p)) if (m.id !== exclude) { pts.add(m.start); pts.add(m.start + musicDuration(m)); }
  for (const c of p.cues) if (c.id !== exclude) { pts.add(c.start); pts.add(c.end); }
  return [...pts];
}

export interface IndexedItems {
  items: Item[];
  /** Monotonically non-decreasing prefix max of `item.end`, so binary search never drops overlapping long items. */
  maxEnd: number[];
}

export function indexRowItems(raw: Item[]): IndexedItems {
  const items = raw.length > 1 ? raw.slice().sort((a, b) => a.start - b.start) : raw;
  const maxEnd = new Array<number>(items.length);
  let hi = -Infinity;
  for (let i = 0; i < items.length; i++) {
    if (items[i].end > hi) hi = items[i].end;
    maxEnd[i] = hi;
  }
  return { items, maxEnd };
}

/** Exact O(log n + k) slice containing every item overlapping [visibleStart, visibleEnd], including overlapping long items. */
export function visibleSlice(indexed: IndexedItems, visibleStart: number, visibleEnd: number): Item[] {
  const { items, maxEnd } = indexed;
  if (items.length <= 32) return items;
  // First index with start > visibleEnd
  let lo = 0, hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (items[mid].start <= visibleEnd) lo = mid + 1;
    else hi = mid;
  }
  const endIdx = lo;
  // First index whose prefix maxEnd >= visibleStart (no item before lo2 can reach visibleStart)
  let lo2 = 0, hi2 = endIdx;
  while (lo2 < hi2) {
    const mid = (lo2 + hi2) >>> 1;
    if (maxEnd[mid] < visibleStart) lo2 = mid + 1;
    else hi2 = mid;
  }
  return items.slice(lo2, endIdx);
}

// Port of SubtitleCore/VideoLayers.swift: additional video tracks with absolute-time clips.
import { clipDuration, sourceTimeAtOffset } from './clipSpeed';
import { movingMainClip } from './editing';
import {
  allClips, clipGap, clips, isVideoHidden, isVideoLocked, isVideoMuted, layerEnd, layerLocked, layerTrackId, layerTracks, layers,
  newLayer, placements, renderPlacements, videoDuration,
} from './project';
import type { Project, VideoClip, VideoLayer } from './types';
import { invalid, newId } from './util';
import { validate } from './validate';

export type TrackDestination = { kind: 'main' } | { kind: 'track'; id: string } | { kind: 'newTrack' };

function trimCuesToDuration(next: Project): void {
  next.cues = next.cues.flatMap((cue) => (cue.start < next.duration ? [{ ...cue, end: Math.min(cue.end, next.duration) }] : []));
}

export function replacingLayers(p: Project, values: VideoLayer[]): Project {
  const next: Project = { ...p, videoClips: clips(p), videoLayers: values };
  next.duration = videoDuration(next);
  next.videoPath = allClips(next)[0]?.path ?? '';
  trimCuesToDuration(next);
  validate(next);
  return next;
}

function freshClip(source: VideoClip): VideoClip {
  const clip: VideoClip = { ...structuredClone(source), id: newId(), transition: 0 };
  delete clip.timelineGap;
  delete clip.frame;
  return clip;
}

export function addingLayer(p: Project, fromId: string, time: number, trackID?: string): Project {
  const found = allClips(p).find((c) => c.id === fromId);
  if (!found || !(time >= 0 && time < 1e9)) throw invalid('素材或插入位置无效');
  const value = newLayer(freshClip(found), time);
  if (trackID !== undefined) {
    const track = layers(p).find((l) => layerTrackId(l) === trackID);
    if (!track || layerLocked(track)) throw invalid('视频轨道已锁定，请先解锁');
    value.trackID = trackID;
    if (track.locked !== undefined) value.locked = track.locked;
    value.hidden = track.hidden; value.muted = track.muted;
    return replacingLayers(p, [...layers(p), value]);
  }
  return replacingLayers(p, [value, ...layers(p)]);
}

/** Imported videos form one new track, placed back to back from `time`. */
export function addingLayerTrack(p: Project, list: VideoClip[], time: number): Project {
  if (list.length === 0 || !(time >= 0 && time < 1e9)) throw invalid('素材或插入位置无效');
  let start = time;
  const values = list.map((source) => {
    const clip: VideoClip = { ...source, transition: 0 };
    delete clip.timelineGap; delete clip.frame;
    const value = newLayer(clip, start);
    value.trackID = list[0].id;
    start += clipDuration(clip);
    return value;
  });
  return replacingLayers(p, [...values, ...layers(p)]);
}

export function replacingLayer(p: Project, value: VideoLayer): Project {
  const old = layers(p).find((l) => l.clip.id === value.clip.id);
  const target = layers(p).find((l) => layerTrackId(l) === layerTrackId(value));
  if (!old || layerLocked(old) || !target || layerLocked(target)) throw invalid('视频轨道已锁定，请先解锁');
  const values = layers(p).map((l) => (l.clip.id === value.clip.id ? value : l));
  const ordered = layerTracks(p).flatMap((track) => values.filter((v) => layerTrackId(v) === layerTrackId(track[0])));
  return replacingLayers(p, ordered);
}

/** Move the original clip between tracks without rippling other media or copying its ID. */
export function transferringClip(p: Project, id: string, destination: TrackDestination, time: number): Project {
  const placement = renderPlacements(p).find((x) => x.clip.id === id);
  if (!(time >= 0 && time < 1e9) || !placement) throw invalid('素材或插入位置无效');
  const sourceLayer = layers(p).find((l) => l.clip.id === id);
  if (sourceLayer ? layerLocked(sourceLayer) : isVideoLocked(p)) throw invalid('视频轨道已锁定，请先解锁');
  if (!sourceLayer && destination.kind === 'main') return movingMainClip(p, id, time);
  if (!sourceLayer) {
    const index = clips(p).findIndex((c) => c.id === id);
    const list = clips(p);
    if (index >= 0 && (list[index].transition > 0 || (index + 1 < list.length && list[index + 1].transition > 0))) {
      throw invalid('同轨片段不能重叠；叠化片段需先取消叠化再移动');
    }
  }
  const next: Project = { ...p };
  const positioned: [VideoClip, number][] = placements(p).filter((x) => x.clip.id !== id).map((x) => [x.clip, x.start]);
  next.videoLayers = layers(p).filter((l) => l.clip.id !== id);
  const clip: VideoClip = { ...placement.clip, transition: 0 };
  delete clip.timelineGap;
  if (destination.kind === 'main') {
    if (isVideoLocked(p)) throw invalid('视频轨道已锁定，请先解锁');
    positioned.push([clip, time]);
  } else if (destination.kind === 'track') {
    const target = layers(p).find((l) => layerTrackId(l) === destination.id);
    if (!target || layerLocked(target)) throw invalid('视频轨道已锁定，请先解锁');
    const value: VideoLayer = { ...(sourceLayer ?? newLayer(clip, time)), clip, start: time };
    if (layerTrackId(value) !== destination.id) value.trackID = destination.id;
    if (target.locked !== undefined) value.locked = target.locked; else delete value.locked;
    value.hidden = target.hidden; value.muted = target.muted;
    const values = [...next.videoLayers, value];
    next.videoLayers = layerTracks(p).flatMap((track) => values.filter((v) => layerTrackId(v) === layerTrackId(track[0])));
  } else {
    const value: VideoLayer = { ...(sourceLayer ?? newLayer(clip, time)), clip, start: time, trackID: newId() };
    if (!sourceLayer) { value.hidden = isVideoHidden(p); value.muted = isVideoMuted(p); }
    next.videoLayers = [value, ...next.videoLayers];
  }
  let end = 0;
  const main: VideoClip[] = [];
  positioned.sort((a, b) => a[1] - b[1]).forEach(([source, start], index) => {
    const value = { ...source };
    const gap = start - end + (index === 0 ? 0 : value.transition);
    if (!(gap >= 0 && (value.transition === 0 || (index > 0 && gap === 0)))) throw invalid('同一视频轨道的片段不能重叠');
    if (clipGap(value) !== gap) value.timelineGap = gap;
    main.push(value);
    end = start + clipDuration(value);
  });
  next.videoClips = main;
  next.duration = videoDuration(next);
  next.videoPath = allClips(next)[0]?.path ?? '';
  trimCuesToDuration(next);
  validate(next);
  return next;
}

export function cuttingLayer(p: Project, id: string, time: number, removeBefore?: boolean): Project {
  const values = layers(p).map((l) => ({ ...l, clip: { ...l.clip, effects: { ...l.clip.effects } } }));
  const i = values.findIndex((l) => l.clip.id === id);
  if (i < 0 || layerLocked(values[i]) || !(time > values[i].start && time < layerEnd(values[i]))) throw invalid('请在片段内部进行剪切');
  const original = values[i];
  const cut = sourceTimeAtOffset(original.clip, time - original.start);
  if (!(cut > original.clip.sourceStart && cut < original.clip.sourceEnd)) throw invalid('请在片段内部进行剪切');
  if (removeBefore !== undefined) {
    if (removeBefore) { values[i].start = time; values[i].clip.sourceStart = cut; } else { values[i].clip.sourceEnd = cut; }
  } else {
    const second: VideoLayer = structuredClone(original);
    second.trackID = layerTrackId(original);
    second.clip.id = newId();
    second.clip.sourceStart = cut;
    second.clip.effects.fadeIn = 0;
    values[i].clip.sourceEnd = cut;
    values[i].clip.effects.fadeOut = 0;
    // With a speed ramp the halves can round to a millisecond more or less; start right after the first.
    second.start = layerEnd(values[i]);
    values.splice(i + 1, 0, second);
  }
  for (const v of values) {
    const d = clipDuration(v.clip);
    v.clip.effects.fadeIn = Math.min(v.clip.effects.fadeIn, d);
    v.clip.effects.fadeOut = Math.min(v.clip.effects.fadeOut, d - v.clip.effects.fadeIn);
  }
  return replacingLayers(p, values);
}

export function removingLayer(p: Project, id: string): Project {
  const layer = layers(p).find((l) => l.clip.id === id);
  if (!layer || layerLocked(layer)) throw invalid('视频轨道已锁定，请先解锁');
  return replacingLayers(p, layers(p).filter((l) => l.clip.id !== id));
}

export function removingLayerTrack(p: Project, trackId: string): Project {
  const track = layers(p).filter((l) => layerTrackId(l) === trackId);
  if (track.length === 0 || layerLocked(track[0])) throw invalid('视频轨道已锁定，请先解锁');
  return replacingLayers(p, layers(p).filter((l) => layerTrackId(l) !== trackId));
}

/** Moves an additional track up (towards the top of the stack) or down. */
export function movingLayerTrack(p: Project, trackId: string, up: boolean): Project {
  const groups = layerTracks(p);
  const index = groups.findIndex((g) => layerTrackId(g[0]) === trackId);
  const target = up ? index - 1 : index + 1;
  if (index < 0 || target < 0 || target >= groups.length) return p;
  if (layerLocked(groups[index][0])) throw invalid('视频轨道已锁定，请先解锁');
  [groups[index], groups[target]] = [groups[target], groups[index]];
  return replacingLayers(p, groups.flat());
}

/** Sets lock/hide/mute for a whole additional track (all clips stay consistent). */
export function settingLayerTrackFlags(p: Project, trackId: string, flags: { locked?: boolean; hidden?: boolean; muted?: boolean }): Project {
  const values = layers(p).map((l) => {
    if (layerTrackId(l) !== trackId) return l;
    const v = { ...l };
    if (flags.locked !== undefined) v.locked = flags.locked;
    if (flags.hidden !== undefined) v.hidden = flags.hidden;
    if (flags.muted !== undefined) v.muted = flags.muted;
    return v;
  });
  return replacingLayers(p, values);
}


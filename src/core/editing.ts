// Port of SubtitleCore/VideoEditing.swift (ripple editing on the main track with caption remapping).
import { clipDuration, sourceTimeAtOffset, timelineOffsetOfSource } from './clipSpeed';
import { allClips, clips, isVideoLocked, placementEnd, placements, videoDuration } from './project';
import type { ClipPlacement, Cue, Project, VideoClip } from './types';
import { invalid, newId } from './util';
import { validate, validateClips } from './validate';

/**
 * Ripple edit: carry captions with their source clip. During a dissolve, caption ownership switches at the
 * midpoint so same-language cues never overlap. `origins` maps new clip IDs to the clip they were cut from.
 */
export function replacingClips(p: Project, list: VideoClip[], origins: Record<string, string> = {}): Project {
  const next: Project = { ...p, videoClips: list };
  next.videoPath = allClips(next)[0]?.path ?? '';
  next.duration = videoDuration(next);
  validateClips(next);
  const old = placements(p), fresh = placements(next);
  const visible = (pl: ClipPlacement[], i: number): [number, number] => {
    const x = pl[i];
    return [x.start + Math.trunc(x.clip.transition / 2), placementEnd(x) - (i + 1 < pl.length ? Math.trunc(pl[i + 1].clip.transition / 2) : 0)];
  };
  const mapped: Cue[] = [];
  const used = new Set<string>();
  fresh.forEach((pl, i) => {
    const originId = origins[pl.clip.id] ?? pl.clip.id;
    const j = old.findIndex((o) => o.clip.id === originId);
    if (j < 0) return;
    const before = old[j], oldVisible = visible(old, j), newVisible = visible(fresh, i);
    const map = (t: number) => pl.start + timelineOffsetOfSource(pl.clip, sourceTimeAtOffset(before.clip, t - before.start));
    for (const cue of p.cues) {
      const a = Math.max(cue.start, oldVisible[0]), b = Math.min(cue.end, oldVisible[1]);
      if (!(b > a)) continue;
      const start = Math.max(newVisible[0], map(a)), end = Math.min(newVisible[1], map(b));
      if (!(end > start)) continue;
      const c: Cue = { ...cue, start, end };
      if (used.has(c.id)) c.id = newId();
      used.add(c.id);
      mapped.push(c);
    }
  });
  const oldMainEnd = old.length ? placementEnd(old[old.length - 1]) : 0;
  const tailOffset = (fresh.length ? placementEnd(fresh[fresh.length - 1]) : 0) - oldMainEnd;
  for (const cue of p.cues) {
    if (!(cue.end > oldMainEnd)) continue;
    const tail: Cue = { ...cue, start: Math.max(cue.start, oldMainEnd) + tailOffset, end: Math.min(cue.end + tailOffset, next.duration) };
    if (!(tail.end > tail.start)) continue;
    if (used.has(tail.id)) tail.id = newId();
    used.add(tail.id);
    mapped.push(tail);
  }
  next.cues = mapped.sort((a, b) => a.start - b.start);
  validate(next);
  return next;
}

export function movingMainClip(p: Project, id: string, time: number): Project {
  if (isVideoLocked(p)) throw invalid('视频轨道已锁定，请先解锁');
  if (!(time >= 0 && time < 1e9 && placements(p).some((x) => x.clip.id === id))) throw invalid('素材或插入位置无效');
  const positioned = placements(p).map((x) => [x.clip, x.clip.id === id ? time : x.start] as const).sort((a, b) => a[1] - b[1]);
  const values: VideoClip[] = [];
  let end = 0;
  positioned.forEach(([clip, start], i) => {
    const transition = i === 0 ? 0 : clip.transition;
    const gap = start - end + transition;
    if (!(gap >= 0 && (clip.transition === 0 || (i > 0 && gap === 0)))) throw invalid('同轨片段不能重叠；叠化片段需先取消叠化再移动');
    values.push({ ...clip, timelineGap: gap });
    end = start + clipDuration(clip);
  });
  return replacingClips(p, values);
}

function clampTransitions(list: VideoClip[]): VideoClip[] {
  return list.map((c, i) => ({
    ...c,
    transition: i === 0 ? 0 : Math.min(c.transition, Math.trunc(Math.min(clipDuration(c), clipDuration(list[i - 1])) / 2)),
  }));
}

export function insertingCopy(p: Project, id: string, index: number): Project {
  if (isVideoLocked(p)) throw invalid('视频轨道已锁定，请先解锁');
  const found = allClips(p).find((c) => c.id === id);
  if (!found || !(index >= 0 && index <= clips(p).length)) throw invalid('素材或插入位置无效');
  const copy: VideoClip = { ...structuredClone(found), id: newId(), transition: 0 };
  delete copy.timelineGap;
  const edited = clips(p).slice();
  edited.splice(index, 0, copy);
  return replacingClips(p, clampTransitions(edited));
}

/** Appends new clips (imported media) at the end of the main track. */
export function appendingClips(p: Project, added: VideoClip[]): Project {
  if (isVideoLocked(p)) throw invalid('视频轨道已锁定，请先解锁');
  return replacingClips(p, [...clips(p), ...added]);
}

export function removingClip(p: Project, id: string): Project {
  if (isVideoLocked(p)) throw invalid('视频轨道已锁定，请先解锁');
  const list = clips(p).filter((c) => c.id !== id);
  if (list.length === clips(p).length) throw invalid('请先选择视频片段');
  const fixed = list.map((c, i) => (i === 0 ? { ...c, transition: 0 } : c));
  return replacingClips(p, clampTransitions(fixed));
}

/** Ripple delete: removes the clip and closes its gap (later clips move earlier). */
export function rippleRemovingClip(p: Project, id: string): Project {
  const index = clips(p).findIndex((c) => c.id === id);
  if (index < 0) throw invalid('请先选择视频片段');
  const list = clips(p).slice();
  list.splice(index, 1);
  if (list[index]) { list[index] = { ...list[index] }; delete list[index].timelineGap; }
  if (list.length) list[0] = { ...list[0], transition: 0 };
  if (isVideoLocked(p)) throw invalid('视频轨道已锁定，请先解锁');
  return replacingClips(p, clampTransitions(list));
}

export function trimmingClip(p: Project, id: string, time: number, removeBefore: boolean): Project {
  const pl = placements(p).find((x) => x.clip.id === id);
  const i = clips(p).findIndex((c) => c.id === id);
  if (!pl || i < 0 || !(time > pl.start && time < placementEnd(pl))) throw invalid('请将播放头放在要裁剪的视频片段内部');
  const edited = clips(p).map((c) => ({ ...c, effects: { ...c.effects } }));
  const sourceTime = sourceTimeAtOffset(pl.clip, time - pl.start);
  if (!(sourceTime > pl.clip.sourceStart && sourceTime < pl.clip.sourceEnd)) throw invalid('请将播放头放在要裁剪的视频片段内部');
  if (removeBefore) {
    edited[i].sourceStart = sourceTime; edited[i].effects.fadeIn = 0;
    edited[i].effects.fadeOut = Math.min(edited[i].effects.fadeOut, clipDuration(edited[i]));
  } else {
    edited[i].sourceEnd = sourceTime; edited[i].effects.fadeOut = 0;
    edited[i].effects.fadeIn = Math.min(edited[i].effects.fadeIn, clipDuration(edited[i]));
  }
  return replacingClips(p, clampTransitions(edited));
}

export function splittingClip(p: Project, id: string, time: number): Project {
  const all = placements(p);
  const pl = all.find((x) => x.clip.id === id);
  const i = clips(p).findIndex((c) => c.id === id);
  if (!pl || i < 0) throw invalid('请先选择视频片段');
  const offset = time - pl.start;
  const nextTransition = all[i + 1] ? all[i + 1].clip.transition : 0;
  if (!(offset > pl.clip.transition && offset < clipDuration(pl.clip) - nextTransition)) throw invalid('请在片段内部、叠化区域以外分割');
  const a: VideoClip = structuredClone(pl.clip);
  const b: VideoClip = structuredClone(pl.clip);
  a.sourceEnd = sourceTimeAtOffset(pl.clip, offset);
  if (!(a.sourceEnd > a.sourceStart && a.sourceEnd < pl.clip.sourceEnd)) throw invalid('请在片段内部、叠化区域以外分割');
  a.effects.fadeOut = 0; a.effects.fadeIn = Math.min(a.effects.fadeIn, clipDuration(a));
  b.id = newId(); b.sourceStart = a.sourceEnd; b.transition = 0; delete b.timelineGap; b.effects.fadeIn = 0;
  b.effects.fadeOut = Math.min(b.effects.fadeOut, clipDuration(b));
  if (b.reverse) {
    // A reversed clip shows its source backwards: the first half on screen is the later part of the source.
    a.sourceStart = pl.clip.sourceEnd - (a.sourceEnd - pl.clip.sourceStart);
    a.sourceEnd = pl.clip.sourceEnd;
    b.sourceStart = pl.clip.sourceStart;
    b.sourceEnd = a.sourceStart;
  }
  const edited = clips(p).slice();
  edited.splice(i, 1, a, b);
  return replacingClips(p, edited, { [b.id]: a.id });
}

/** Replaces one clip's settings (effects, speed, look…) without moving anything else on the main track. */
export function updatingMainClip(p: Project, clip: VideoClip): Project {
  if (isVideoLocked(p)) throw invalid('视频轨道已锁定，请先解锁');
  const list = clips(p).map((c) => (c.id === clip.id ? clip : c));
  return replacingClips(p, clampTransitions(list));
}

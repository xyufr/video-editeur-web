// Port of SubtitleCore/BackgroundMusic.swift. Music cuts keep absolute timeline positions and never ripple
// video or subtitles; the timeline extent may run past the video, but export length follows the video.
import { allClips, music } from './project';
import type { BackgroundMusic, Project } from './types';
import { invalid, newId } from './util';
import { validate } from './validate';

/** Without video, `duration` is the end of the last audio clip; cues past it are trimmed or dropped. */
export function syncingAudioOnlyDuration(p: Project): Project {
  if (!(p.videoPath === '' && allClips(p).length === 0)) return p;
  const next: Project = { ...p, duration: music(p).reduce((m, x) => Math.max(m, x.start + x.sourceEnd - x.sourceStart), 0) };
  if (!(next.duration < p.duration)) return next;
  next.cues = p.cues.flatMap((c) => (c.start < next.duration ? [{ ...c, end: Math.min(c.end, next.duration) }] : []));
  return next;
}

export function cuttingMusic(p: Project, id: string, time: number, removeBefore?: boolean): Project {
  const index = music(p).findIndex((m) => m.id === id);
  if (index < 0) throw invalid('请先选择音乐片段');
  const original = music(p)[index];
  if (!(time > original.start && time < Math.min(p.duration, original.start + original.sourceEnd - original.sourceStart))) {
    throw invalid('请将播放头放在音乐片段内部');
  }
  const list = music(p).map((m) => ({ ...m }));
  const sourceCut = original.sourceStart + time - original.start;
  if (removeBefore !== undefined) {
    if (removeBefore) { list[index].sourceStart = sourceCut; list[index].start = time; } else { list[index].sourceEnd = sourceCut; }
  } else {
    list[index].sourceEnd = sourceCut;
    const right: BackgroundMusic = { ...original, id: newId(), start: time, sourceStart: sourceCut };
    list.splice(index + 1, 0, right);
  }
  for (const m of list) {
    const d = m.sourceEnd - m.sourceStart;
    if (m.fadeIn !== undefined) m.fadeIn = Math.min(m.fadeIn, d);
    if (m.fadeOut !== undefined) m.fadeOut = Math.min(m.fadeOut, d - (m.fadeIn ?? 0));
  }
  const next: Project = { ...p, backgroundMusic: list };
  validate(next);
  return next;
}

export function replacingMusic(p: Project, list: BackgroundMusic[]): Project {
  const next = syncingAudioOnlyDuration({ ...p, backgroundMusic: list });
  validate(next);
  return next;
}

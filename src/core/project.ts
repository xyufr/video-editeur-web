// Port of the data rules in SubtitleCore/Project.swift, VideoEditing.swift (accessors), VideoLayers.swift
// (accessors) and BackgroundMusic.swift (accessors). Projects are treated as immutable values: every edit
// returns a new object, which makes undo/redo snapshots cheap and safe.
import { clipDuration } from './clipSpeed';
import { standardStyle, textTrackStyle } from './style';
import type {
  BackgroundMusic, ClipPlacement, Cue, Language, Project, SubtitleStyle, TextTrack, VideoClip, VideoLayer,
} from './types';
import { LANGUAGES } from './types';
import { deepEqual, invalid, newId } from './util';

export const LEGACY_CLIP_ID = '00000000-0000-0000-0000-000000000001';

export function newProject(): Project {
  return {
    version: 1,
    videoPath: '',
    duration: 0,
    cues: [],
    frenchStyle: standardStyle('fr'),
    chineseStyle: standardStyle('zh'),
    showFrench: true,
    showChinese: true,
  };
}

export const speed = (p: Project) => p.playbackRate ?? 1;
export const exportDuration = (p: Project) => Math.round(p.duration / speed(p));
export const isVideoLocked = (p: Project) => p.lockVideoTrack ?? false;
export const isVideoHidden = (p: Project) => p.hideVideoTrack ?? false;
export const isVideoMuted = (p: Project) => p.muteVideoAudio ?? false;
export const tracks = (p: Project): TextTrack[] => p.textTracks ?? [];
export const music = (p: Project): BackgroundMusic[] => p.backgroundMusic ?? [];
export const layers = (p: Project): VideoLayer[] => p.videoLayers ?? [];
export const trackLocked = (t: TextTrack) => t.locked ?? false;
export const trackHidden = (t: TextTrack) => t.hidden ?? false;
export const layerTrackId = (l: VideoLayer) => l.trackID ?? l.clip.id;
export const layerLocked = (l: VideoLayer) => l.locked ?? false;
export const layerEnd = (l: VideoLayer) => l.start + clipDuration(l.clip);
export const musicDuration = (m: BackgroundMusic) => m.sourceEnd - m.sourceStart;
export const clipGap = (c: VideoClip) => c.timelineGap ?? 0;
export const placementEnd = (p: ClipPlacement) => p.start + clipDuration(p.clip);

export function newVideoClip(path: string, duration: number, id: string = newId()): VideoClip {
  return {
    id, path, sourceDuration: duration, sourceStart: 0, sourceEnd: duration, transition: 0,
    effects: { brightness: 0, contrast: 1, saturation: 1, fadeIn: 0, fadeOut: 0 },
  };
}

export function newMusic(path: string, duration: number): BackgroundMusic {
  return { id: newId(), path, sourceDuration: duration, sourceStart: 0, sourceEnd: duration, start: 0, volume: 0.3 };
}

export function newLayer(clip: VideoClip, start: number): VideoLayer {
  return { clip, start, x: 0.5, y: 0.5, scale: 1, hidden: false, muted: false };
}

export function newTextTrack(name: string): TextTrack {
  return { id: newId(), name, style: textTrackStyle() };
}

// ---------- clips & placements ----------

export function clips(p: Project): VideoClip[] {
  if (p.videoClips) return p.videoClips;
  return p.videoPath === '' || p.duration <= 0 ? [] : [newVideoClip(p.videoPath, p.duration, LEGACY_CLIP_ID)];
}

export function placements(p: Project): ClipPlacement[] {
  let cursor = 0;
  return clips(p).map((clip, i) => {
    const start = cursor + clipGap(clip) - (i === 0 ? 0 : clip.transition);
    cursor = start + clipDuration(clip);
    return { clip, start };
  });
}

export function layerTracks(p: Project): VideoLayer[][] {
  const ids: string[] = [];
  const groups = new Map<string, VideoLayer[]>();
  for (const layer of layers(p)) {
    const id = layerTrackId(layer);
    if (!groups.has(id)) { ids.push(id); groups.set(id, []); }
    groups.get(id)!.push(layer);
  }
  return ids.map((id) => groups.get(id)!.slice().sort((a, b) => a.start - b.start));
}

export const allClips = (p: Project): VideoClip[] => [...clips(p), ...layers(p).map((l) => l.clip)];

/** Bottom-to-top drawing order: main track first, then additional tracks from the lowest to the topmost. */
export function renderPlacements(p: Project): ClipPlacement[] {
  return [
    ...placements(p),
    ...layerTracks(p).reverse().flatMap((track) => track.map((l) => ({ clip: l.clip, start: l.start }))),
  ];
}

export function videoDuration(p: Project): number {
  const pl = placements(p);
  const mainEnd = pl.length ? placementEnd(pl[pl.length - 1]) : 0;
  return Math.max(mainEnd, layers(p).reduce((m, l) => Math.max(m, layerEnd(l)), 0));
}

export function timelineExtent(p: Project): number {
  return Math.max(p.duration, music(p).reduce((m, x) => Math.max(m, x.start + musicDuration(x)), 0));
}

export const isAudioOnly = (p: Project) => p.videoPath === '' && allClips(p).length === 0 && music(p).length > 0;

// ---------- subtitle languages & styles ----------

export function subtitleLanguages(p: Project): Language[] {
  const pair = p.generationLanguages ?? { source: 'fr', target: 'zh' };
  const removed = p.removedSubtitleLanguages ?? [];
  const result = (pair.source === pair.target ? [pair.source] : [pair.source, pair.target]).filter((l) => !removed.includes(l));
  for (const language of LANGUAGES) {
    if (p.cues.some((c) => c.trackID === undefined && c.language === language) && !result.includes(language)) result.push(language);
  }
  return result;
}

export function languageStyle(p: Project, language: Language): SubtitleStyle {
  return language === 'fr' ? p.frenchStyle : language === 'en' ? p.englishStyle ?? standardStyle('en') : p.chineseStyle;
}

export function styleFor(p: Project, cue: Cue): SubtitleStyle {
  if (cue.style) return cue.style;
  const track = cue.trackID !== undefined ? tracks(p).find((t) => t.id === cue.trackID) : undefined;
  if (track) return track.style;
  return languageStyle(p, cue.language);
}

export function applyLanguageStyle(p: Project, style: SubtitleStyle, language: Language): Project {
  const next: Project = { ...p };
  if (language === 'fr') next.frenchStyle = style; else if (language === 'en') next.englishStyle = style; else next.chineseStyle = style;
  next.cues = p.cues.map((c) => {
    if (c.trackID === undefined && c.language === language && c.style) { const copy = { ...c }; delete copy.style; return copy; }
    return c;
  });
  return next;
}

export function applyStyleForCue(p: Project, style: SubtitleStyle, cue: Cue): Project {
  if (cue.trackID === undefined) return applyLanguageStyle(p, style, cue.language);
  const index = (p.textTracks ?? []).findIndex((t) => t.id === cue.trackID);
  if (index < 0) return p;
  const next: Project = { ...p, textTracks: p.textTracks!.map((t, i) => (i === index ? { ...t, style } : t)) };
  next.cues = p.cues.map((c) => {
    if (c.trackID === cue.trackID && c.style) { const copy = { ...c }; delete copy.style; return copy; }
    return c;
  });
  return next;
}

export const sameTrack = (a: Cue, b: Cue) => a.trackID === b.trackID && (a.trackID !== undefined || a.language === b.language);

export function languageVisible(p: Project, language: Language): boolean {
  return language === 'fr' ? p.showFrench : language === 'en' ? p.showEnglish ?? true : p.showChinese;
}

export function cueVisible(p: Project, cue: Cue): boolean {
  if (cue.trackID !== undefined) return !trackHidden(tracks(p).find((t) => t.id === cue.trackID) ?? { hidden: false } as TextTrack);
  return languageVisible(p, cue.language);
}

export function setLanguageVisible(p: Project, visible: boolean, language: Language): Project {
  if (language === 'fr') return { ...p, showFrench: visible };
  if (language === 'zh') return { ...p, showChinese: visible };
  return { ...p, showEnglish: visible };
}

const cueOrder = (a: Cue, b: Cue) => (a.start === b.start ? (a.language < b.language ? -1 : a.language > b.language ? 1 : 0) : a.start - b.start);

export function displayedCues(p: Project): Cue[] {
  return p.cues.filter((c) => cueVisible(p, c)).sort(cueOrder);
}

/** Cues shown at `ms` (start inclusive, end exclusive), in the same order as `displayedCues`. */
export function activeCues(p: Project, ms: number): Cue[] {
  const hidden = new Set(tracks(p).filter(trackHidden).map((t) => t.id));
  const result: Cue[] = [];
  for (const cue of p.cues) {
    if (!(cue.start <= ms && ms < cue.end)) continue;
    if (cue.trackID !== undefined) { if (hidden.has(cue.trackID)) continue; }
    else if (!languageVisible(p, cue.language)) continue;
    result.push(cue);
  }
  if (result.length > 1) result.sort(cueOrder);
  return result;
}

export function allowedRange(p: Project, cue: Cue): [number, number] {
  const others = p.cues.filter((c) => sameTrack(c, cue) && c.id !== cue.id);
  const lower = others.filter((c) => c.start < cue.start).reduce((m, c) => Math.max(m, c.end), 0);
  const upperList = others.filter((c) => c.start >= cue.start).map((c) => c.start);
  const upper = upperList.length ? Math.min(...upperList) : p.duration;
  return [Math.min(lower, upper), upper];
}

export function defaultCueText(language: Language, trackID?: string): string {
  if (trackID !== undefined) return '添加说明文字';
  return language === 'zh' ? '新的中文字幕' : language === 'en' ? 'New subtitle' : 'Nouveau sous-titre';
}

export function newCue(p: Project, language: Language, time: number, trackID?: string): Cue {
  const start = Math.max(0, time);
  if (!(start < p.duration)) throw invalid('播放位置已在视频末尾');
  if (trackID !== undefined && !tracks(p).some((t) => t.id === trackID)) throw invalid('文字轨道不存在');
  const track = p.cues.filter((c) => c.trackID === trackID && (trackID !== undefined || c.language === language));
  if (track.some((c) => c.start <= start && start < c.end)) throw invalid('当前位置已有字幕，请移动播放头或调整字幕时间');
  const nextStarts = track.filter((c) => c.start >= start).map((c) => c.start);
  const next = nextStarts.length ? Math.min(...nextStarts) : p.duration;
  const end = Math.min(start + 2000, next, p.duration);
  if (!(end > start)) throw invalid('当前位置没有可用时间区间');
  const cue: Cue = { id: newId(), language, start, end, text: defaultCueText(language, trackID) };
  if (trackID !== undefined) cue.trackID = trackID;
  return cue;
}

/**
 * Adds a text at `time` on `trackID`. When that track already shows a text then (or there is no track), a new
 * text track is created so several texts can be on screen at once; it copies the track's look and sits at a
 * height not used by texts visible at that moment.
 */
export function addingText(p: Project, time: number, trackID: string | undefined, trackName: (n: number) => string): { project: Project; cue: Cue } {
  if (trackID !== undefined && tracks(p).some((t) => t.id === trackID)) {
    try {
      const cue = newCue(p, 'zh', time, trackID);
      return { project: { ...p, cues: [...p.cues, cue] }, cue };
    } catch { /* fall through to a new track */ }
  }
  if (!(time >= 0 && time < p.duration)) throw invalid('播放位置已在视频末尾');
  const track = newTextTrack(trackName(tracks(p).length + 1));
  const base = tracks(p).find((t) => t.id === trackID);
  if (base) track.style = structuredClone(base.style);
  const used = p.cues.filter((c) => c.trackID !== undefined && c.start <= time && time < c.end).map((c) => styleFor(p, c).y);
  const heights = [0.8, 0.65, 0.5, 0.35, 0.2, 0.9, 0.1];
  track.style.y = heights.find((y) => used.every((u) => Math.abs(u - y) >= 0.1)) ?? track.style.y;
  const next: Project = { ...p, textTracks: [...tracks(p), track] };
  const cue = newCue(next, 'zh', time, track.id);
  next.cues = [...p.cues, cue];
  return { project: next, cue };
}

// ---------- locks & language rows ----------

export function isLanguageLocked(p: Project, language: Language): boolean {
  return (p.lockedSubtitleLanguages ?? []).includes(language);
}

export function isCueLocked(p: Project, cue: Cue): boolean {
  if (cue.trackID !== undefined) return trackLocked(tracks(p).find((t) => t.id === cue.trackID) ?? ({} as TextTrack));
  return isLanguageLocked(p, cue.language);
}

export function setLanguageLocked(p: Project, locked: boolean, language: Language): Project {
  const languages = (p.lockedSubtitleLanguages ?? []).filter((l) => l !== language);
  if (locked) languages.push(language);
  const next = { ...p };
  if (languages.length) next.lockedSubtitleLanguages = languages; else delete next.lockedSubtitleLanguages;
  return next;
}

export function removingSubtitleLanguage(p: Project, language: Language): Project {
  const removed = [...(p.removedSubtitleLanguages ?? [])];
  if (!removed.includes(language)) removed.push(language);
  return { ...p, cues: p.cues.filter((c) => !(c.trackID === undefined && c.language === language)), removedSubtitleLanguages: removed };
}

export function restoringSubtitleLanguages(p: Project, languages: Language[]): Project {
  const remaining = (p.removedSubtitleLanguages ?? []).filter((l) => !languages.includes(l));
  const next = { ...p };
  if (remaining.length) next.removedSubtitleLanguages = remaining; else delete next.removedSubtitleLanguages;
  return next;
}

/** Whether a locked subtitle language or text track has different cues or style in `next`. */
export function lockedRowChanged(p: Project, next: Project): boolean {
  for (const language of LANGUAGES) {
    if (!isLanguageLocked(p, language)) continue;
    const row = (q: Project) => q.cues.filter((c) => c.trackID === undefined && c.language === language);
    const removedChanged = !deepEqual(p.removedSubtitleLanguages, next.removedSubtitleLanguages) && (next.removedSubtitleLanguages ?? []).includes(language);
    if (!deepEqual(row(p), row(next)) || !deepEqual(languageStyle(p, language), languageStyle(next, language)) || removedChanged) return true;
  }
  for (const track of tracks(p)) {
    if (!trackLocked(track)) continue;
    const candidate = tracks(next).find((t) => t.id === track.id);
    if (!candidate) return true;
    const normalized = { ...candidate, locked: track.locked, hidden: track.hidden };
    if (!deepEqual(normalized, track) || !deepEqual(p.cues.filter((c) => c.trackID === track.id), next.cues.filter((c) => c.trackID === track.id))) return true;
  }
  return false;
}

// ---------- subtitle export ----------

/** One SRT per language row with cues, in export time (playback speed applied), clipped to the video. */
export function subtitleFiles(p: Project): { language: Language; cues: Cue[] }[] {
  const rate = speed(p);
  return subtitleLanguages(p).flatMap((language) => {
    const list = p.cues
      .filter((c) => c.trackID === undefined && c.language === language && c.start < p.duration)
      .sort((a, b) => a.start - b.start)
      .map((c) => {
        const start = Math.round(c.start / rate);
        return { ...c, start, end: Math.max(start + 1, Math.round(Math.min(c.end, p.duration) / rate)) };
      });
    return list.length ? [{ language, cues: list }] : [];
  });
}

/** Swaps where French and Chinese subtitles sit (position and safe margin only; fonts and colours stay). */
export function swapBilingualOrder(p: Project): Project {
  const move = (to: SubtitleStyle, from: SubtitleStyle): SubtitleStyle => {
    const next = { ...to, x: from.x, y: from.y };
    if (from.safeMargin === undefined) delete next.safeMargin; else next.safeMargin = from.safeMargin;
    return next;
  };
  return { ...p, frenchStyle: move(p.frenchStyle, p.chineseStyle), chineseStyle: move(p.chineseStyle, p.frenchStyle) };
}

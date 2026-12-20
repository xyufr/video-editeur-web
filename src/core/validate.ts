// Port of Project.validate(), validateClips(), validateLayers() and validateMusic().
import { clipDuration, isSpeedValid } from './clipSpeed';
import {
  allClips, clipGap, clips, languageStyle, layerLocked, layerTracks, layers, layerEnd, music,
  newProject, tracks, videoDuration,
} from './project';
import type { Cue, Language, Project, SubtitleStyle, VideoClip } from './types';
import { invalid } from './util';

const fin = Number.isFinite;
const inRange = (x: number, lo: number, hi: number) => fin(x) && x >= lo && x <= hi;

export function isFrameValid(f: { x: number; y: number; width: number; height: number }): boolean {
  return [f.x, f.y, f.width, f.height].every(fin) && f.x >= 0 && f.y >= 0 && f.width > 0.01 && f.height > 0.01
    && f.x + f.width <= 1.000001 && f.y + f.height <= 1.000001;
}

export function isCropValid(c: { top: number; bottom: number; left: number; right: number }): boolean {
  return [c.top, c.bottom, c.left, c.right].every((v) => inRange(v, 0, 0.45)) && c.top + c.bottom <= 0.9 && c.left + c.right <= 0.9;
}

export function isLookValid(l: { builtIn?: string; path?: string; intensity: number }): boolean {
  return inRange(l.intensity, 0, 1) && (l.builtIn !== undefined) !== (l.path !== undefined && l.path !== '');
}

export function validateMusic(p: Project): void {
  const list = music(p);
  if (new Set(list.map((m) => m.id)).size !== list.length) throw invalid('背景音乐 ID 重复');
  for (const m of list) {
    if (!(m.path !== '' && m.sourceDuration > 0 && m.sourceDuration < 1e12 && m.sourceStart >= 0 && m.sourceEnd > m.sourceStart
      && m.sourceEnd <= m.sourceDuration && m.start >= 0 && m.start < 1e12 && inRange(m.volume, 0, 1))) {
      throw invalid('背景音乐时间或音量无效');
    }
  }
}

export function validateClipList(list: VideoClip[]): void {
  if (new Set(list.map((c) => c.id)).size !== list.length) throw invalid('视频片段 ID 重复');
  list.forEach((c, i) => {
    const regions = c.eraseRegions ?? [];
    if (new Set(regions.map((r) => r.id)).size !== regions.length) throw invalid('去字区域 ID 重复');
    for (const r of regions) {
      if (!([r.x, r.y, r.width, r.height].every(fin) && r.x >= 0 && r.y >= 0 && r.width > 0 && r.height > 0
        && r.x + r.width <= 1.000001 && r.y + r.height <= 1.000001 && r.sourceStart >= 0 && r.sourceEnd > r.sourceStart && r.sourceEnd <= c.sourceDuration)) {
        throw invalid('去字区域或生效时间无效');
      }
      if (r.color && ![r.color.r, r.color.g, r.color.b, r.color.a].every((v) => inRange(v, 0, 1))) throw invalid('去字背景颜色无效');
    }
    if (c.frame && !isFrameValid(c.frame)) throw invalid('分屏画面位置无效');
    if (!isSpeedValid(c)) throw invalid('变速参数无效：速度须在 0.1–10 倍，曲线关键帧按时间递增');
    if (c.look && !isLookValid(c.look)) throw invalid('LUT 调色参数无效：强度须在 0–100%');
    if (c.crop && !isCropValid(c.crop)) throw invalid('裁切范围无效：每边 0–45%，上下或左右合计不超过 90%');
    const e = c.effects;
    const d = clipDuration(c);
    const ok = clipGap(c) >= 0 && clipGap(c) < 1e9 && (c.transition === 0 || clipGap(c) === 0) && c.path !== '' && c.sourceDuration > 0
      && c.sourceStart >= 0 && c.sourceEnd <= c.sourceDuration && d > 0 && c.transition >= 0 && c.transition <= Math.trunc(d / 2)
      && (i === 0 ? c.transition === 0 : c.transition <= Math.trunc(clipDuration(list[i - 1]) / 2))
      && inRange(e.brightness, -1, 1) && inRange(e.contrast, 0, 2) && inRange(e.saturation, 0, 2)
      && e.fadeIn >= 0 && e.fadeOut >= 0 && e.fadeIn + e.fadeOut <= d;
    if (!ok) throw invalid('视频裁剪或特效参数无效：叠化不能超过相邻片段一半，淡入淡出不能超过片段时长');
    if (c.transform) {
      const t = c.transform;
      if (![t.x, t.y, t.scale, t.rotation].every(fin) || t.scale <= 0 || t.scale > 20 || (t.opacity !== undefined && !inRange(t.opacity, 0, 1))) {
        throw invalid('视频裁剪或特效参数无效：叠化不能超过相邻片段一半，淡入淡出不能超过片段时长');
      }
    }
    if (c.volume !== undefined && !inRange(c.volume, 0, 2)) throw invalid('背景音乐时间或音量无效');
  });
}

export function validateClips(p: Project): void {
  validateClipList(clips(p));
  // Without any video the timeline length follows the audio.
  if (p.videoClips !== undefined && !(p.videoPath === '' && allClips(p).length === 0)) {
    if (videoDuration(p) !== p.duration) throw invalid('剪辑时间轴长度不一致');
  }
}

export function validateLayers(p: Project): void {
  for (const track of layerTracks(p)) {
    let end = 0;
    for (const value of track) {
      if (!(value.start >= end)) throw invalid('同一视频轨道的片段不能重叠');
      if (layerLocked(value) !== layerLocked(track[0]) || value.hidden !== track[0].hidden || value.muted !== track[0].muted) throw invalid('视频轨道状态不一致');
      end = layerEnd(value);
    }
  }
  const all = allClips(p);
  if (new Set(all.map((c) => c.id)).size !== all.length) throw invalid('视频片段 ID 重复');
  for (const layer of layers(p)) {
    if (!(layer.start >= 0 && layer.start < 1e9 && layer.clip.sourceDuration < 1e12 && layer.clip.transition === 0
      && [layer.x, layer.y, layer.scale].every(fin) && inRange(layer.x, 0, 1) && inRange(layer.y, 0, 1) && inRange(layer.scale, 0.05, 1))) {
      throw invalid('视频轨道时间或参数无效');
    }
    const single = newProject();
    single.videoClips = [layer.clip];
    single.duration = clipDuration(layer.clip);
    validateClips(single);
  }
}

function validateStyle(s: SubtitleStyle): void {
  if (!(inRange(s.size, 8, 200) && inRange(s.x, 0, 1) && inRange(s.y, 0, 1) && inRange(s.outlineWidth, 0, 10))) throw invalid('字幕样式数值无效');
  if (s.effectColor && ![s.effectColor.r, s.effectColor.g, s.effectColor.b, s.effectColor.a].every((v) => inRange(v, 0, 1))) throw invalid('字幕样式数值无效');
  if (s.width !== undefined && !inRange(s.width, 0.1, 1)) throw invalid('字幕宽度须在 10% 到 100% 之间');
}

export function validate(p: Project): void {
  const rate = p.playbackRate ?? 1;
  if (!inRange(rate, 0.25, 2)) throw invalid('播放速度必须在 0.25 到 2 倍之间');
  validateMusic(p);
  if (p.canvasRatio !== undefined && !inRange(p.canvasRatio, 0.1, 10)) throw invalid('分屏画面位置无效');
  validateClips(p);
  validateLayers(p);
  if (p.version !== 1) throw invalid('不支持的工程版本：{0}', [String(p.version)]);
  if (!(p.duration >= 0)) throw invalid('工程时间或字幕 ID 无效');
  const trackStyles = new Map<string, SubtitleStyle>();
  for (const t of tracks(p)) {
    if (trackStyles.has(t.id)) throw invalid('文字轨道 ID 无效');
    trackStyles.set(t.id, t.style);
  }
  const seen = new Set<string>();
  const languageGroups = new Map<Language, Cue[]>();
  const trackGroups = new Map<string, Cue[]>();
  for (const cue of p.cues) {
    if (seen.has(cue.id)) throw invalid('工程时间或字幕 ID 无效');
    seen.add(cue.id);
    if (cue.trackID !== undefined) {
      if (!trackStyles.has(cue.trackID)) throw invalid('文字轨道 ID 无效');
      const g = trackGroups.get(cue.trackID) ?? [];
      g.push(cue); trackGroups.set(cue.trackID, g);
    } else {
      const g = languageGroups.get(cue.language) ?? [];
      g.push(cue); languageGroups.set(cue.language, g);
    }
  }
  const validateGroup = (group: Cue[], fallback: SubtitleStyle) => {
    let last = 0;
    const ordered = group.length > 1 ? group.slice().sort((a, b) => a.start - b.start) : group;
    for (const cue of ordered) {
      if (!(cue.start >= last && cue.end > cue.start && cue.end <= p.duration && cue.text.trim() !== '')) throw invalid('字幕时间重叠、越界或内容为空');
      validateStyle(cue.style ?? fallback);
      last = cue.end;
    }
  };
  for (const [language, group] of languageGroups) validateGroup(group, languageStyle(p, language));
  for (const [id, group] of trackGroups) validateGroup(group, trackStyles.get(id)!);
}

// Editor commands used by the toolbar, menus, shortcuts and timeline. Each one goes through `apply`, so
// it is undoable and validated by the ported core.
import { clipDuration } from '../core/clipSpeed';
import { appendingClips, removingClip, rippleRemovingClip, splittingClip, insertingCopy, replacingClips } from '../core/editing';
import { addingLayerTrack, cuttingLayer, removingLayer, replacingLayers } from '../core/layers';
import { parseCube } from '../core/lut';
import { cuttingMusic, replacingMusic } from '../core/music';
import {
  activeCues, clips, layers, music, newCue, newMusic, newProject, newVideoClip, placements, styleFor, tracks, isCueLocked,
} from '../core/project';
import { encodeProject, parseProjectText } from '../core/serialize';
import { encodeBilingualSRT, encodeSRT, encodeVTT, parseSubtitlesLenient } from '../core/subtitles';
import type { Cue, Language, Project, VideoClip } from '../core/types';
import { EditError, newId } from '../core/util';
import { validate } from '../core/validate';
import { t, tc } from '../i18n';
import { kindFromName, probeMedia } from '../media/probe';
import { clearAnalysisCaches, forgetFile } from '../media/analysis';
import { AutosaveController } from './autosave';
import { db } from './db';
import { getLivePlayhead, mediaForPath, useEditor, type MediaItem } from './store';

const IMAGE_SOURCE_MS = 3_600_000;
const IMAGE_DEFAULT_MS = 5000;
const get = () => useEditor.getState();

// ---------------------------------------------------------------- media import

export function guessLanguage(name: string, text: string): Language {
  // Language tags in the file name: "movie.fr.srt", "french.srt", "片名_中文.srt", "subs-en.vtt" …
  const base = name.toLowerCase().replace(/\.(srt|vtt|txt)$/, '');
  const tag = (words: string) => new RegExp(`(^|[._\\-\\s\\[(])(${words})($|[._\\-\\s\\])])`).test(base);
  if (tag('zh|zho|chi|chs|cht|chinese|cn|zh-cn|zh-hans|zh-hant') || /中文|简体|繁體|繁体/.test(name)) return 'zh';
  if (tag('fr|fre|fra|french|francais|français')) return 'fr';
  if (tag('en|eng|english')) return 'en';
  const sample = text.slice(0, 4000);
  const cjk = (sample.match(/[\u4e00-\u9fff]/g) ?? []).length;
  if (cjk > 10 || cjk > sample.replace(/[\s\d:,.>-]/g, '').length * 0.3) return 'zh';
  const fr = (sample.match(/\b(le|la|les|des|une|est|pas|vous|nous|je|et|que|qui|dans|pour|avec|ça|c'est|bonjour|merci|tous|très)\b|[éèêàùçôî]/gi) ?? []).length;
  const en = (sample.match(/\b(the|and|you|is|are|this|that|with|for|have|not|what|it's|a|of|to|in|hello|everyone|thanks|i)\b/gi) ?? []).length;
  return fr >= en ? 'fr' : 'en';
}

export async function importFiles(files: File[], handles: (FileSystemFileHandle | undefined)[] = []): Promise<void> {
  const added: MediaItem[] = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const kind = kindFromName(file.name, file.type);
    if (!kind) { get().toast(t('Unsupported file type: {0}', file.name), 'error'); continue; }
    if (kind === 'project') { await openProjectFile(file); continue; }
    if (kind === 'subtitle') { await importSubtitleFile(file); continue; }
    const id = newId();
    const item: MediaItem = {
      id, path: `local:${id}/${file.name}`, name: file.name, size: file.size, lastModified: file.lastModified, type: file.type,
      kind, file, handle: handles[i], status: 'probing',
    };
    if (kind === 'lut') {
      try {
        get().setLut(item.path, parseCube(await file.text()));
        item.status = 'ready';
      } catch (e) {
        item.status = 'error'; item.error = e instanceof Error ? e.message : String(e);
      }
    }
    // Relink: an offline item with the same name and size gets this file.
    const offline = get().media.find((m) => !m.file && m.name === file.name && (m.size === file.size || m.size === 0));
    if (offline) {
      get().setMedia((list) => list.map((m) => (m.id === offline.id ? { ...m, file, handle: handles[i] ?? m.handle, size: file.size, lastModified: file.lastModified, status: kind === 'lut' ? 'ready' : 'probing' } : m)));
      void probeItem(offline.id);
      continue;
    }
    added.push(item);
  }
  if (!added.length) return;
  get().setMedia((list) => [...list, ...added]);
  await Promise.all(added.filter((m) => m.kind !== 'lut').map((m) => probeItem(m.id)));
  for (const m of added) void persistMedia(m.id);
  // First video on an empty timeline goes straight onto the timeline, like opening a video in the native app.
  const p = get().project;
  if (clips(p).length === 0 && layers(p).length === 0) {
    const firsts = added.map((m) => get().media.find((x) => x.id === m.id)!).filter((m) => m.status === 'ready' && (m.kind === 'video' || m.kind === 'image'));
    if (firsts.length) addToTimeline(firsts.map((m) => m.id));
    else {
      const audio = added.map((m) => get().media.find((x) => x.id === m.id)!).find((m) => m.status === 'ready' && m.kind === 'audio');
      if (audio && music(p).length === 0) addMusic(audio.id, 0);
    }
  }
}

async function probeItem(id: string) {
  const item = get().media.find((m) => m.id === id);
  if (!item?.file) return;
  try {
    const info = await probeMedia(item.file);
    const status: MediaItem['status'] = info.hasVideo && info.canDecodeVideo === false && item.kind === 'video' ? 'error' : 'ready';
    const error = status === 'error' ? t('This browser cannot decode {0} video. Convert the file to H.264 MP4 or VP9 WebM.', info.videoCodec ?? '?') : undefined;
    get().setMedia((list) => list.map((m) => (m.id === id ? { ...m, info, kind: info.kind === 'image' ? 'image' : info.hasVideo ? 'video' : 'audio', status, error } : m)));
    if (info.hasAudio && info.canDecodeAudio === false) {
      get().toast(t('The audio of {0} ({1}) cannot be decoded in this browser; it will be silent.', item.name, info.audioCodec ?? '?'), 'warning');
    }
    if (info.hdr) get().toast(t('{0} is HDR. It is shown and exported as SDR (colors may differ from an HDR display).', item.name), 'warning');
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    get().setMedia((list) => list.map((m) => (m.id === id ? { ...m, status: 'error', error: message === 'unsupported-container' ? t('Unsupported container or codec') : message } : m)));
  }
}

export async function persistMedia(id: string) {
  const s = get();
  const m = s.media.find((x) => x.id === id);
  if (!m) return;
  await db.putMedia({ id: m.id, projectId: s.projectId, name: m.name, size: m.size, lastModified: m.lastModified, type: m.type, info: m.info, handle: m.handle }).catch(() => undefined);
}

export async function removeMedia(id: string) {
  const s = get();
  const m = s.media.find((x) => x.id === id);
  if (!m) return;
  if (usageCount(s.project, m) > 0) { s.toast(t('This media is used on the timeline. Delete its clips first.'), 'error'); return; }
  if (m.file) forgetFile(m.file);
  s.setMedia((list) => list.filter((x) => x.id !== id));
  await db.deleteMedia(id).catch(() => undefined);
}

export function usageCount(p: Project, m: MediaItem): number {
  const paths = [...clips(p), ...layers(p).map((l) => l.clip)].map((c) => c.path).concat(music(p).map((x) => x.path));
  return paths.filter((path) => mediaForPath([m], path)).length;
}

/** Reconnect files whose permission was not yet granted (needs a user gesture). */
export async function reconnectMedia(): Promise<number> {
  let n = 0;
  for (const m of get().media) {
    if (m.file || !m.handle) continue;
    try {
      const handle = m.handle as FileSystemFileHandle & { requestPermission?: (o: { mode: string }) => Promise<string> };
      const state = handle.requestPermission ? await handle.requestPermission({ mode: 'read' }) : 'granted';
      if (state !== 'granted') continue;
      const file = await m.handle.getFile();
      get().setMedia((list) => list.map((x) => (x.id === m.id ? { ...x, file, status: 'ready', size: file.size } : x)));
      if (m.kind === 'lut') get().setLut(m.path, parseCube(await file.text()));
      n++;
    } catch { /* stays offline */ }
  }
  return n;
}

// ---------------------------------------------------------------- timeline

function clipFor(item: MediaItem): VideoClip {
  if (item.kind === 'image') {
    const c = newVideoClip(item.path, IMAGE_SOURCE_MS);
    return { ...c, sourceEnd: IMAGE_DEFAULT_MS };
  }
  return newVideoClip(item.path, Math.max(1, item.info?.duration ?? 1));
}

export function addToTimeline(ids: string[]) {
  const items = ids.map((id) => get().media.find((m) => m.id === id)).filter((m): m is MediaItem => !!m && m.status === 'ready');
  const visual = items.filter((m) => m.kind === 'video' || m.kind === 'image');
  const audio = items.filter((m) => m.kind === 'audio');
  if (visual.length) {
    const added = visual.map(clipFor);
    get().apply((p) => appendingClips(p, added), { select: { kind: 'clip', ids: [added[0].id] } });
  }
  for (const a of audio) addMusic(a.id, getLivePlayhead());
}

export function addAsOverlay(ids: string[]) {
  const items = ids.map((id) => get().media.find((m) => m.id === id)).filter((m): m is MediaItem => !!m && m.status === 'ready' && (m.kind === 'video' || m.kind === 'image'));
  if (!items.length) return;
  const list = items.map(clipFor);
  get().apply((p) => addingLayerTrack(p, list, Math.min(getLivePlayhead(), Math.max(0, p.duration))), { select: { kind: 'clip', ids: [list[0].id] } });
}

/**
 * Media dragged from the library onto the timeline. Audio becomes music at `at`; a video or image goes to the
 * end of the main track when dropped on it (or when the main track is empty), otherwise it starts a new
 * video track at `at`.
 */
export function dropMedia(id: string, target: 'main' | 'music' | 'track', at: number) {
  const item = get().media.find((m) => m.id === id);
  if (!item || item.status !== 'ready') return;
  const time = Math.max(0, Math.round(at));
  if (item.kind === 'audio') { addMusic(id, time); return; }
  if (item.kind !== 'video' && item.kind !== 'image') return;
  if (target === 'music' && item.info?.hasAudio) { addMusic(id, time); return; }
  if (target === 'main' || clips(get().project).length === 0) { addToTimeline([id]); return; }
  const list = [clipFor(item)];
  get().apply((p) => addingLayerTrack(p, list, time), { select: { kind: 'clip', ids: [list[0].id] } });
}

export function addMusic(id: string, at: number) {
  const item = get().media.find((m) => m.id === id);
  if (!item || (!item.info?.hasAudio)) { get().toast(t('This file has no audio track'), 'error'); return; }
  const m = { ...newMusic(item.path, Math.max(1, item.info.duration)), start: Math.max(0, Math.round(at)) };
  const p0 = get().project;
  if (p0.duration > 0 && m.start >= p0.duration) m.start = 0;
  m.lane = Math.max(-1, ...music(p0).map((x) => x.lane ?? 0)) + 1;
  get().apply((p) => replacingMusic(p, [...music(p), m]), { select: { kind: 'music', ids: [m.id] } });
}

/** Split whatever is selected (or under the playhead) at the playhead. */
export function splitAtPlayhead() {
  const s = get(), p = s.project, t0 = Math.round(getLivePlayhead());
  if (s.selection.kind === 'music' && s.selection.ids.length) { s.apply((q) => cuttingMusic(q, s.selection.ids[0], t0)); return; }
  if (s.selection.kind === 'cue' && s.selection.ids.length) { splitCue(s.selection.ids[0], t0); return; }
  const id = s.selection.kind === 'clip' ? s.selection.ids[0] : placements(p).find((pl) => pl.start < t0 && t0 < pl.start + clipDuration(pl.clip))?.clip.id;
  if (!id) { s.toast(t('Select a clip under the playhead to split'), 'info'); return; }
  if (layers(p).some((l) => l.clip.id === id)) s.apply((q) => cuttingLayer(q, id, t0));
  else s.apply((q) => splittingClip(q, id, t0));
}

export function deleteSelection(ripple = true) {
  const s = get(), sel = s.selection;
  if (!sel.ids.length) return;
  if (sel.kind === 'clip') {
    s.apply((p) => sel.ids.reduce((q, id) => {
      if (layers(q).some((l) => l.clip.id === id)) return removingLayer(q, id);
      if (ripple) return rippleRemovingClip(q, id);
      // Lift: keep later clips in place by turning the removed duration into a gap.
      const list = clips(q), i = list.findIndex((c) => c.id === id);
      if (i < 0) return q;
      const removed = clipDuration(list[i]) + (list[i].timelineGap ?? 0) - (i > 0 ? list[i].transition : 0);
      const next = list[i + 1];
      if (!next) return removingClip(q, id);
      const kept = list.filter((c) => c.id !== id).map((c) => (c.id === next.id ? { ...c, transition: 0, timelineGap: (c.timelineGap ?? 0) + removed - c.transition } : c));
      if (i === 0) kept[0] = { ...kept[0], transition: 0 };
      return replacingClips(q, kept);
    }, p), { select: { kind: 'none', ids: [] } });
  } else if (sel.kind === 'music') {
    s.apply((p) => replacingMusic(p, music(p).filter((m) => !sel.ids.includes(m.id))), { select: { kind: 'none', ids: [] } });
  } else if (sel.kind === 'cue') {
    s.apply((p) => {
      if (p.cues.some((c) => sel.ids.includes(c.id) && isCueLocked(p, c))) throw new Error(t('This subtitle row is locked'));
      const next = { ...p, cues: p.cues.filter((c) => !sel.ids.includes(c.id)) };
      validate(next);
      return next;
    }, { select: { kind: 'none', ids: [] } });
  }
}

export function duplicateSelection() {
  const s = get(), sel = s.selection;
  if (sel.kind !== 'clip' || !sel.ids.length) return;
  const id = sel.ids[0];
  const p = s.project;
  const index = clips(p).findIndex((c) => c.id === id);
  if (index >= 0) { s.apply((q) => insertingCopy(q, id, index + 1)); return; }
  const layer = layers(p).find((l) => l.clip.id === id);
  if (layer) {
    const copy = { ...layer, clip: { ...structuredClone(layer.clip), id: newId() }, start: layer.start + clipDuration(layer.clip) };
    s.apply((q) => replacingLayers(q, [...layers(q), copy]), { select: { kind: 'clip', ids: [copy.clip.id] } });
  }
}

// ---------------------------------------------------------------- subtitles

export function splitCue(id: string, at: number) {
  get().apply((p) => {
    const cue = p.cues.find((c) => c.id === id);
    if (!cue || !(at > cue.start && at < cue.end)) throw new Error(t('Place the playhead inside the subtitle to split it'));
    const text = cue.text;
    const words = text.split(/(\s+)/);
    const ratio = (at - cue.start) / (cue.end - cue.start);
    let left = text, right = text;
    if (words.length > 2) {
      const cut = Math.max(1, Math.round((words.length * ratio) / 2) * 2);
      left = words.slice(0, cut).join('').trim() || text; right = words.slice(cut).join('').trim() || text;
    } else if ([...text].length > 1) {
      const chars = [...text], cut = Math.max(1, Math.min(chars.length - 1, Math.round(chars.length * ratio)));
      left = chars.slice(0, cut).join(''); right = chars.slice(cut).join('');
    }
    const a: Cue = { ...cue, end: at, text: left };
    const b: Cue = { ...cue, id: newId(), start: at, text: right };
    const next = { ...p, cues: p.cues.flatMap((c) => (c.id === id ? [a, b] : [c])) };
    validate(next);
    return next;
  });
}

export function mergeCues(ids: string[]) {
  get().apply((p) => {
    const sel = p.cues.filter((c) => ids.includes(c.id)).sort((a, b) => a.start - b.start);
    if (sel.length < 2) throw new Error(t('Select two or more subtitles of the same row'));
    const row = sel[0];
    if (!sel.every((c) => c.language === row.language && c.trackID === row.trackID)) throw new Error(t('Select two or more subtitles of the same row'));
    const joiner = row.language === 'zh' ? '' : ' ';
    const merged: Cue = { ...row, end: sel[sel.length - 1].end, text: sel.map((c) => c.text).join(joiner) };
    const between = p.cues.filter((c) => c.language === row.language && c.trackID === row.trackID && c.start >= merged.start && c.end <= merged.end);
    const removed = new Set(between.map((c) => c.id));
    const next = { ...p, cues: [...p.cues.filter((c) => !removed.has(c.id)), merged] };
    validate(next);
    return next;
  }, { select: { kind: 'cue', ids: [ids[0]] } });
}

export function addSubtitle(language: Language, trackID?: string) {
  const s = get();
  let cue: Cue | undefined;
  s.apply((p) => {
    cue = newCue(p, language, Math.round(getLivePlayhead()), trackID);
    const next = { ...p, cues: [...p.cues, cue] };
    if (language === 'en') next.showEnglish = true;
    validate(next);
    return next;
  });
  if (cue) s.select({ kind: 'cue', ids: [cue.id] });
}

export function updateCue(id: string, patch: Partial<Cue>) {
  get().apply((p) => {
    const next = { ...p, cues: p.cues.map((c) => (c.id === id ? { ...c, ...patch } : c)) };
    validate(next);
    return next;
  });
}

export function offsetCues(ids: string[] | 'all', language: Language | undefined, deltaMs: number) {
  get().apply((p) => {
    const hit = (c: Cue) => (ids === 'all' ? language === undefined || (c.language === language && !c.trackID) : ids.includes(c.id));
    const next = { ...p, cues: p.cues.map((c) => (hit(c) ? { ...c, start: c.start + deltaMs, end: c.end + deltaMs } : c)).filter((c) => c.end > 0).map((c) => ({ ...c, start: Math.max(0, c.start), end: Math.min(p.duration, c.end) })).filter((c) => c.end > c.start) };
    validate(next);
    return next;
  });
}

export function searchReplace(find: string, replace: string, language?: Language, regex = false): number {
  let count = 0;
  get().apply((p) => {
    let pattern: RegExp;
    try { pattern = regex ? new RegExp(find, 'g') : new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'); } catch { throw new Error(t('Invalid search pattern')); }
    const next = { ...p, cues: p.cues.map((c) => {
      if (language && c.language !== language) return c;
      const text = c.text.replace(pattern, () => { count++; return replace; });
      return text === c.text ? c : { ...c, text };
    }) };
    if (next.cues.some((c) => !c.text.trim())) throw new Error(t('Replacing would leave an empty subtitle'));
    validate(next);
    return count ? next : p;
  });
  return count;
}

/** Copy every subtitle of `from` into a new text track (a duplicate row that can be restyled). */
export function duplicateLanguageToTrack(from: Language, name: string) {
  get().apply((p) => {
    const track = { id: newId(), name, style: { ...styleFor(p, { id: '', language: from, start: 0, end: 0, text: '' }), y: 0.6 } };
    const copies = p.cues.filter((c) => c.language === from && !c.trackID).map((c) => ({ ...c, id: newId(), trackID: track.id, style: undefined }));
    const next = { ...p, textTracks: [...tracks(p), track], cues: [...p.cues, ...copies] };
    validate(next);
    return next;
  });
}

export async function importSubtitleFile(file: File, language?: Language) {
  const text = await file.text();
  const lang = language ?? guessLanguage(file.name, text);
  const parsed = parseSubtitlesLenient(text, lang);
  if (!parsed.cues.length) { get().toast(t('No subtitles found in {0}', file.name), 'error'); return; }
  const ok = get().apply((p) => {
    const duration = Math.max(p.duration, ...parsed.cues.map((c) => c.end));
    const kept = p.cues.filter((c) => !(c.language === lang && !c.trackID));
    const removed = (p.removedSubtitleLanguages ?? []).filter((l) => l !== lang);
    const next: Project = { ...p, duration: p.duration > 0 ? p.duration : duration, cues: [...kept, ...parsed.cues.filter((c) => p.duration <= 0 || c.start < p.duration).map((c) => ({ ...c, end: p.duration > 0 ? Math.min(c.end, p.duration) : c.end }))] };
    if (removed.length) next.removedSubtitleLanguages = removed; else delete next.removedSubtitleLanguages;
    if (lang === 'en') next.showEnglish = true;
    if (lang === 'fr') next.showFrench = true;
    if (lang === 'zh') next.showChinese = true;
    validate(next);
    return next;
  });
  if (ok) {
    const name = { fr: t('French'), en: t('English'), zh: t('Chinese') }[lang];
    let msg = t('Imported {0} subtitles ({1})', parsed.cues.length, name);
    if (parsed.adjusted) msg += ` · ${t('{0} overlapping entries adjusted', parsed.adjusted)}`;
    if (parsed.skipped) msg += ` · ${t('{0} invalid entries skipped', parsed.skipped)}`;
    get().toast(msg, parsed.skipped ? 'warning' : 'success');
  }
}

export function subtitleExport(format: 'srt' | 'vtt', language: Language, secondary?: Language): { name: string; text: string } {
  const p = get().project;
  const pick = (l: Language) => p.cues.filter((c) => c.language === l && !c.trackID).sort((a, b) => a.start - b.start);
  const base = (get().projectName || 'subtitles').replace(/[\\/:*?"<>|]+/g, '_');
  if (secondary) return { name: `${base}.${language}-${secondary}.srt`, text: encodeBilingualSRT(pick(language), pick(secondary)) };
  return { name: `${base}.${language}.${format}`, text: format === 'srt' ? encodeSRT(pick(language)) : encodeVTT(pick(language)) };
}

// ---------------------------------------------------------------- projects

export async function openProjectFile(file: File) {
  try {
    const project = parseProjectText(await file.text());
    const id = project.web?.projectID ?? newId();
    autosaveController.cancel();
    clearAnalysisCaches();
    get().replaceProject(project, { id, name: project.web?.name ?? file.name.replace(/\.(frzh|json)$/i, ''), savedJson: JSON.stringify(project) });
    get().setMedia(() => mediaPlaceholders(project));
    get().toast(t('Project opened. Import or relink its media files to see them.'), 'info');
  } catch (e) {
    get().toast(e instanceof EditError ? tc(e.key, e.args) : e instanceof Error ? e.message : String(e), 'error');
  }
}

/** Offline media entries for every path referenced by a project that is not in the library. */
export function mediaPlaceholders(p: Project, existing: MediaItem[] = []): MediaItem[] {
  const paths = new Set([...clips(p), ...layers(p).map((l) => l.clip)].map((c) => c.path).concat(music(p).map((m) => m.path)).concat(p.cover?.imagePath ? [p.cover.imagePath] : []).concat(clips(p).concat(layers(p).map((l) => l.clip)).flatMap((c) => (c.look?.path ? [c.look.path] : []))));
  const out = [...existing];
  for (const path of paths) {
    if (mediaForPath(out, path)) continue;
    const name = path.split(/[\\/]/).pop() ?? path;
    const local = /^local:([0-9A-F-]{36})\//i.exec(path);
    out.push({ id: local ? local[1].toUpperCase() : newId(), path, name, size: 0, lastModified: 0, type: '', kind: kindFromName(name) ?? 'video', status: 'offline' });
  }
  return out;
}

export function projectJson(): string {
  const s = get();
  const p: Project = { ...s.project, web: { ...s.project.web, projectID: s.projectId, name: s.projectName || undefined } };
  return encodeProject(p);
}

function hasProjectContent(s: ReturnType<typeof get>): boolean {
  return Boolean(s.projectName || clips(s.project).length || layers(s.project).length || s.project.cues.length || music(s.project).length);
}

async function persistCurrentProject(): Promise<boolean> {
  const s = get();
  const previouslySaved = Boolean(s.savedJson || s.lastSavedAt);
  if (!hasProjectContent(s) && !previouslySaved) return false;
  const snapshot = { project: s.project, projectId: s.projectId, projectName: s.projectName };
  const json = encodeProject({
    ...snapshot.project,
    web: { ...snapshot.project.web, projectID: snapshot.projectId, name: snapshot.projectName || undefined },
  });
  s.setSaveState({ saveStatus: 'saving', saveError: null });
  try {
    const now = Date.now();
    await db.setKv('lastProject', snapshot.projectId);
    await db.putProject({ id: snapshot.projectId, name: snapshot.projectName, json, updatedAt: now, savedAt: now });
    get().markSaved(snapshot, now);
    return true;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (get().projectId === snapshot.projectId) {
      get().setSaveState({ saveStatus: 'error', saveError: msg });
    }
    return false;
  }
}

export const autosaveController = new AutosaveController({ persist: persistCurrentProject });

export async function autosave(): Promise<boolean> {
  return autosaveController.flush();
}

export async function loadStoredProject(id: string) {
  const record = await db.getProject(id);
  if (!record) return;
  autosaveController.cancel();
  clearAnalysisCaches();
  const project = parseProjectText(record.json);
  get().replaceProject(project, { id: record.id, name: record.name, savedJson: JSON.stringify(project), savedAt: record.savedAt ?? record.updatedAt });
  const stored = await db.mediaFor(id);
  const items: MediaItem[] = [];
  for (const r of stored) {
    let file: File | undefined;
    let status: MediaItem['status'] = 'offline';
    if (r.handle) {
      try {
        const h = r.handle as FileSystemFileHandle & { queryPermission?: (o: { mode: string }) => Promise<string> };
        const state = h.queryPermission ? await h.queryPermission({ mode: 'read' }) : 'granted';
        if (state === 'granted') { file = await r.handle.getFile(); status = 'ready'; } else status = 'permission';
      } catch { status = 'offline'; }
    }
    const kind = r.info?.kind ?? kindFromName(r.name) ?? 'video';
    items.push({ id: r.id, path: `local:${r.id}/${r.name}`, name: r.name, size: r.size, lastModified: r.lastModified, type: r.type, kind, info: r.info, handle: r.handle, file, status });
    if (file && kind === 'lut') get().setLut(`local:${r.id}/${r.name}`, parseCube(await file.text()));
  }
  get().setMedia(() => mediaPlaceholders(project, items));
  await db.setKv('lastProject', id);
}

export function newEmptyProject() {
  autosaveController.cancel();
  clearAnalysisCaches();
  get().replaceProject(newProject(), { id: newId(), name: '' });
  get().setMedia(() => []);
}

export function activeCueAtPlayhead(): Cue | undefined {
  const s = get();
  return activeCues(s.project, getLivePlayhead())[0];
}

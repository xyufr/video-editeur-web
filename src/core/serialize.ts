// Reading and writing `.frzh` project JSON. Input is untrusted: every field is type-checked, IDs are normalized
// to upper-case UUIDs, unknown keys are preserved (so newer native fields survive a round trip through the web
// app), and the result goes through the same `validate` as every edit.
import { standardStyle } from './style';
import type {
  BackgroundMusic, ClipEffects, ColorLook, Cue, GenerationLanguages, Language, Project, RGBA, SpeedPoint, SubtitleStyle,
  TextTrack, VideoClip, VideoCover, VideoCrop, VideoEraseRegion, VideoFrameRect, VideoLayer, ClipTransform, WebProjectInfo,
} from './types';
import { EditError } from './util';
import { validate } from './validate';

type Obj = Record<string, unknown>;
const bad = (what: string) => new EditError('无法读取工程文件：{0}', [what]);
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const DANGEROUS = new Set(['__proto__', 'constructor', 'prototype']);

function obj(v: unknown, what: string): Obj {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw bad(what);
  return v as Obj;
}
function num(o: Obj, k: string, what: string): number {
  const v = o[k];
  if (typeof v !== 'number' || !Number.isFinite(v)) throw bad(`${what}.${k}`);
  return v;
}
function int(o: Obj, k: string, what: string): number {
  const v = num(o, k, what);
  if (!Number.isInteger(v)) throw bad(`${what}.${k}`);
  return v;
}
const optNum = (o: Obj, k: string, what: string) => (o[k] === undefined || o[k] === null ? undefined : num(o, k, what));
const optInt = (o: Obj, k: string, what: string) => (o[k] === undefined || o[k] === null ? undefined : int(o, k, what));
function str(o: Obj, k: string, what: string): string {
  const v = o[k];
  if (typeof v !== 'string') throw bad(`${what}.${k}`);
  return v;
}
const optStr = (o: Obj, k: string, what: string) => (o[k] === undefined || o[k] === null ? undefined : str(o, k, what));
function bool(o: Obj, k: string, what: string): boolean {
  const v = o[k];
  if (typeof v !== 'boolean') throw bad(`${what}.${k}`);
  return v;
}
const optBool = (o: Obj, k: string, what: string) => (o[k] === undefined || o[k] === null ? undefined : bool(o, k, what));
function id(o: Obj, k: string, what: string): string {
  const v = str(o, k, what);
  if (!UUID.test(v)) throw bad(`${what}.${k}`);
  return v.toUpperCase();
}
const optId = (o: Obj, k: string, what: string) => (o[k] === undefined || o[k] === null ? undefined : id(o, k, what));
function arr(o: Obj, k: string, what: string): unknown[] {
  const v = o[k];
  if (!Array.isArray(v)) throw bad(`${what}.${k}`);
  return v;
}
const optArr = (o: Obj, k: string, what: string) => (o[k] === undefined || o[k] === null ? undefined : arr(o, k, what));
function oneOf<T extends string>(o: Obj, k: string, values: readonly T[], what: string): T {
  const v = str(o, k, what);
  if (!values.includes(v as T)) throw bad(`${what}.${k}`);
  return v as T;
}
const optOneOf = <T extends string>(o: Obj, k: string, values: readonly T[], what: string) =>
  (o[k] === undefined || o[k] === null ? undefined : oneOf(o, k, values, what));

/** Copies keys this decoder does not know, so unknown fields survive a round trip. */
function extras(o: Obj, known: readonly string[]): Obj {
  const out: Obj = {};
  for (const key of Object.keys(o)) if (!known.includes(key) && !DANGEROUS.has(key)) out[key] = o[key];
  return out;
}

function defined<T extends object>(value: T): T {
  for (const k of Object.keys(value) as (keyof T)[]) if (value[k] === undefined) delete value[k];
  return value;
}

const LANGS: readonly Language[] = ['fr', 'zh', 'en'];

function rgba(v: unknown, what: string): RGBA {
  const o = obj(v, what);
  return { r: num(o, 'r', what), g: num(o, 'g', what), b: num(o, 'b', what), a: num(o, 'a', what) };
}
const optRgba = (o: Obj, k: string, what: string) => (o[k] === undefined || o[k] === null ? undefined : rgba(o[k], `${what}.${k}`));

const STYLE_KEYS = ['alignment', 'font', 'size', 'width', 'color', 'outline', 'outlineWidth', 'background', 'readability', 'bold', 'italic', 'effect', 'effectColor', 'showTypewriterCursor', 'x', 'y', 'lineSpacing', 'letterSpacing', 'opacity', 'shadow', 'safeMargin'] as const;
const EFFECTS = ['gradient', 'neon', 'extrude', 'doubleOutline', 'hardShadow', 'chrome', 'duotone', 'rainbow', 'chromatic', 'sticker', 'echo', 'marker', 'sheen', 'pulse', 'bounce', 'karaoke', 'floatTrail', 'typewriter'] as const;

function style(v: unknown, what: string): SubtitleStyle {
  const o = obj(v, what);
  return defined({
    ...extras(o, STYLE_KEYS),
    alignment: optOneOf(o, 'alignment', ['left', 'center', 'right'] as const, what),
    font: str(o, 'font', what),
    size: num(o, 'size', what),
    width: optNum(o, 'width', what),
    color: rgba(o.color, `${what}.color`),
    outline: rgba(o.outline, `${what}.outline`),
    outlineWidth: num(o, 'outlineWidth', what),
    background: rgba(o.background, `${what}.background`),
    readability: optBool(o, 'readability', what),
    bold: optBool(o, 'bold', what),
    italic: optBool(o, 'italic', what),
    effect: optOneOf(o, 'effect', EFFECTS, what),
    effectColor: optRgba(o, 'effectColor', what),
    showTypewriterCursor: optBool(o, 'showTypewriterCursor', what),
    x: num(o, 'x', what),
    y: num(o, 'y', what),
    lineSpacing: optNum(o, 'lineSpacing', what),
    letterSpacing: optNum(o, 'letterSpacing', what),
    opacity: optNum(o, 'opacity', what),
    shadow: optNum(o, 'shadow', what),
    safeMargin: optNum(o, 'safeMargin', what),
  } as SubtitleStyle);
}

function cue(v: unknown, what: string): Cue {
  const o = obj(v, what);
  return defined({
    ...extras(o, ['id', 'trackID', 'language', 'start', 'end', 'text', 'style', 'sourceID']),
    id: id(o, 'id', what),
    trackID: optId(o, 'trackID', what),
    language: oneOf(o, 'language', LANGS, what),
    start: int(o, 'start', what),
    end: int(o, 'end', what),
    text: str(o, 'text', what),
    style: o.style === undefined || o.style === null ? undefined : style(o.style, `${what}.style`),
    sourceID: optId(o, 'sourceID', what),
  } as Cue);
}

function effects(v: unknown, what: string): ClipEffects {
  const o = obj(v ?? {}, what);
  const val = (k: string, d: number) => optNum(o, k, what) ?? d;
  return defined({
    ...extras(o, ['brightness', 'contrast', 'saturation', 'fadeIn', 'fadeOut', 'exposure', 'gamma', 'temperature', 'tint', 'highlights', 'shadows', 'grayscale', 'sepia', 'blur', 'sharpen', 'vignette']),
    brightness: val('brightness', 0), contrast: val('contrast', 1), saturation: val('saturation', 1),
    fadeIn: optInt(o, 'fadeIn', what) ?? 0, fadeOut: optInt(o, 'fadeOut', what) ?? 0,
    exposure: optNum(o, 'exposure', what), gamma: optNum(o, 'gamma', what), temperature: optNum(o, 'temperature', what),
    tint: optNum(o, 'tint', what), highlights: optNum(o, 'highlights', what), shadows: optNum(o, 'shadows', what),
    grayscale: optNum(o, 'grayscale', what), sepia: optNum(o, 'sepia', what), blur: optNum(o, 'blur', what),
    sharpen: optNum(o, 'sharpen', what), vignette: optNum(o, 'vignette', what),
  } as ClipEffects);
}

const rect = (v: unknown, what: string): VideoFrameRect => { const o = obj(v, what); return { x: num(o, 'x', what), y: num(o, 'y', what), width: num(o, 'width', what), height: num(o, 'height', what) }; };

function region(v: unknown, what: string): VideoEraseRegion {
  const o = obj(v, what);
  return defined({
    id: id(o, 'id', what), x: num(o, 'x', what), y: num(o, 'y', what), width: num(o, 'width', what), height: num(o, 'height', what),
    sourceStart: int(o, 'sourceStart', what), sourceEnd: int(o, 'sourceEnd', what), color: optRgba(o, 'color', what),
    fill: optOneOf(o, 'fill', ['smart', 'patch', 'solid', 'blur', 'pixelate'] as const, what),
  } as VideoEraseRegion);
}

function look(v: unknown, what: string): ColorLook {
  const o = obj(v, what);
  return defined({
    builtIn: optOneOf(o, 'builtIn', ['aiPolish', 'logRestore', 'tealOrange', 'warmFilm', 'coolBlue', 'vivid', 'fadedMatte', 'blackWhite'] as const, what),
    path: optStr(o, 'path', what), intensity: num(o, 'intensity', what),
  } as ColorLook);
}

function transform(v: unknown, what: string): ClipTransform {
  const o = obj(v, what);
  return defined({ x: num(o, 'x', what), y: num(o, 'y', what), scale: num(o, 'scale', what), rotation: num(o, 'rotation', what), flipH: optBool(o, 'flipH', what), flipV: optBool(o, 'flipV', what), opacity: optNum(o, 'opacity', what) });
}

const CLIP_KEYS = ['id', 'path', 'sourceDuration', 'sourceStart', 'sourceEnd', 'timelineGap', 'transition', 'effects', 'eraseRegions', 'frame', 'crop', 'look', 'speed', 'speedRamp', 'transform', 'transitionKind', 'reverse', 'volume'] as const;

function clip(v: unknown, what: string): VideoClip {
  const o = obj(v, what);
  const crop = o.crop === undefined || o.crop === null ? undefined : (() => { const c = obj(o.crop, `${what}.crop`); return { top: num(c, 'top', what), bottom: num(c, 'bottom', what), left: num(c, 'left', what), right: num(c, 'right', what) } as VideoCrop; })();
  return defined({
    ...extras(o, CLIP_KEYS),
    id: id(o, 'id', what),
    path: str(o, 'path', what),
    sourceDuration: int(o, 'sourceDuration', what),
    sourceStart: int(o, 'sourceStart', what),
    sourceEnd: int(o, 'sourceEnd', what),
    timelineGap: optInt(o, 'timelineGap', what),
    transition: optInt(o, 'transition', what) ?? 0,
    effects: effects(o.effects, `${what}.effects`),
    eraseRegions: optArr(o, 'eraseRegions', what)?.map((r, i) => region(r, `${what}.eraseRegions[${i}]`)),
    frame: o.frame === undefined || o.frame === null ? undefined : rect(o.frame, `${what}.frame`),
    crop,
    look: o.look === undefined || o.look === null ? undefined : look(o.look, `${what}.look`),
    speed: optNum(o, 'speed', what),
    speedRamp: optArr(o, 'speedRamp', what)?.map((p, i) => { const q = obj(p, `${what}.speedRamp[${i}]`); return { time: int(q, 'time', what), speed: num(q, 'speed', what) } as SpeedPoint; }),
    transform: o.transform === undefined || o.transform === null ? undefined : transform(o.transform, `${what}.transform`),
    transitionKind: optOneOf(o, 'transitionKind', ['dissolve', 'fadeBlack', 'fadeWhite', 'slide', 'zoom'] as const, what),
    reverse: optBool(o, 'reverse', what),
    volume: optNum(o, 'volume', what),
  } as VideoClip);
}

function layer(v: unknown, what: string): VideoLayer {
  const o = obj(v, what);
  return defined({
    ...extras(o, ['clip', 'start', 'trackID', 'x', 'y', 'scale', 'locked', 'hidden', 'muted']),
    clip: clip(o.clip, `${what}.clip`),
    start: int(o, 'start', what),
    trackID: optId(o, 'trackID', what),
    x: optNum(o, 'x', what) ?? 0.5, y: optNum(o, 'y', what) ?? 0.5, scale: optNum(o, 'scale', what) ?? 1,
    locked: optBool(o, 'locked', what),
    hidden: optBool(o, 'hidden', what) ?? false,
    muted: optBool(o, 'muted', what) ?? false,
  } as VideoLayer);
}

function musicItem(v: unknown, what: string): BackgroundMusic {
  const o = obj(v, what);
  return defined({
    ...extras(o, ['id', 'path', 'sourceDuration', 'sourceStart', 'sourceEnd', 'start', 'volume', 'fadeIn', 'fadeOut', 'lane']),
    id: id(o, 'id', what), path: str(o, 'path', what), sourceDuration: int(o, 'sourceDuration', what),
    sourceStart: optInt(o, 'sourceStart', what) ?? 0, sourceEnd: int(o, 'sourceEnd', what), start: optInt(o, 'start', what) ?? 0,
    volume: optNum(o, 'volume', what) ?? 0.3, fadeIn: optInt(o, 'fadeIn', what), fadeOut: optInt(o, 'fadeOut', what), lane: optInt(o, 'lane', what),
  } as BackgroundMusic);
}

function textTrack(v: unknown, what: string): TextTrack {
  const o = obj(v, what);
  return defined({ id: id(o, 'id', what), name: str(o, 'name', what), style: style(o.style, `${what}.style`), locked: optBool(o, 'locked', what), hidden: optBool(o, 'hidden', what) });
}

function web(v: unknown): WebProjectInfo | undefined {
  if (v === undefined || v === null) return undefined;
  const o = obj(v, 'web');
  const fr = o.frameRate === undefined ? undefined : (() => { const f = obj(o.frameRate, 'web.frameRate'); return { num: int(f, 'num', 'web.frameRate'), den: int(f, 'den', 'web.frameRate') }; })();
  const cs = o.canvasSize === undefined ? undefined : (() => { const f = obj(o.canvasSize, 'web.canvasSize'); return { width: int(f, 'width', 'web.canvasSize'), height: int(f, 'height', 'web.canvasSize') }; })();
  return defined({
    projectID: optStr(o, 'projectID', 'web'), name: optStr(o, 'name', 'web'), frameRate: fr, canvasSize: cs,
    inPoint: optInt(o, 'inPoint', 'web'), outPoint: optInt(o, 'outPoint', 'web'),
    mutedMusic: optBool(o, 'mutedMusic', 'web'), lockedMusic: optBool(o, 'lockedMusic', 'web'),
    hideEmptyMainTrack: optBool(o, 'hideEmptyMainTrack', 'web'), hideEmptyMusicTrack: optBool(o, 'hideEmptyMusicTrack', 'web'),
  });
}

const PROJECT_KEYS = ['backgroundMusic', 'playbackRate', 'muteVideoAudio', 'lockVideoTrack', 'hideVideoTrack', 'videoClips', 'videoLayers', 'canvasAspect', 'canvasRatio', 'cover', 'textTracks', 'version', 'videoPath', 'duration', 'cues', 'frenchStyle', 'chineseStyle', 'englishStyle', 'showEnglish', 'generationLanguages', 'removedSubtitleLanguages', 'lockedSubtitleLanguages', 'showFrench', 'showChinese', 'web'] as const;

/** Decodes and validates project JSON from the native app or the web app. Throws EditError on any problem. */
export function decodeProject(input: unknown): Project {
  const o = obj(input, 'project');
  const langs = (k: string) => optArr(o, k, 'project')?.map((x) => { if (!LANGS.includes(x as Language)) throw bad(k); return x as Language; });
  const gl = o.generationLanguages === undefined || o.generationLanguages === null ? undefined : (() => {
    const g = obj(o.generationLanguages, 'generationLanguages');
    return { source: oneOf(g, 'source', LANGS, 'generationLanguages'), target: oneOf(g, 'target', LANGS, 'generationLanguages') } as GenerationLanguages;
  })();
  const cover = o.cover === undefined || o.cover === null ? undefined : (() => {
    const c = obj(o.cover, 'cover');
    return defined({ time: optInt(c, 'time', 'cover'), imagePath: optStr(c, 'imagePath', 'cover'), replacesPicture: optBool(c, 'replacesPicture', 'cover') }) as VideoCover;
  })();
  const project: Project = defined({
    ...extras(o, PROJECT_KEYS),
    backgroundMusic: optArr(o, 'backgroundMusic', 'project')?.map((m, i) => musicItem(m, `backgroundMusic[${i}]`)),
    playbackRate: optNum(o, 'playbackRate', 'project'),
    muteVideoAudio: optBool(o, 'muteVideoAudio', 'project'),
    lockVideoTrack: optBool(o, 'lockVideoTrack', 'project'),
    hideVideoTrack: optBool(o, 'hideVideoTrack', 'project'),
    videoClips: optArr(o, 'videoClips', 'project')?.map((c, i) => clip(c, `videoClips[${i}]`)),
    videoLayers: optArr(o, 'videoLayers', 'project')?.map((l, i) => layer(l, `videoLayers[${i}]`)),
    canvasAspect: optOneOf(o, 'canvasAspect', ['fitVideos', 'source', 'portrait', 'landscape', 'square'] as const, 'project'),
    canvasRatio: optNum(o, 'canvasRatio', 'project'),
    cover,
    textTracks: optArr(o, 'textTracks', 'project')?.map((t, i) => textTrack(t, `textTracks[${i}]`)),
    version: int(o, 'version', 'project'),
    videoPath: optStr(o, 'videoPath', 'project') ?? '',
    duration: int(o, 'duration', 'project'),
    cues: arr(o, 'cues', 'project').map((c, i) => cue(c, `cues[${i}]`)),
    frenchStyle: o.frenchStyle === undefined ? standardStyle('fr') : style(o.frenchStyle, 'frenchStyle'),
    chineseStyle: o.chineseStyle === undefined ? standardStyle('zh') : style(o.chineseStyle, 'chineseStyle'),
    englishStyle: o.englishStyle === undefined || o.englishStyle === null ? undefined : style(o.englishStyle, 'englishStyle'),
    showEnglish: optBool(o, 'showEnglish', 'project'),
    generationLanguages: gl,
    removedSubtitleLanguages: langs('removedSubtitleLanguages'),
    lockedSubtitleLanguages: langs('lockedSubtitleLanguages'),
    showFrench: optBool(o, 'showFrench', 'project') ?? true,
    showChinese: optBool(o, 'showChinese', 'project') ?? true,
    web: web(o.web),
  } as Project);
  validate(project);
  return project;
}

export function parseProjectText(text: string): Project {
  let json: unknown;
  try { json = JSON.parse(text); } catch { throw bad('JSON'); }
  return decodeProject(json);
}

/** Pretty-printed JSON with sorted keys (like the native encoder's `.sortedKeys`). */
export function encodeProject(p: Project): string {
  validate(p);
  const sortKeys = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (v && typeof v === 'object') {
      const out: Obj = {};
      for (const k of Object.keys(v as Obj).sort()) { const x = (v as Obj)[k]; if (x !== undefined) out[k] = sortKeys(x); }
      return out;
    }
    return v;
  };
  return JSON.stringify(sortKeys(p), null, 2);
}

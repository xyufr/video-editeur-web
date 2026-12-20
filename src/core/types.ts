// Project data model, field-for-field compatible with the native `.frzh` JSON (SubtitleCore/Project.swift and
// friends). Times are integer milliseconds and intervals are half-open [start, end). IDs are UUID strings,
// written in upper case like Swift's `UUID.uuidString`. Optional fields are omitted when unset so that
// projects written here can still be decoded by the native app (Swift's decoder ignores unknown keys, and
// web-only extensions are always optional).

export type Language = 'fr' | 'zh' | 'en';
export const LANGUAGES: readonly Language[] = ['fr', 'zh', 'en'];

export interface GenerationLanguages {
  source: Language;
  target: Language;
}

export interface RGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

export type SubtitleAlignment = 'left' | 'center' | 'right';

export type SubtitleEffect =
  | 'gradient'
  | 'neon'
  | 'extrude'
  | 'doubleOutline'
  | 'hardShadow'
  | 'chrome'
  | 'duotone'
  | 'rainbow'
  | 'chromatic'
  | 'sticker'
  | 'echo'
  | 'marker'
  | 'sheen'
  | 'pulse'
  | 'bounce'
  | 'karaoke'
  | 'floatTrail'
  | 'typewriter';

export interface SubtitleStyle {
  alignment?: SubtitleAlignment;
  font: string;
  /** Font size in a 1080-pixel-high reference frame. */
  size: number;
  /** Normalized text-box width; undefined keeps automatic layout. */
  width?: number;
  color: RGBA;
  outline: RGBA;
  outlineWidth: number;
  background: RGBA;
  readability?: boolean;
  bold?: boolean;
  italic?: boolean;
  effect?: SubtitleEffect;
  effectColor?: RGBA;
  showTypewriterCursor?: boolean;
  /** Center anchor, normalized in the visible video; y increases upwards. */
  x: number;
  y: number;
  // ---- web extensions (optional, ignored by the native app) ----
  /** Extra line spacing as a fraction of the font size (0 = font default). */
  lineSpacing?: number;
  /** Letter spacing in reference pixels (1080p frame). */
  letterSpacing?: number;
  /** Text opacity 0–1 (multiplies colours). */
  opacity?: number;
  /** Drop shadow strength 0–1 (independent of readability). */
  shadow?: number;
  /** Normalized safe margin kept from picture edges (0–0.2). */
  safeMargin?: number;
}

export interface Cue {
  id: string;
  trackID?: string;
  language: Language;
  start: number;
  end: number;
  text: string;
  style?: SubtitleStyle;
  /** Web extension: ID of the source cue this translation was produced from. */
  sourceID?: string;
  /** Web extension: the machine translation as generated; text ≠ mt means the user edited it. */
  mt?: string;
  /** Web extension: what a person should check in this machine translation (unknown, truncated, …). */
  review?: string[];
}

export interface TextTrack {
  id: string;
  name: string;
  style: SubtitleStyle;
  locked?: boolean;
  hidden?: boolean;
}

export interface ClipEffects {
  brightness: number;
  contrast: number;
  saturation: number;
  fadeIn: number;
  fadeOut: number;
  // ---- web extensions ----
  exposure?: number; // stops, -2…2
  gamma?: number; // 0.2…3
  temperature?: number; // -1…1
  tint?: number; // -1…1
  highlights?: number; // -1…1
  shadows?: number; // -1…1
  grayscale?: number; // 0…1
  sepia?: number; // 0…1
  blur?: number; // 0…1 (relative to frame height)
  sharpen?: number; // 0…1
  vignette?: number; // 0…1
}

export type EraseFill = 'smart' | 'patch' | 'solid' | 'blur' | 'pixelate';

export interface VideoEraseRegion {
  id: string;
  /** Normalized output-frame coordinates, origin at bottom left. */
  x: number;
  y: number;
  width: number;
  height: number;
  sourceStart: number;
  sourceEnd: number;
  color?: RGBA;
  /** Native values: smart | patch | solid. Web adds blur | pixelate (unknown to the native app). */
  fill?: EraseFill;
}

/** Normalized canvas rectangle, origin bottom left. */
export interface VideoFrameRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface VideoCrop {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export type BuiltInLook =
  | 'aiPolish'
  | 'logRestore'
  | 'tealOrange'
  | 'warmFilm'
  | 'coolBlue'
  | 'vivid'
  | 'fadedMatte'
  | 'blackWhite';

export interface ColorLook {
  builtIn?: BuiltInLook;
  path?: string;
  intensity: number;
}

export interface SpeedPoint {
  time: number;
  speed: number;
}

/** Web extension: free transform of a clip inside its cell/canvas. */
export interface ClipTransform {
  /** Offset of the picture centre, normalized to the canvas (0 = centred), y upwards. */
  x: number;
  y: number;
  scale: number;
  /** Degrees, clockwise. */
  rotation: number;
  flipH?: boolean;
  flipV?: boolean;
  opacity?: number;
}

export type TransitionKind = 'dissolve' | 'fadeBlack' | 'fadeWhite' | 'slide' | 'zoom';

export interface VideoClip {
  id: string;
  path: string;
  sourceDuration: number;
  sourceStart: number;
  sourceEnd: number;
  timelineGap?: number;
  transition: number;
  effects: ClipEffects;
  eraseRegions?: VideoEraseRegion[];
  frame?: VideoFrameRect;
  crop?: VideoCrop;
  look?: ColorLook;
  speed?: number;
  speedRamp?: SpeedPoint[];
  // ---- web extensions ----
  transform?: ClipTransform;
  transitionKind?: TransitionKind;
  /** Play the source range backwards. */
  reverse?: boolean;
  /** Source audio gain 0–2 (1 = unchanged). */
  volume?: number;
}

export interface VideoLayer {
  clip: VideoClip;
  start: number;
  trackID?: string;
  x: number;
  y: number;
  scale: number;
  locked?: boolean;
  hidden: boolean;
  muted: boolean;
}

export interface BackgroundMusic {
  id: string;
  path: string;
  sourceDuration: number;
  sourceStart: number;
  sourceEnd: number;
  start: number;
  volume: number;
  // ---- web extensions ----
  fadeIn?: number;
  fadeOut?: number;
  /** Music lane index for display (0 = first). */
  lane?: number;
}

export type CanvasAspect = 'fitVideos' | 'source' | 'portrait' | 'landscape' | 'square';

export interface VideoCover {
  time?: number;
  imagePath?: string;
  replacesPicture?: boolean;
}

/** Web-only project metadata (ignored by the native app). */
export interface WebProjectInfo {
  /** Stable project ID in the browser's project store. */
  projectID?: string;
  name?: string;
  /** Output frame rate chosen by the user, as a rational. */
  frameRate?: { num: number; den: number };
  /** Fixed output canvas (custom aspects beyond the native ones), e.g. 21:9 or 4:3. */
  canvasSize?: { width: number; height: number };
  /** Timeline in/out markers. */
  inPoint?: number;
  outPoint?: number;
  /** Hidden/muted/locked music lanes. */
  mutedMusic?: boolean;
  lockedMusic?: boolean;
  /** The user deleted the (empty) main video or music track: hide its row until it has clips again. */
  hideEmptyMainTrack?: boolean;
  hideEmptyMusicTrack?: boolean;
  /** Track order for subtitle rows (display only). */
  subtitleRowOrder?: string[];
}

export interface Project {
  backgroundMusic?: BackgroundMusic[];
  playbackRate?: number;
  muteVideoAudio?: boolean;
  lockVideoTrack?: boolean;
  hideVideoTrack?: boolean;
  videoClips?: VideoClip[];
  videoLayers?: VideoLayer[];
  canvasAspect?: CanvasAspect;
  canvasRatio?: number;
  cover?: VideoCover;
  textTracks?: TextTrack[];
  version: number;
  videoPath: string;
  duration: number;
  cues: Cue[];
  frenchStyle: SubtitleStyle;
  chineseStyle: SubtitleStyle;
  englishStyle?: SubtitleStyle;
  showEnglish?: boolean;
  generationLanguages?: GenerationLanguages;
  removedSubtitleLanguages?: Language[];
  lockedSubtitleLanguages?: Language[];
  showFrench: boolean;
  showChinese: boolean;
  web?: WebProjectInfo;
}

export interface ClipPlacement {
  clip: VideoClip;
  start: number;
}

export interface SpeedSegment {
  sourceStart: number;
  sourceEnd: number;
  speed: number;
  duration: number;
}

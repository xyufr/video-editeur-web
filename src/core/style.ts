import type { Language, RGBA, SubtitleEffect, SubtitleStyle } from './types';

export const rgba = (r: number, g: number, b: number, a = 1): RGBA => ({ r, g, b, a });
export const WHITE = rgba(1, 1, 1);
export const BLACK = rgba(0, 0, 0);
export const CLEAR = rgba(0, 0, 0, 0);

/**
 * Font identifiers. Native projects store PostScript names of macOS fonts; the web app maps them onto bundled
 * OFL fonts so preview and export look the same on every machine (see engine/text/fonts.ts).
 */
export const WEB_FONT_LATIN = 'VE Noto Sans';
export const WEB_FONT_CONDENSED = 'VE Roboto Condensed';
export const WEB_FONT_CJK = 'VE Noto Sans SC';

/** Same default as `SubtitleStyle()` in Swift. */
export function defaultStyle(): SubtitleStyle {
  return {
    font: 'PingFangSC-Semibold',
    size: 44,
    color: { ...WHITE },
    outline: { ...BLACK },
    outlineWidth: 2,
    background: { ...CLEAR },
    x: 0.5,
    y: 0.17,
  };
}

/** `SubtitleStyle.standard(_:)` — French Avenir Next Condensed 70, English Arial 70, Chinese Arial 60 black on yellow. */
export function standardStyle(language: Language): SubtitleStyle {
  const s = defaultStyle();
  s.font = language === 'fr' ? 'AvenirNextCondensed-Regular' : 'ArialMT';
  s.size = language === 'zh' ? 60 : 70;
  s.width = 0.98;
  if (language === 'zh') {
    s.color = { ...BLACK };
    s.background = rgba(1, 0.87, 0.05);
    s.outlineWidth = 0;
    s.y = 0.075;
  }
  return s;
}

export function textAlignment(s: SubtitleStyle) {
  return s.alignment ?? 'center';
}

export function luminance(c: RGBA): number {
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
}

/** nil readability automatically protects light text without an opaque background. */
export function enhancesReadability(s: SubtitleStyle): boolean {
  return s.readability ?? (luminance(s.color) > 0.6 && s.background.a < 0.5);
}

export const showsTypewriterCursor = (s: SubtitleStyle) => s.showTypewriterCursor ?? true;
export const isBold = (s: SubtitleStyle) => s.bold ?? false;
export const isItalic = (s: SubtitleStyle) => s.italic ?? false;

export const SUBTITLE_EFFECTS: readonly SubtitleEffect[] = [
  'gradient', 'neon', 'extrude', 'doubleOutline', 'hardShadow',
  'chrome', 'duotone', 'rainbow', 'chromatic', 'sticker', 'echo', 'marker',
  'sheen', 'pulse', 'bounce', 'karaoke', 'floatTrail', 'typewriter',
];

export function isAnimatedEffect(e: SubtitleEffect): boolean {
  return e === 'sheen' || e === 'pulse' || e === 'bounce' || e === 'karaoke' || e === 'floatTrail' || e === 'typewriter';
}

export const EFFECT_TITLE_KEYS: Record<SubtitleEffect, string> = {
  gradient: '渐变', neon: '霓虹发光', extrude: '立体', doubleOutline: '双层描边', hardShadow: '硬投影',
  chrome: '金属高光', duotone: '双色切分', rainbow: '彩虹', chromatic: '复古错色', sticker: '漫画贴纸',
  echo: '残影拖尾', marker: '荧光笔', sheen: '流光扫过', pulse: '霓虹呼吸', bounce: '弹跳入场',
  karaoke: '逐行染色', floatTrail: '漂浮拖尾', typewriter: '打字机',
};

export function effectDefaultColor(e: SubtitleEffect): RGBA {
  switch (e) {
    case 'gradient': return rgba(1, 0.62, 0.1);
    case 'neon': return rgba(0.15, 0.9, 1);
    case 'extrude': return rgba(0.75, 0.2, 0.1);
    case 'doubleOutline': return rgba(1, 0.85, 0.1);
    case 'hardShadow': return rgba(0, 0, 0, 0.85);
    case 'chrome': return rgba(0.94, 0.48, 0.04);
    case 'duotone': return rgba(0.97, 0.16, 0.38);
    case 'rainbow': return rgba(0.96, 0.14, 0.46);
    case 'chromatic': return rgba(1, 0.05, 0.24);
    case 'sticker': return rgba(0.45, 0.19, 0.9);
    case 'echo': return rgba(0.15, 0.44, 1);
    case 'marker': return rgba(0.19, 0.94, 0.59);
    case 'sheen': return rgba(1, 0.58, 0.06);
    case 'pulse': return rgba(0.08, 0.82, 1);
    case 'bounce': return rgba(0.98, 0.17, 0.36);
    case 'karaoke': return rgba(0.12, 0.66, 1);
    case 'floatTrail': return rgba(0.54, 0.28, 1);
    case 'typewriter': return rgba(0.08, 0.77, 0.68);
  }
}

export function effectTint(s: SubtitleStyle): RGBA {
  return s.effectColor ?? (s.effect ? effectDefaultColor(s.effect) : WHITE);
}

export function textTrackStyle(): SubtitleStyle {
  const s = defaultStyle();
  s.font = 'ArialMT';
  s.y = 0.8;
  return s;
}

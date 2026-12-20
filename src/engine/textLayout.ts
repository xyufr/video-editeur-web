// Deterministic line breaking for subtitles on a 2D canvas. Canvas has no paragraph layout, so this mirrors
// what the native renderer gets from TextKit (`.byWordWrapping`): break at spaces, between CJK characters, keep
// closing punctuation with the previous character, and split a word only when it alone is too wide.
// Preview and export share this module, so wrapping is identical in both.
import { graphemes } from '../core/cue';

export type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface LaidLine {
  text: string;
  width: number;
  /** Grapheme count of the line (for typewriter reveal). */
  count: number;
}

export interface TextLayout {
  lines: LaidLine[];
  width: number;
  lineHeight: number;
  ascent: number;
  height: number;
}

const CJK = /[\u2E80-\u2FDF\u3000-\u303F\u3040-\u30FF\u3100-\u312F\u3190-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]|[\u{20000}-\u{2FA1F}]/u;
/** Characters that must not begin a line (closing punctuation, small kana, Latin closers). */
const NO_START = new Set([...'，。！？、；：）」』】》〉…—‥・ー〕］｝〙〗’”%‰,.!?;:)]}»›', '・']);
/** Characters that must not end a line (opening brackets and quotes). */
const NO_END = new Set([...'（「『【《〈〔［｛〘〖‘“([{«‹']);

/** Break opportunities: each token is placed whole when possible; trailing spaces never count towards width. */
export function tokenize(paragraph: string): string[] {
  const tokens: string[] = [];
  let current = '';
  const push = () => { if (current) tokens.push(current); current = ''; };
  for (const g of graphemes(paragraph)) {
    const space = /^\s+$/.test(g);
    if (space) { current += g; push(); continue; }
    if (CJK.test(g)) {
      if (NO_START.has(g) && (current || tokens.length)) {
        if (current) current += g; else tokens[tokens.length - 1] += g;
        continue;
      }
      if (current && !NO_END.has(current[current.length - 1])) push();
      current += g;
      if (!NO_END.has(g)) push();
      continue;
    }
    if (NO_START.has(g) && !current && tokens.length && !/\s$/.test(tokens[tokens.length - 1])) { tokens[tokens.length - 1] += g; continue; }
    // A Latin word directly after a CJK character is its own token.
    if (current && CJK.test([...current].pop() ?? '')) push();
    current += g;
  }
  push();
  return tokens;
}

export function supportsLetterSpacing(ctx: Ctx2D): boolean {
  return 'letterSpacing' in ctx;
}

export function measure(ctx: Ctx2D, text: string): number {
  return ctx.measureText(text.replace(/\s+$/, '')).width;
}

/** Wrap `text` to `maxWidth` using the context's current font and letter spacing. */
export function layoutText(ctx: Ctx2D, text: string, maxWidth: number, fontSize: number, lineSpacing = 0): TextLayout {
  const lines: LaidLine[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let line = '';
    const flush = () => {
      const trimmed = line.replace(/\s+$/, '');
      lines.push({ text: trimmed, width: measure(ctx, trimmed), count: graphemes(trimmed).length });
      line = '';
    };
    const tokens = tokenize(paragraph);
    if (!tokens.length) { flush(); continue; }
    for (const token of tokens) {
      const candidate = line + token;
      if (!line || measure(ctx, candidate) <= maxWidth) {
        if (!line && measure(ctx, token) > maxWidth) {
          // A single over-long word: break it by grapheme.
          for (const g of graphemes(token)) {
            if (line && measure(ctx, line + g) > maxWidth) flush();
            line += g;
          }
          continue;
        }
        line = candidate;
      } else {
        flush();
        line = token.replace(/^\s+/, '');
      }
    }
    flush();
  }
  const metrics = ctx.measureText('Hg国');
  const ascent = metrics.fontBoundingBoxAscent || fontSize * 0.95;
  const descent = metrics.fontBoundingBoxDescent || fontSize * 0.25;
  const lineHeight = ascent + descent + lineSpacing * fontSize;
  const width = lines.reduce((m, l) => Math.max(m, l.width), 0);
  return { lines, width, lineHeight, ascent, height: lines.length * lineHeight - lineSpacing * fontSize };
}

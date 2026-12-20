// Subtitle drawing shared by preview and export: a port of the native `SubtitleRenderer` (Renderer.swift).
// Geometry follows the native rules exactly (1080-line reference size, 10-unit padding, anchored box, the
// background hugging the text, readability outline + shadow, effect layers); text shaping uses the bundled
// fonts through Canvas 2D. Coordinates here are canvas pixels with the origin at the top left.
// Subtitle text is drawn as glyphs only: it is never interpreted as HTML.
import { typewriterPrefix } from '../core/cue';
import { anchoredBox, type Rect } from '../core/geometry';
import { activeCues, styleFor, displayedCues } from '../core/project';
import { effectTint, enhancesReadability, isAnimatedEffect, isBold, isItalic, showsTypewriterCursor, textAlignment } from '../core/style';
import type { Cue, Project, RGBA, SubtitleEffect, SubtitleStyle } from '../core/types';
import { cssFont, resolveFont, type ResolvedFont } from './fonts';
import { layoutText, type Ctx2D, type TextLayout } from './textLayout';

export interface SubtitleItem { cue: Cue; style: SubtitleStyle }

export interface CueBox {
  id: string;
  /** Edit box (the box the user drags), canvas coordinates. */
  rect: Rect;
  textRect: Rect;
  /** Line rectangles inside textRect. */
  lines: Rect[];
}

interface Layout {
  font: ResolvedFont;
  fontSize: number;
  letterSpacing: number;
  text: TextLayout;
  /** Box in canvas coordinates before any animated offset. */
  rect: Rect;
  textRect: Rect;
  pad: number;
  /** x of each line inside the canvas. */
  lineX: number[];
}

export const css = (c: RGBA, alpha = 1) =>
  `rgba(${Math.round(c.r * 255)}, ${Math.round(c.g * 255)}, ${Math.round(c.b * 255)}, ${Math.max(0, Math.min(1, c.a * alpha))})`;

export function subtitleItems(project: Project, ms: number): SubtitleItem[] {
  return activeCues(project, ms).map((cue) => ({ cue, style: styleFor(project, cue) }));
}

/** Font/text pairs used by every displayed cue, to preload fonts before drawing. */
export function fontRequests(project: Project): { font: ResolvedFont; text: string }[] {
  return displayedCues(project).map((cue) => {
    const s = styleFor(project, cue);
    return { font: resolveFont(s.font, isBold(s), isItalic(s)), text: cue.text };
  });
}

const layoutCache = new Map<string, Layout>();
const LAYOUT_CACHE_LIMIT = 256;

function styleKey(s: SubtitleStyle): string {
  return `${s.font}|${s.size}|${s.bold ? 1 : 0}|${s.italic ? 1 : 0}|${s.x}|${s.y}|${s.width ?? ''}|${s.alignment ?? ''}|${s.lineSpacing ?? 0}|${s.letterSpacing ?? 0}|${s.safeMargin ?? 0}`;
}

function applyFont(ctx: Ctx2D, l: Pick<Layout, 'font' | 'fontSize' | 'letterSpacing'>) {
  ctx.font = cssFont(l.font, l.fontSize);
  if ('letterSpacing' in ctx) (ctx as { letterSpacing: string }).letterSpacing = `${l.letterSpacing}px`;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
}

export function layoutCue(ctx: Ctx2D, text: string, s: SubtitleStyle, W: number, H: number): Layout {
  const key = `${W}x${H}|${text}|${styleKey(s)}`;
  const hit = layoutCache.get(key);
  if (hit) {
    // LRU touch
    layoutCache.delete(key);
    layoutCache.set(key, hit);
    return hit;
  }
  const scale = H / 1080;
  const font = resolveFont(s.font, isBold(s), isItalic(s));
  const fontSize = s.size * scale;
  const letterSpacing = (s.letterSpacing ?? 0) * scale;
  ctx.save();
  applyFont(ctx, { font, fontSize, letterSpacing });
  const pad = 10 * scale;
  const maxWidth = Math.max(1, W * (s.width ?? 0.9) - pad * 2);
  const laid = layoutText(ctx, text, maxWidth, fontSize, s.lineSpacing ?? 0);
  ctx.restore();
  const w = s.width !== undefined ? W * s.width : Math.min(W, Math.ceil(laid.width) + pad * 2);
  const h = Math.min(H, Math.ceil(laid.height) + pad * 1.2);
  const a = anchoredBox({ width: w, height: h }, { width: W, height: H }, s.x, s.y);
  let x = a.x, top = H - a.y - a.height;
  const margin = Math.max(0, Math.min(0.2, s.safeMargin ?? 0));
  if (margin > 0) {
    const mx = W * margin, my = H * margin;
    x = Math.max(Math.min(x, W - mx - w), Math.min(mx, W - w));
    top = Math.max(Math.min(top, H - my - h), Math.min(my, H - h));
  }
  const rect = { x, y: top, width: w, height: h };
  const textRect = { x: x + pad, y: top + pad * 0.6, width: w - 2 * pad, height: h - 1.2 * pad };
  const align = textAlignment(s);
  const lineX = laid.lines.map((line) =>
    align === 'left' ? textRect.x : align === 'right' ? textRect.x + textRect.width - line.width : textRect.x + (textRect.width - line.width) / 2);
  const result: Layout = { font, fontSize, letterSpacing, text: laid, rect, textRect, pad, lineX };
  if (layoutCache.size >= LAYOUT_CACHE_LIMIT) {
    const oldest = layoutCache.keys().next().value;
    if (oldest !== undefined) layoutCache.delete(oldest);
  }
  layoutCache.set(key, result);
  return result;
}

/** Cue-relative animation phase; seeks, covers and sequential export agree. */
export function phase(effect: SubtitleEffect | undefined, cue: Cue, ms: number): number {
  if (!effect || !isAnimatedEffect(effect)) return 0;
  const elapsed = Math.max(0, ms - cue.start), duration = Math.max(1, cue.end - cue.start);
  if (effect === 'bounce') return Math.min(1, elapsed / Math.min(620, duration * 0.8));
  if (effect === 'karaoke') return Math.min(1, elapsed / (duration * 0.95));
  const period = Math.min(duration, 1800);
  return (elapsed % period) / period;
}

/** Vertical animation offset in canvas pixels (positive = down), clamped inside the picture. */
function verticalOffset(effect: SubtitleEffect | undefined, fontSize: number, progress: number, rect: Rect, H: number): number {
  let raw = 0;
  if (effect === 'bounce') raw = -0.46 * fontSize * Math.pow(1 - progress, 3) * Math.cos(progress * 4 * Math.PI);
  else if (effect === 'floatTrail') raw = fontSize * 0.13 * Math.sin(progress * 2 * Math.PI);
  // Native: min(H - maxY, max(-minY, raw)) in bottom-up coordinates.
  const minYUp = H - rect.y - rect.height, maxYUp = H - rect.y;
  return -Math.min(H - maxYUp, Math.max(-minYUp, raw));
}

function lineRects(l: Layout, dy: number): Rect[] {
  return l.text.lines.map((line, i) => ({ x: l.lineX[i], y: l.textRect.y + i * l.text.lineHeight + dy, width: line.width, height: l.text.lineHeight }));
}

function strokePercent(s: SubtitleStyle): number {
  const width = enhancesReadability(s) ? Math.max(3, s.outlineWidth) : s.outlineWidth;
  return width / Math.max(s.size, 1) * 100;
}

/** Draw every line of the cue (or a typewriter prefix) once: fill, then stroke on top like AppKit. */
function drawLines(ctx: Ctx2D, l: Layout, dx: number, dy: number, fill: string | null, stroke: string | null, strokePx: number, limit?: number[]) {
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  l.text.lines.forEach((line, i) => {
    let text = line.text;
    if (limit) text = limit[i] >= line.count ? text : prefixGraphemes(text, limit[i]);
    if (!text) return;
    const x = l.lineX[i] + dx, y = l.textRect.y + l.text.ascent + i * l.text.lineHeight + dy;
    if (fill) { ctx.fillStyle = fill; ctx.fillText(text, x, y); }
    if (stroke && strokePx > 0) { ctx.strokeStyle = stroke; ctx.lineWidth = strokePx; ctx.strokeText(text, x, y); }
  });
}

const segmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : undefined;
function prefixGraphemes(text: string, n: number): string {
  if (n <= 0) return '';
  if (!segmenter) return [...text].slice(0, n).join('');
  let out = '', i = 0;
  for (const { segment } of segmenter.segment(text)) { if (i++ >= n) break; out += segment; }
  return out;
}

/** Visible graphemes per line for a typewriter prefix (whitespace and line breaks are not drawn). */
function revealPerLine(l: Layout, prefix: string): number[] {
  let remaining = [...(segmenter ? Array.from(segmenter.segment(prefix), (s) => s.segment) : [...prefix])].filter((g) => !/^\s+$/.test(g)).length;
  return l.text.lines.map((line) => {
    const graphemes = segmenter ? Array.from(segmenter.segment(line.text), (s) => s.segment) : [...line.text];
    let shown = 0;
    for (const g of graphemes) {
      if (/^\s+$/.test(g)) { if (remaining > 0) shown++; continue; }
      if (remaining <= 0) break;
      remaining--; shown++;
    }
    return shown;
  });
}

function drawBehind(ctx: Ctx2D, effect: SubtitleEffect, l: Layout, s: SubtitleStyle, dy: number, progress: number) {
  const tint = effectTint(s);
  const outline = strokePercent(s);
  const px = (pct: number) => (pct / 100) * l.fontSize;
  const fs = l.fontSize;
  const solid = (color: string, pct: number, ox: number, oy: number) => drawLines(ctx, l, ox, dy + oy, color, color, px(pct));
  switch (effect) {
    case 'gradient': case 'chrome': case 'duotone': case 'rainbow': case 'sheen': case 'karaoke': case 'typewriter': return;
    case 'bounce': { const d = fs * 0.07; solid(css(tint), outline + 9, d, d); return; }
    case 'chromatic': {
      const shift = fs * 0.075;
      solid(css({ r: 0.03, g: 0.87, b: 1, a: tint.a }), outline + 1, -shift, -shift * 0.25);
      solid(css(tint), outline + 1, shift, shift * 0.25);
      return;
    }
    case 'sticker': {
      const d = fs * 0.065;
      solid(css(tint), outline + 20, d, d);
      solid(css({ r: 1, g: 1, b: 1, a: tint.a }), outline + 14, 0, 0);
      return;
    }
    case 'echo': case 'floatTrail': {
      for (const i of [3, 2, 1]) {
        const d = fs * 0.085 * i;
        const ink = css(tint, [1, 0.6, 0.3][i - 1]);
        const angle = progress * 2 * Math.PI;
        const ox = effect === 'floatTrail' ? -d * Math.sin(angle) : -d;
        const oyUp = effect === 'floatTrail' ? -d * (0.6 + 0.45 * Math.cos(angle)) : -d * 0.6;
        solid(ink, Math.max(1, outline), ox, -oyUp);
      }
      return;
    }
    case 'marker': {
      ctx.fillStyle = css(tint);
      for (const line of lineRects(l, dy)) {
        const d = fs * 0.08, h = line.height, bottom = line.y + h, y = bottom - h * 0.12;
        ctx.beginPath();
        ctx.moveTo(line.x - d, y);
        ctx.lineTo(line.x + line.width, y - d * 0.25);
        ctx.lineTo(line.x + line.width + d, y - h * 0.4);
        ctx.lineTo(line.x, y - h * 0.36);
        ctx.closePath();
        ctx.fill();
      }
      return;
    }
    case 'neon': case 'pulse': {
      const strength = effect === 'pulse' ? 0.18 + 0.82 * Math.pow(Math.sin(Math.PI * progress), 2) : 1;
      ctx.save();
      ctx.shadowColor = css(tint); ctx.shadowBlur = fs * 0.3 * strength; ctx.shadowOffsetX = 0; ctx.shadowOffsetY = 0;
      solid(css(tint), outline + 5 * strength, 0, 0);
      solid(css(tint), outline + 5 * strength, 0, 0);
      ctx.restore();
      return;
    }
    case 'extrude': {
      const depth = fs * 0.1, steps = Math.min(12, Math.max(3, Math.round(depth)));
      for (let step = steps; step >= 1; step--) { const d = depth * step / steps; solid(css(tint), Math.max(outline, 1), d, d); }
      return;
    }
    case 'doubleOutline': solid(css(tint), outline + 14, 0, 0); return;
    case 'hardShadow': { const d = fs * 0.09; solid(css(tint), Math.max(outline, 1), d, d); return; }
  }
}

let scratch: OffscreenCanvas | undefined;

function gradientFill(ctx: Ctx2D, l: Layout, s: SubtitleStyle, dy: number, progress: number): boolean {
  const tint = effectTint(s);
  let colors: RGBA[], stops: number[];
  switch (s.effect) {
    case 'gradient': colors = [s.color, tint]; stops = [0, 1]; break;
    case 'sheen': colors = [tint, s.color, { r: 1, g: 1, b: 1, a: tint.a }, s.color, tint]; stops = [0, 0.42, 0.5, 0.58, 1]; break;
    case 'karaoke': colors = [tint, s.color]; stops = [0, 1]; break;
    case 'chrome': {
      const shade = { r: tint.r * 0.38, g: tint.g * 0.38, b: tint.b * 0.38, a: tint.a }, shine = { r: 1, g: 1, b: 1, a: tint.a };
      colors = [shade, tint, shine, s.color, shade, tint, shine, tint]; stops = [0, 0.23, 0.38, 0.47, 0.49, 0.64, 0.79, 1]; break;
    }
    case 'duotone': colors = [s.color, s.color, tint, tint]; stops = [0, 0.49, 0.51, 1]; break;
    case 'rainbow':
      colors = [tint, tint, { r: 1, g: 0.52, b: 0, a: tint.a }, { r: 1, g: 0.91, b: 0.08, a: tint.a }, { r: 0.08, g: 0.87, b: 0.48, a: tint.a },
        { r: 0, g: 0.73, b: 1, a: tint.a }, { r: 0.44, g: 0.32, b: 1, a: tint.a }, tint, tint];
      stops = [0, 0.08, 0.22, 0.36, 0.5, 0.64, 0.78, 0.92, 1]; break;
    default: return false;
  }
  if (typeof OffscreenCanvas === 'undefined') return false;
  const margin = Math.ceil(l.fontSize * 0.5);
  const box = { x: Math.floor(l.textRect.x - margin), y: Math.floor(l.textRect.y + dy - margin), w: Math.ceil(l.textRect.width + 2 * margin), h: Math.ceil(l.textRect.height + 2 * margin) };
  if (box.w <= 0 || box.h <= 0) return true;
  scratch ??= new OffscreenCanvas(box.w, box.h);
  if (scratch.width < box.w || scratch.height < box.h) { scratch.width = Math.max(scratch.width, box.w); scratch.height = Math.max(scratch.height, box.h); }
  const g = scratch.getContext('2d')!;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = 'source-over';
  g.clearRect(0, 0, box.w, box.h);
  g.translate(-box.x, -box.y);
  applyFont(g, l);
  drawLines(g, l, 0, dy, css(s.color), null, 0);
  g.globalCompositeOperation = 'source-in';
  const tr = { ...l.textRect, y: l.textRect.y + dy };
  const bands = s.effect === 'gradient' ? [tr] : lineRects(l, dy);
  bands.forEach((band, index) => {
    let x0: number, y0: number, x1: number, y1: number;
    const midY = band.y + band.height / 2;
    if (s.effect === 'sheen') {
      const r = Math.min(band.width * 0.38, band.height * 1.6), x = band.x - r + (band.width + 2 * r) * progress;
      [x0, y0, x1, y1] = [x - r, midY - r * 0.25, x + r, midY + r * 0.25];
    } else if (s.effect === 'karaoke') {
      const fraction = progress * bands.length - index, edge = Math.max(1, band.height * 0.06);
      const x = band.x - edge + fraction * (band.width + 2 * edge);
      [x0, y0, x1, y1] = [x - edge, midY, x + edge, midY];
    } else if (s.effect === 'rainbow') {
      [x0, y0, x1, y1] = [band.x, midY, band.x + band.width, midY];
    } else {
      [x0, y0, x1, y1] = [band.x + band.width / 2, band.y, band.x + band.width / 2, band.y + band.height];
    }
    const gradient = g.createLinearGradient(x0, y0, x1, y1);
    colors.forEach((c, i) => gradient.addColorStop(stops[i], css(c)));
    g.fillStyle = gradient;
    if (bands.length > 1) g.fillRect(tr.x - margin, band.y, tr.width + 2 * margin, band.height);
    else g.fillRect(box.x, box.y, box.w, box.h);
  });
  ctx.drawImage(scratch, 0, 0, box.w, box.h, box.x, box.y, box.w, box.h);
  return true;
}

/**
 * Vertical shifts that keep simultaneous subtitles from overlapping (e.g. a Chinese line that wraps to two lines
 * under the French one in a 9:16 frame). Boxes are taken from the bottom up; a box that overlaps one below it
 * (horizontally and vertically) moves up just above it, never past the top of the picture. Order and every
 * other geometry are unchanged, and preview and export share this function.
 */
export function collisionShifts(rects: Rect[], H: number): number[] {
  const gap = 4 * (H / 1080);
  const order = rects.map((_, i) => i).sort((a, b) => (rects[b].y + rects[b].height) - (rects[a].y + rects[a].height));
  const placed: Rect[] = [];
  const shifts = rects.map(() => 0);
  for (const i of order) {
    const r = { ...rects[i] };
    for (const below of placed) {
      const overlapX = r.x < below.x + below.width && below.x < r.x + r.width;
      if (overlapX && r.y + r.height > below.y - gap && r.y < below.y + below.height) r.y = Math.max(0, below.y - gap - r.height);
    }
    shifts[i] = r.y - rects[i].y;
    placed.push(r);
  }
  return shifts;
}

/** Draw the given cues onto a canvas of W×H pixels. Returns the edit boxes for hit testing. */
export function drawSubtitles(ctx: Ctx2D, items: SubtitleItem[], ms: number, W: number, H: number): CueBox[] {
  const boxes: CueBox[] = [];
  const scale = H / 1080;
  const shifts = items.length > 1 ? collisionShifts(items.map(({ cue, style }) => layoutCue(ctx, cue.text, style, W, H).rect), H) : [0];
  for (const [index, { cue, style: s }] of items.entries()) {
    const l = layoutCue(ctx, cue.text, s, W, H);
    const progress = phase(s.effect, cue, ms);
    const dy = verticalOffset(s.effect, l.fontSize, progress, l.rect, H) + shifts[index];
    const rect = { ...l.rect, y: l.rect.y + dy };
    boxes.push({ id: cue.id, rect, textRect: { ...l.textRect, y: l.textRect.y + dy }, lines: lineRects(l, dy) });
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, s.opacity ?? 1));
    applyFont(ctx, l);
    if (s.background.a > 0) {
      const radius = 6 * scale;
      const textWidth = l.text.width;
      const width = Math.min(rect.width, Math.ceil(textWidth) + l.pad * 2);
      const align = textAlignment(s);
      const x = align === 'left' ? rect.x : align === 'right' ? rect.x + rect.width - width : rect.x + rect.width / 2 - width / 2;
      ctx.fillStyle = css(s.background);
      ctx.beginPath();
      if ('roundRect' in ctx) ctx.roundRect(x, rect.y, width, rect.height, radius);
      else (ctx as CanvasRenderingContext2D).rect(x, rect.y, width, rect.height);
      ctx.fill();
    }
    const readable = enhancesReadability(s);
    const light = 0.2126 * s.color.r + 0.7152 * s.color.g + 0.0722 * s.color.b > 0.5;
    const contrast = light ? { r: 0, g: 0, b: 0, a: 1 } : { r: 1, g: 1, b: 1, a: 1 };
    const strokeColor = readable ? css(contrast) : css(s.outline);
    const strokePx = strokePercent(s) / 100 * l.fontSize;
    const withShadow = () => {
      if (readable) {
        ctx.shadowColor = css(contrast, 0.85); ctx.shadowBlur = 4 * scale; ctx.shadowOffsetX = 0; ctx.shadowOffsetY = 2 * scale;
      } else if ((s.shadow ?? 0) > 0) {
        const k = s.shadow ?? 0;
        ctx.shadowColor = `rgba(0,0,0,${0.85 * k})`; ctx.shadowBlur = 8 * scale * k; ctx.shadowOffsetX = 0; ctx.shadowOffsetY = 4 * scale * k;
      }
    };
    const noShadow = () => { ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0; };
    if (s.effect === 'typewriter') {
      const prefix = typewriterPrefix(cue, ms);
      const reveal = revealPerLine(l, prefix);
      withShadow();
      drawLines(ctx, l, 0, dy, css(s.color), strokeColor, strokePx, reveal);
      noShadow();
      if (readable) drawLines(ctx, l, 0, dy, css(s.color), null, 0, reveal);
      if (showsTypewriterCursor(s) && prefix.length < cue.text.length) {
        let last = 0;
        reveal.forEach((n, i) => { if (n > 0) last = i; });
        const line = l.text.lines[last];
        const shown = prefixGraphemes(line?.text ?? '', reveal[last] ?? 0);
        const w = Math.max(1, l.fontSize * 0.08);
        const x = Math.min(l.textRect.x + l.textRect.width, (l.lineX[last] ?? l.textRect.x) + ctx.measureText(shown).width + w * 0.5);
        const midY = l.textRect.y + dy + last * l.text.lineHeight + l.text.lineHeight / 2;
        ctx.fillStyle = css(effectTint(s));
        ctx.fillRect(x, midY - l.fontSize * 0.45, w, l.fontSize * 0.9);
      }
      ctx.restore();
      continue;
    }
    if (s.effect) drawBehind(ctx, s.effect, l, s, dy, progress);
    withShadow();
    drawLines(ctx, l, 0, dy, css(s.color), strokeColor, strokePx);
    noShadow();
    // Paint the fill last so outlines never swallow thin glyphs (and to colour it for gradient effects).
    if (!gradientFill(ctx, l, s, dy, progress) && readable) drawLines(ctx, l, 0, dy, css(s.color), null, 0);
    ctx.restore();
  }
  return boxes;
}

/** Edit boxes without drawing (for hit testing in the preview). */
export function cueBoxes(ctx: Ctx2D, items: SubtitleItem[], ms: number, W: number, H: number): CueBox[] {
  return items.map(({ cue, style }) => {
    const l = layoutCue(ctx, cue.text, style, W, H);
    const dy = verticalOffset(style.effect, l.fontSize, phase(style.effect, cue, ms), l.rect, H);
    return { id: cue.id, rect: { ...l.rect, y: l.rect.y + dy }, textRect: { ...l.textRect, y: l.textRect.y + dy }, lines: lineRects(l, dy) };
  });
}

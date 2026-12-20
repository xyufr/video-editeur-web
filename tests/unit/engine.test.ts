// Unit tests for engine modules that run without a GPU or decoder: scene composition, time stretching,
// text layout (with a deterministic fake 2D context), the AI model catalog and translation routes.
import { describe, expect, it } from 'vitest';
import { MODELS, translationRoute, variantSize } from '../../src/ai/catalog';
import { newProject } from '../../src/core/project';
import type { Project, VideoClip } from '../../src/core/types';
import { projectSize, sceneAt } from '../../src/engine/scene';
import { resample, timeStretch } from '../../src/engine/stretch';
import { layoutText, tokenize, type Ctx2D } from '../../src/engine/textLayout';
import { reconcileChunks, isHallucination, timedTextToCues } from '../../src/core/subtitles';

const clip = (id: string, sourceEnd: number, extra: Partial<VideoClip> = {}): VideoClip => ({
  id, path: `local:${id}/${id}.mp4`, sourceDuration: sourceEnd, sourceStart: 0, sourceEnd, transition: 0, effects: { brightness: 0, contrast: 1, saturation: 1, fadeIn: 0, fadeOut: 0 }, ...extra,
});
const withClips = (list: VideoClip[]): Project => {
  const p = newProject();
  let d = 0;
  list.forEach((c, i) => { d += c.sourceEnd - c.sourceStart - (i ? c.transition : 0); });
  return { ...p, videoClips: list, duration: d };
};

describe('scene', () => {
  it('picks the clip under the playhead with the right source time', () => {
    const p = withClips([clip('A', 2000), clip('B', 3000)]);
    expect(sceneAt(p, 500).layers.map((l) => [l.clip.id, Math.round(l.sourceTime)])).toEqual([['A', 500]]);
    expect(sceneAt(p, 2500).layers.map((l) => [l.clip.id, Math.round(l.sourceTime)])).toEqual([['B', 500]]);
  });
  it('cross-dissolve shows both clips with complementary alpha', () => {
    const p = withClips([clip('A', 2000), clip('B', 3000, { transition: 1000 })]);
    const s = sceneAt(p, 1500);
    const ids = s.layers.map((l) => l.clip.id);
    expect(ids).toContain('A');
    expect(ids).toContain('B');
    const b = s.layers.find((l) => l.clip.id === 'B')!;
    expect(b.alpha).toBeGreaterThan(0.4);
    expect(b.alpha).toBeLessThan(0.6);
  });
  it('fade-in ramps alpha from black', () => {
    const p = withClips([clip('A', 2000, { effects: { brightness: 0, contrast: 1, saturation: 1, fadeIn: 1000, fadeOut: 0 } })]);
    expect(sceneAt(p, 0).layers[0].alpha).toBeLessThan(0.05);
    expect(sceneAt(p, 500).layers[0].alpha).toBeCloseTo(0.5, 1);
    expect(sceneAt(p, 1500).layers[0].alpha).toBe(1);
  });
  it('2× speed maps timeline time to twice the source time', () => {
    const p = withClips([clip('A', 4000, { speed: 2 })]);
    expect(Math.round(sceneAt({ ...p, duration: 2000 }, 1000).layers[0].sourceTime)).toBe(2000);
  });
  it('output size follows the source and is even', () => {
    const p = withClips([clip('A', 1000)]);
    expect(projectSize(p, () => ({ width: 1281, height: 721 }))).toEqual({ width: 1282, height: 722 });
    expect(projectSize({ ...p, web: { canvasSize: { width: 1440, height: 1080 } } }, () => ({ width: 1920, height: 1080 }))).toEqual({ width: 1440, height: 1080 });
  });
});

describe('time stretch', () => {
  const sine = (n: number, f: number, rate = 48000) => Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * f * i) / rate));
  const zeroCrossingsPerSecond = (x: Float32Array, rate = 48000) => { let z = 0; for (let i = 1; i < x.length; i++) if ((x[i - 1] < 0) !== (x[i] < 0)) z++; return (z / 2) / (x.length / rate); };
  it('resample changes length (and pitch)', () => {
    const out = resample(sine(4800, 440), 2400);
    expect(out.length).toBe(2400);
    expect(zeroCrossingsPerSecond(out)).toBeGreaterThan(800);
  });
  it('WSOLA halves the duration but keeps the pitch', () => {
    const input = sine(48000, 440);
    const [out] = timeStretch([input, input], 24000);
    expect(out.length).toBe(24000);
    expect(zeroCrossingsPerSecond(out)).toBeGreaterThan(420);
    expect(zeroCrossingsPerSecond(out)).toBeLessThan(460);
  });
  it('WSOLA doubles the duration but keeps the pitch', () => {
    const input = sine(24000, 440);
    const [out] = timeStretch([input, input], 48000);
    expect(out.length).toBe(48000);
    expect(zeroCrossingsPerSecond(out)).toBeGreaterThan(420);
    expect(zeroCrossingsPerSecond(out)).toBeLessThan(460);
  });
});

describe('text layout', () => {
  // Monospace fake: CJK = 1 em, everything else 0.5 em, at 10 px per em.
  const ctx = {
    measureText: (s: string) => {
      let w = 0;
      for (const ch of s) w += /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 10 : 5;
      return { width: w, fontBoundingBoxAscent: 8, fontBoundingBoxDescent: 2, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 } as TextMetrics;
    },
  } as unknown as Ctx2D;
  it('breaks Latin text at spaces', () => {
    const l = layoutText(ctx, 'Bonjour à tous les amis', 50, 10);
    expect(l.lines.map((x) => x.text.trim())).toEqual(['Bonjour à', 'tous les', 'amis']);
    for (const line of l.lines) expect(line.width).toBeLessThanOrEqual(50);
  });
  it('breaks CJK between characters and keeps closing punctuation with the previous character', () => {
    const l = layoutText(ctx, '大家好，今天我们开始。', 40, 10);
    for (const line of l.lines) expect(line.text.startsWith('，') || line.text.startsWith('。')).toBe(false);
    expect(l.lines.map((x) => x.text).join('')).toBe('大家好，今天我们开始。');
  });
  it('keeps explicit line breaks', () => {
    expect(layoutText(ctx, 'a\nb', 1000, 10).lines.map((x) => x.text)).toEqual(['a', 'b']);
  });
  it('tokenizes mixed scripts', () => {
    expect(tokenize('Hi 你好!')).toEqual(expect.arrayContaining(['你', '好!']));
  });
});

describe('local AI catalog', () => {
  it('pins every model to a commit and lists real sizes', () => {
    for (const m of MODELS) {
      expect(m.revision).toMatch(/^[0-9a-f]{40}$/);
      for (const v of Object.values(m.variants)) for (const f of v!.files) expect(f.size).toBeGreaterThan(0);
    }
    expect(variantSize(MODELS.find((m) => m.id === 'whisper-tiny')!, 'wasm')).toBeGreaterThan(40e6);
  });
  it('routes all six pairs, pivoting through English only when no direct model exists', () => {
    expect(translationRoute('fr', 'en').map((m) => m.id)).toEqual(['opus-mt-fr-en']);
    expect(translationRoute('en', 'zh').map((m) => m.id)).toEqual(['opus-mt-en-zh']);
    expect(translationRoute('fr', 'zh').map((m) => m.id)).toEqual(['opus-mt-fr-en', 'opus-mt-en-zh']);
    expect(translationRoute('zh', 'fr').map((m) => m.id)).toEqual(['opus-mt-zh-en', 'opus-mt-en-fr']);
    expect(translationRoute('en', 'fr').map((m) => m.id)).toEqual(['opus-mt-en-fr']);
    expect(translationRoute('zh', 'en').map((m) => m.id)).toEqual(['opus-mt-zh-en']);
  });
});

describe('transcription post-processing', () => {
  it('reconciles overlapping chunks without duplicating text', () => {
    const merged = reconcileChunks([
      [{ start: 0, end: 4, text: 'Bonjour à tous.' }, { start: 24, end: 29, text: 'Une histoire' }],
      [{ start: 24.2, end: 29, text: 'Une histoire' }, { start: 30, end: 33, text: 'commence.' }],
    ]);
    expect(merged.map((s) => s.text)).toEqual(['Bonjour à tous.', 'Une histoire', 'commence.']);
  });
  it('drops hallucinated credits and clamps to the project', () => {
    expect(isHallucination('Sous-titrage Société Radio-Canada')).toBe(true);
    const cues = timedTextToCues([{ start: 0, end: 2, text: 'Salut' }, { start: 2, end: 3, text: 'Sous-titres réalisés par la communauté d\'Amara.org' }, { start: 9, end: 12, text: 'fin' }], 'fr', 10000);
    expect(cues.map((c) => [c.text, c.start, c.end])).toEqual([['Salut', 0, 2000], ['fin', 9000, 10000]]);
    for (const c of cues) expect(c.id).toMatch(/^[0-9A-F-]{36}$/);
  });
});

describe('subtitle language guess', async () => {
  const { guessLanguage } = await import('../../src/state/actions');
  it('reads language tags in file names', () => {
    expect(guessLanguage('english.vtt', '')).toBe('en');
    expect(guessLanguage('french.srt', '')).toBe('fr');
    expect(guessLanguage('movie.zh.srt', '')).toBe('zh');
    expect(guessLanguage('Film [FR].srt', '')).toBe('fr');
    expect(guessLanguage('片名_中文.srt', '')).toBe('zh');
    expect(guessLanguage('frame.srt', 'Hello everyone')).toBe('en');
  });
  it('falls back to the text', () => {
    expect(guessLanguage('subs.srt', 'Bonjour à tous')).toBe('fr');
    expect(guessLanguage('subs.srt', '大家好')).toBe('zh');
    expect(guessLanguage('subs.srt', 'A story begins with you')).toBe('en');
  });
});

describe('peak normalization', async () => {
  const { normalizeGain } = await import('../../src/media/analysis');
  it('targets −1 dBFS within the allowed range', () => {
    expect(normalizeGain(0.5)).toBeCloseTo(1.78);
    expect(normalizeGain(0.79, 1)).toBe(1);
    expect(normalizeGain(0.95)).toBeCloseTo(0.94);
    expect(normalizeGain(0.1)).toBe(2);
    expect(normalizeGain(0)).toBeUndefined();
  });
});

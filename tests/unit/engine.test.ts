// Unit tests for engine modules that run without a GPU or decoder: scene composition, time stretching,
// text layout (with a deterministic fake 2D context), the AI model catalog and translation routes.
import { describe, expect, it } from 'vitest';
import { MODELS, translationRoute, variantSize } from '../../src/ai/catalog';
import { newProject } from '../../src/core/project';
import { defaultStyle, rgba } from '../../src/core/style';
import type { Cue, Project, SubtitleStyle, VideoClip } from '../../src/core/types';
import { projectSize, sceneAt } from '../../src/engine/scene';
import { AudioReader, MAX_AUDIO_CACHE_S, OUTPUT_RATE, type DecodedAudioWindow } from '../../src/engine/audio';
import { MediaInputs } from '../../src/engine/frames';
import { subtitleCacheKey } from '../../src/engine/render';
import { resample, timeStretch } from '../../src/engine/stretch';
import { layoutText, tokenize, type Ctx2D } from '../../src/engine/textLayout';
import { reconcileChunks, isHallucination, timedTextToCues } from '../../src/core/subtitles';
import { indexRowItems, visibleSlice, type Item } from '../../src/ui/timeline/model';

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

describe('AudioReader', () => {
  const zeroCrossingsPerSecond = (x: Float32Array, rate: number) => {
    let z = 0;
    for (let i = 1; i < x.length; i++) if ((x[i - 1] < 0) !== (x[i] < 0)) z++;
    return (z / 2) / (x.length / rate);
  };

  /** Synthesizes a stereo source whose frequency changes per time band so truncation or time-stretching is immediately detectable. */
  const makeFakeDecoder = (sourceRate = OUTPUT_RATE, freqAt = (t: number) => (t < 12 ? 440 : t < 24 ? 880 : t < 36 ? 660 : 520)) => {
    const calls: { start: number; end: number }[] = [];
    const decode = async (start: number, end: number): Promise<DecodedAudioWindow> => {
      calls.push({ start, end });
      const frames = Math.max(1, Math.ceil((end - start) * sourceRate));
      const left = new Float32Array(frames);
      const right = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        const t = start + i / sourceRate;
        const v = Math.sin(2 * Math.PI * freqAt(t) * t);
        left[i] = v;
        right[i] = -v;
      }
      return { start, rate: sourceRate, data: [left, right] };
    };
    return { decode, calls };
  };

  it('decodes full 30 s Whisper chunks without truncation or pitch shift while bounding cache size', async () => {
    const { decode, calls } = makeFakeDecoder(48000);
    const reader = new AudioReader(new MediaInputs(), new Blob([]), decode);
    const whisperRate = 16000;
    const [left, right] = await reader.read(0, 30, whisperRate);

    expect(left.length).toBe(30 * whisperRate);
    expect(right.length).toBe(30 * whisperRate);

    // Check interior 1 s windows in each band (0-12 s: 440 Hz, 12-24 s: 880 Hz, 24-30 s: 660 Hz).
    // Before the fix, 12 s was stretched to 30 s (~176 Hz everywhere and 12-30 s dropped completely).
    expect(zeroCrossingsPerSecond(left.subarray(2 * whisperRate, 4 * whisperRate), whisperRate)).toBeCloseTo(440, -1);
    expect(zeroCrossingsPerSecond(left.subarray(14 * whisperRate, 16 * whisperRate), whisperRate)).toBeCloseTo(880, -1);
    expect(zeroCrossingsPerSecond(left.subarray(26 * whisperRate, 28 * whisperRate), whisperRate)).toBeCloseTo(660, -1);
    expect(zeroCrossingsPerSecond(right.subarray(26 * whisperRate, 28 * whisperRate), whisperRate)).toBeCloseTo(660, -1);

    // Every decoded window stays within the bounded PCM cache limit (plus 50 ms packet lookback).
    expect(calls.length).toBeGreaterThanOrEqual(3);
    for (const c of calls) expect(c.end - c.start).toBeLessThanOrEqual(MAX_AUDIO_CACHE_S + 0.05 + 1e-6);
    expect(reader.cacheBytes).toBeLessThanOrEqual(Math.ceil((MAX_AUDIO_CACHE_S + 0.05) * 48000) * 2 * 4 + 16);
    reader.close();
  });

  it('preserves alignment across overlapping 30 s Whisper windows and > 30 s sped-up reads', async () => {
    const { decode } = makeFakeDecoder(48000);
    const reader = new AudioReader(new MediaInputs(), new Blob([]), decode);
    const whisperRate = 16000;

    const [chunk0] = await reader.read(0, 30, whisperRate);
    const [chunk1] = await reader.read(25, 55, whisperRate);

    // The 5 s overlap ([25, 30) in chunk0 vs [0, 5) in chunk1) must stay phase-aligned to sub-sample accuracy.
    let dot = 0, normA = 0, normB = 0, maxDiff = 0;
    const overlapFrames = 5 * whisperRate;
    for (let i = 100; i < overlapFrames - 100; i++) {
      const a = chunk0[25 * whisperRate + i];
      const b = chunk1[i];
      dot += a * b;
      normA += a * a;
      normB += b * b;
      maxDiff = Math.max(maxDiff, Math.abs(a - b));
    }
    expect(dot / Math.sqrt(normA * normB)).toBeGreaterThan(0.995);
    expect(maxDiff).toBeLessThan(0.15);

    // Tail of chunk 1 (e.g. 40-42 s) must contain the 520 Hz band, not silence or stretched 25-37 s audio.
    expect(zeroCrossingsPerSecond(chunk1.subarray(15 * whisperRate, 17 * whisperRate), whisperRate)).toBeCloseTo(520, -1);

    // Sped-up clip read > 30 s (45 s source audio) is also intact end-to-end.
    const [longRead] = await reader.read(0, 45, whisperRate);
    expect(longRead.length).toBe(45 * whisperRate);
    expect(zeroCrossingsPerSecond(longRead.subarray(40 * whisperRate, 42 * whisperRate), whisperRate)).toBeCloseTo(520, -1);
    reader.close();
  });

  it('keeps read-ahead caching for short sequential preview chunks', async () => {
    const { decode, calls } = makeFakeDecoder(48000);
    const reader = new AudioReader(new MediaInputs(), new Blob([]), decode);

    for (let t = 0; t < 5; t += 0.25) {
      const [l] = await reader.read(t, t + 0.25, 48000);
      expect(l.length).toBe(12000);
    }
    // All 20 sequential 0.25 s reads within [0, 5) are served from a single 6 s read-ahead decode.
    expect(calls.length).toBe(1);
    reader.close();
  });

  it('handles empty ranges and null decoders safely', async () => {
    const reader = new AudioReader(new MediaInputs(), new Blob([]), async () => null);
    const [emptyL, emptyR] = await reader.read(5, 5, 16000);
    expect(emptyL.length).toBe(0);
    expect(emptyR.length).toBe(0);

    const [silentL] = await reader.read(0, 20, 16000);
    expect(silentL.length).toBe(20 * 16000);
    expect(silentL.every((v) => v === 0)).toBe(true);
    reader.close();
  });
});

describe('subtitleCacheKey', () => {
  it('invalidates when any rendered SubtitleStyle field changes', () => {
    const cue: Cue = { id: 'c1', language: 'fr', start: 0, end: 2000, text: 'Bonjour' };
    const baseStyle: SubtitleStyle = {
      ...defaultStyle(),
      background: rgba(0, 0, 0, 0.7),
      outline: rgba(0, 0, 0, 1),
      effect: 'neon',
      effectColor: rgba(0.1, 0.9, 1, 1),
    };
    const base = subtitleCacheKey([{ cue, style: baseStyle }], 1920, 1080);

    const mutations: Partial<SubtitleStyle>[] = [
      { background: rgba(1, 0, 0, 0.7) },       // background RGB with same alpha
      { outline: rgba(1, 1, 0, 1) },            // outline color
      { effectColor: rgba(1, 0.2, 0.2, 1) },    // effect tint color
      { readability: false },
      { shadow: 0.6 },
      { lineSpacing: 0.25 },
      { letterSpacing: 4 },
      { safeMargin: 0.08 },
      { showTypewriterCursor: false },
      { color: rgba(1, 1, 0.996, 1) },          // fine-grained color change (1/255)
      { x: 0.5004 },                            // fine-grained position change
      { y: 0.1704 },
    ];
    for (const patch of mutations) {
      expect(subtitleCacheKey([{ cue, style: { ...baseStyle, ...patch } }], 1920, 1080)).not.toBe(base);
    }
  });
});

describe('timeline visibleSlice', () => {
  const cueItem = (id: string, start: number, end: number): Item => ({
    kind: 'cue', id, start, end, locked: false,
    cue: { id, language: 'fr', start, end, text: id },
  });

  it('retains long overlapping items when > 32 items exist on a track', () => {
    const raw: Item[] = [cueItem('long', 5000, 60000)];
    for (let i = 0; i < 60; i++) {
      raw.push(cueItem(`short-${i}`, 6000 + i * 1000, 6500 + i * 1000));
    }
    const indexed = indexRowItems(raw);

    const mid = visibleSlice(indexed, 25000, 35000);
    expect(mid.map((x) => x.id)).toContain('long');
    expect(mid.map((x) => x.id)).toContain('short-20');
    expect(mid.map((x) => x.id)).not.toContain('short-50');

    const tail = visibleSlice(indexed, 55000, 58000);
    expect(tail.map((x) => x.id)).toContain('long');
    expect(tail.map((x) => x.id)).toContain('short-50');

    const after = visibleSlice(indexed, 70000, 80000);
    expect(after.length).toBe(0);
  });
});

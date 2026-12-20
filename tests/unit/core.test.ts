// Port of Tests/CoreChecks/main.swift (the native app's behavioural reference) to Vitest.
import { describe, expect, it } from 'vitest';
import {
  activeCues, addingLayer, cleanTranslation, distributeTranslations, groupCuesForTranslation, splitTranslation, addingLayerTrack, addingSplitScreen, addingText, aspectFit, allowedRange, analyzeBeats, anchoredBox,
  applyLanguageStyle, applyStyleForCue, bakeLook, canvasSize, clipDuration, clips, cuttingLayer, cuttingMusic, cuttingToBeat,
  cutPoints, decodeProject, displayedCues, encodeLRC, encodeProject, encodeSRT, enhancesReadability, exportDuration, insertingCopy,
  layerTracks, layers, mapLook, mergeTranslations, mergeTranslationsSkippingEmpty, movingMainClip, newLayer, newMusic, newProject,
  newTextTrack, newVideoClip, nudged, parseCube, parseSRT, placements, presetPoints, removingSubtitleLanguage, renderPlacements,
  replacingClips, replacingLayers, resizedFontSize, resizedTextBox, sampleCube, sourceTimeAtOffset, speedAtSource, speedSegments,
  splittingClip, srtTime, srtTimestamp, standardStyle, styleFor, subtitleFiles, syncingAudioOnlyDuration, timelineExtent,
  timelineOffsetOfSource, transferringClip, trimmingClip, typewriterPrefix, validate, withRamp, withSpeed, lrcTimestamp,
  isSpeedValid, SPEED_RAMP_PRESETS, BUILT_IN_LOOKS, layoutCells, fittedCells, visibleEnd, splitDividers, movingSplitDivider,
  endingTogether, effectDefaultColor, SUBTITLE_EFFECTS, isHallucination, mergeWordsToSegments, parseSubtitlesLenient, encodeVTT,
  targetBitRate, peakSourceRate, coverFrameTime, replacementImagePath, layerTrackId, isFrameValid, rgba, newCue,
} from '../../src/core';
import type { Cue, Project } from '../../src/core';

const rejects = (fn: () => unknown) => { try { fn(); return false; } catch { return true; } };
const roundTrip = (p: Project) => decodeProject(JSON.parse(encodeProject(p)));
const cueOf = (language: Cue['language'], start: number, end: number, text: string, extra: Partial<Cue> = {}): Cue =>
  ({ id: crypto.randomUUID().toUpperCase(), language, start, end, text, ...extra });

const fr = '1\r\n00:00:00,000 --> 00:00:01,500\r\nBonjour\r\n\r\n2\r\n00:00:01,500 --> 00:00:03,000\r\nUne histoire\r\n';
const cues = parseSRT(fr, 'fr');
const base = (): Project => ({ ...newProject(), duration: 5000, cues: structuredClone(cues) });

describe('Subtitle defaults and SRT', () => {
  it('new subtitle defaults and saved styles remain independent', () => {
    const q = newProject();
    expect([q.frenchStyle.size, q.chineseStyle.size, q.frenchStyle.width, q.chineseStyle.width]).toEqual([70, 60, 0.98, 0.98]);
    q.frenchStyle.size = 60; q.chineseStyle.size = 54; delete q.frenchStyle.width; q.chineseStyle.width = 0.75;
    expect(roundTrip(q)).toEqual(q);
  });
  it('SRT CRLF and touching boundaries', () => { expect(cues.length).toBe(2); expect(cues[1].start).toBe(1500); });
  it('SRT round trip', () => {
    const decoded = parseSRT(encodeSRT(cues), 'fr');
    expect(decoded.map((c) => c.text)).toEqual(cues.map((c) => c.text));
    expect(decoded.map((c) => c.end)).toEqual(cues.map((c) => c.end));
  });
  it('BOM and Chinese single line', () => { expect(parseSRT('\uFEFF1\n00:00:00,000 --> 00:00:01,000\n你好\n世界\n', 'zh')[0].text).toBe('你好，世界'); });
  it('rejects malformed time, overlap and reversed interval', () => {
    expect(rejects(() => srtTime('00:61:00,000'))).toBe(true);
    expect(rejects(() => parseSRT(fr.replace('00:00:01,500 -->', '00:00:01,000 -->'), 'fr'))).toBe(true);
    expect(rejects(() => parseSRT('1\n00:00:02,000 --> 00:00:01,000\nX', 'fr'))).toBe(true);
  });
  it('SRT hour formatting', () => { expect(srtTimestamp(3_661_007)).toBe('01:01:01,007'); });
  it('LRC keeps minutes past an hour and truncates to centiseconds', () => {
    expect(lrcTimestamp(3_661_007)).toBe('[61:01.00]');
    expect(lrcTimestamp(1_239)).toBe('[00:01.23]');
  });
  it('LRC blank line only at gaps', () => {
    const text = encodeLRC([cueOf('fr', 0, 1500, 'Bonjour\nmonde'), cueOf('fr', 1500, 2000, 'Une'), cueOf('fr', 3000, 4000, 'Deux')], 'Song', 65_000);
    expect(text).toBe('[ti:Song]\n[length:01:05]\n[00:00.00]Bonjour monde\n[00:01.50]Une\n[00:02.00]\n[00:03.00]Deux\n[00:04.00]\n');
  });
  it('lenient import repairs overlaps and reports them; WebVTT round trip strips markup', () => {
    const r = parseSubtitlesLenient('1\n00:00:00,000 --> 00:00:02,000\nA\n\n2\n00:00:01,000 --> 00:00:03,000\n<i>B</i>\n\nbroken\n\n', 'en');
    expect(r.cues.map((c) => [c.start, c.end, c.text])).toEqual([[0, 2000, 'A'], [2000, 3000, 'B']]);
    expect(r.adjusted).toBe(1); expect(r.skipped).toBe(1);
    const vtt = encodeVTT([cueOf('en', 0, 1000, 'a < b'), cueOf('en', 61_000, 62_500, 'Two')]);
    const back = parseSubtitlesLenient(vtt.replace('a &lt; b', '<v Bob>a &lt; b</v>'), 'en');
    expect(back.cues.map((c) => [c.start, c.end, c.text])).toEqual([[0, 1000, 'a < b'], [61_000, 62_500, 'Two']]);
  });
});

describe('Cues, tracks and styles', () => {
  const p = base();
  it('active end is exclusive', () => { expect(activeCues(p, 1500).map((c) => c.text)).toEqual(['Une histoire']); });
  it('add clipped at video end / to next subtitle', () => {
    expect(newCue(p, 'zh', 4500).end).toBe(5000);
    const q = { ...p, cues: [cueOf('zh', 1000, 2000, '已有')] };
    expect(newCue(q, 'zh', 500).end).toBe(1000);
  });
  it('rejects add in occupied interval and at end', () => {
    expect(rejects(() => newCue(p, 'fr', 1000))).toBe(true);
    expect(rejects(() => newCue(p, 'zh', 5000))).toBe(true);
  });
  it('track edit range', () => { expect(allowedRange(p, p.cues[1])).toEqual([1500, 5000]); });
  it('language visibility', () => { expect(activeCues({ ...p, showFrench: false }, 500)).toEqual([]); });
  it('project detects duplicate IDs, bad version and off-video cue', () => {
    expect(rejects(() => validate({ ...p, cues: [...p.cues, p.cues[0]] }))).toBe(true);
    expect(rejects(() => validate({ ...p, version: 99 }))).toBe(true);
    const q = structuredClone(p); q.cues[1].end = 6000;
    expect(rejects(() => validate(q))).toBe(true);
  });
  it('style override round trip', () => {
    const q = structuredClone(p);
    const s = standardStyle('zh'); s.font = 'Helvetica'; s.x = 0.3; s.color = rgba(0.2, 0.4, 0.6);
    q.cues[0].style = s;
    const loaded = roundTrip(q);
    expect(loaded).toEqual(q);
    expect(styleFor(loaded, loaded.cues[0])).toEqual(s);
  });
  it('track style applies to every cue and clears old overrides', () => {
    const old = standardStyle('fr'); old.size = 80;
    let q: Project = { ...newProject(), duration: 5000, cues: [cueOf('fr', 0, 1000, 'Bonjour', { style: old }), cueOf('fr', 1000, 2000, 'Merci'), cueOf('zh', 0, 2000, '你好', { style: standardStyle('zh') })] };
    const chinese = q.cues[2];
    const updated = { ...old, size: 64, x: 0.2, y: 0.6, font: 'Helvetica', color: rgba(1, 0, 0) };
    q = applyLanguageStyle(q, updated, 'fr');
    expect(q.cues.slice(0, 2).every((c) => c.style === undefined && JSON.stringify(styleFor(q, c)) === JSON.stringify(updated))).toBe(true);
    expect(q.cues[2]).toEqual(chinese);
  });
  it('language switches filter both displayed and active cues', () => {
    const q: Project = { ...newProject(), duration: 3000, cues: [cueOf('zh', 0, 1000, '你好'), cueOf('fr', 0, 1000, 'Bonjour')] };
    for (const [f, z, expected] of [[true, false, ['fr']], [false, true, ['zh']], [true, true, ['fr', 'zh']], [false, false, []]] as const) {
      const r = { ...q, showFrench: f, showChinese: z };
      expect(displayedCues(r).map((c) => c.language)).toEqual(expected);
      expect(activeCues(r, 500).map((c) => c.language)).toEqual(expected);
    }
  });
  it('text tracks overlap languages but not their own clips; hidden tracks drop out', () => {
    const t = newTextTrack('说明');
    const q: Project = { ...base(), textTracks: [t] };
    const c = newCue(q, 'zh', 0, t.id); q.cues.push(c);
    validate(q);
    expect(rejects(() => newCue(q, 'zh', 500, t.id))).toBe(true);
    expect(allowedRange(q, c)).toEqual([0, 5000]);
    const hidden = { ...q, textTracks: [{ ...t, hidden: true }] };
    expect(activeCues(hidden, 0).some((x) => x.trackID)).toBe(false);
  });
  it('adding text where the track is busy creates another track at a free height', () => {
    const t = newTextTrack('T');
    let q: Project = { ...base(), textTracks: [t] };
    q = { ...q, cues: [...q.cues, newCue(q, 'zh', 0, t.id)] };
    const r = addingText(q, 500, t.id, (n) => `Text ${n}`);
    expect(r.project.textTracks!.length).toBe(2);
    expect(styleFor(r.project, r.cue).y).toBeCloseTo(0.65);
  });
  it('text style is isolated and persists with track IDs', () => {
    const t = newTextTrack('说明');
    let q: Project = { ...base(), textTracks: [t] };
    const c = newCue(q, 'zh', 0, t.id); q.cues.push(c);
    const style = { ...q.textTracks![0].style, size: 72, y: 0.7 };
    q = applyStyleForCue(q, style, c);
    q = applyLanguageStyle(q, standardStyle('zh'), 'zh');
    const decoded = roundTrip(q);
    expect(decoded).toEqual(q);
    expect(styleFor(decoded, c)).toEqual(style);
  });
  it('readability defaults protect light text, preserve dark backed text', () => {
    expect(enhancesReadability(standardStyle('fr'))).toBe(true);
    expect(enhancesReadability(standardStyle('zh'))).toBe(false);
  });
  it('bold/italic/effect stay out of the JSON when unset', () => {
    const plain = JSON.parse(encodeProject(newProject())).frenchStyle;
    expect(['bold', 'italic', 'effect', 'effectColor'].every((k) => !(k in plain))).toBe(true);
    for (const e of SUBTITLE_EFFECTS) expect(effectDefaultColor(e).a).toBeGreaterThan(0);
  });
  it('typewriter respects graphemes, whitespace, cue timing and backward seeks', () => {
    const cue = cueOf('zh', 700, 1700, '你 e\u0301\n👩🏽‍💻好！');
    const times = [699, 700, 899, 900, 1100, 1300, 1500, 1699, 700];
    const e = 'e\u0301', mid = `你 ${e}\n👩🏽‍💻`;
    const expected = ['', '你', '你', `你 ${e}`, mid, `${mid}好`, cue.text, cue.text, '你'];
    expect(times.map((t) => typewriterPrefix(cue, t))).toEqual(expected);
    expect(typewriterPrefix(cueOf('fr', 0, 1, '🇫🇷'), 0)).toBe('🇫🇷');
  });
  it('out-of-range effect colour and width are rejected', () => {
    const q: Project = { ...newProject(), duration: 1000, cues: [cueOf('fr', 0, 1000, 'Bonjour')] };
    validate(q);
    expect(rejects(() => validate({ ...q, frenchStyle: { ...q.frenchStyle, effect: 'neon', effectColor: rgba(2, 0, 0) } }))).toBe(true);
    expect(rejects(() => validate({ ...q, frenchStyle: { ...q.frenchStyle, width: 1.1 } }))).toBe(true);
  });
  it('deleting a subtitle file removes that language only; exported files apply speed', () => {
    const track = newTextTrack('T');
    const q: Project = {
      ...newProject(), duration: 10000, playbackRate: 2, textTracks: [track],
      cues: [cueOf('fr', 2000, 4000, 'B'), cueOf('fr', 0, 1000, 'A'), cueOf('zh', 9000, 12000, '尾'), cueOf('en', 0, 1000, 'Title', { trackID: track.id })],
    };
    const files = subtitleFiles(q);
    expect(files.map((f) => f.language)).toEqual(['fr', 'zh']);
    expect(files[0].cues.map((c) => [c.text, c.start, c.end])).toEqual([['A', 0, 500], ['B', 1000, 2000]]);
    expect(files[1].cues[0].end).toBe(5000);
    expect(subtitleFiles(removingSubtitleLanguage(q, 'zh')).map((f) => f.language)).toEqual(['fr']);
  });
});

describe('Translation merging and Whisper rules', () => {
  it('reorders by ID preserving times and joins Chinese lines', () => {
    const result = mergeTranslations([{ id: cues[1].id, text: '一个故事' }, { id: cues[0].id, text: '你好\n朋友' }], cues);
    expect(result[0].text).toBe('你好，朋友');
    expect(result[1].start).toBe(1500);
    expect(result.every((c) => c.language === 'zh')).toBe(true);
    expect(result[0].sourceID).toBe(cues[0].id);
  });
  it('rejects missing, duplicate and untranslated', () => {
    expect(rejects(() => mergeTranslations([{ id: cues[0].id, text: '你好' }], cues))).toBe(true);
    expect(rejects(() => mergeTranslations([{ id: cues[0].id, text: '你好' }, { id: cues[0].id, text: '你好' }], cues))).toBe(true);
    expect(rejects(() => mergeTranslations(cues.map((c) => ({ id: c.id, text: c.text })), cues))).toBe(true);
  });
  it('lenient translation keeps names and skips empty or missing items', () => {
    const source = [cueOf('fr', 0, 1000, 'Nébécé, El Cabré.'), cueOf('fr', 1000, 2000, 'Bonjour'), cueOf('fr', 2000, 3000, 'Merci'), cueOf('fr', 3000, 4000, 'Oui')];
    const replies = [{ id: source[0].id, text: 'Nébécé, El Cabré。' }, { id: source[1].id, text: '  \n ' }, { id: source[3].id, text: '是\n的' }, { id: source[3].id, text: '重复' }, { id: crypto.randomUUID(), text: '多余' }];
    expect(rejects(() => mergeTranslations(replies, source))).toBe(true);
    const r = mergeTranslationsSkippingEmpty(replies, source);
    expect(r.skipped).toBe(2);
    expect(r.cues.map((c) => c.text)).toEqual(['Nébécé, El Cabré。', '是，的']);
  });
  it('punctuation, digits and ellipsis rules', () => {
    const source = [cueOf('fr', 0, 1000, 'Bonjour'), cueOf('fr', 1000, 1500, '?')];
    expect(mergeTranslations([{ id: source[0].id, text: '你好' }, { id: source[1].id, text: '？' }], source).length).toBe(2);
    const n = cueOf('fr', 0, 1000, '2026');
    expect(mergeTranslations([{ id: n.id, text: '２０２６' }], [n])[0].text).toBe('２０２６');
    expect(rejects(() => mergeTranslations([{ id: n.id, text: '2025' }], [n]))).toBe(true);
    const e = cueOf('fr', 200179, 205639, '...');
    expect(mergeTranslations([{ id: e.id, text: '……' }], [e])[0].text).toBe('……');
    expect(rejects(() => mergeTranslations([{ id: e.id, text: '？' }], [e]))).toBe(true);
    expect(rejects(() => mergeTranslations(cues.map((c) => ({ id: c.id, text: '？' })), cues))).toBe(true);
    const q = cueOf('fr', 0, 1000, '?\n!');
    expect(mergeTranslations([{ id: q.id, text: '？！' }], [q]).length).toBe(1);
  });
  it('English and French targets keep text and join lines with spaces', () => {
    const r = mergeTranslations([{ id: cues[0].id, text: 'Hello\nthere' }, { id: cues[1].id, text: 'A story' }], cues, 'en');
    expect(r.map((c) => c.text)).toEqual(['Hello there', 'A story']);
  });
  it('removes only pure hallucinated credit lines', () => {
    expect(isHallucination('Sous-titrage Société Radio-Canada')).toBe(true);
    expect(isHallucination("Sous-titres réalisés par la communauté d'Amara.org")).toBe(true);
    expect(isHallucination('字幕由Amara.org社区提供')).toBe(true);
    expect(isHallucination('Merci à Radio-Canada pour cette émission')).toBe(false);
    expect(isHallucination('Bonjour.')).toBe(false);
  });
  it('segments by sentence ends and pauses', () => {
    const words = [
      { start: 0, end: 0.4, text: ' Bonjour' }, { start: 0.45, end: 0.9, text: ' à tous.' },
      { start: 1.0, end: 1.3, text: ' Ça' }, { start: 1.35, end: 1.6, text: ' va' }, { start: 2.5, end: 3.0, text: ' bien' },
    ];
    expect(mergeWordsToSegments(words).map((s) => s.text)).toEqual(['Bonjour à tous.', 'Ça va', 'bien']);
  });
});

describe('Geometry', () => {
  it('corner resizing grows and shrinks consistently', () => {
    const c = { x: 200, y: 150 };
    for (const [dx, dy] of [[-100, -20], [100, -20], [-100, 20], [100, 20]]) {
      const h = { x: c.x + dx, y: c.y + dy };
      expect(resizedFontSize(40, c, h, { x: c.x + dx * 1.5, y: c.y + dy * 1.5 })).toBeCloseTo(60);
      expect(resizedFontSize(40, c, h, { x: c.x + dx * 0.5, y: c.y + dy * 0.5 })).toBeCloseTo(20);
    }
    expect(resizedFontSize(40, { x: 0, y: 0 }, { x: 10, y: 10 }, { x: 1000, y: 1000 })).toBe(200);
    expect(resizedFontSize(40, { x: 0, y: 0 }, { x: 10, y: 10 }, { x: -10, y: -10 })).toBe(8);
    expect(resizedFontSize(40, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 10 })).toBe(40);
  });
  it('width drag fixes the opposite edge and clamps', () => {
    const box = { x: 200, y: 30, width: 400, height: 80 };
    const left = resizedTextBox(box, -100, true, 1000), right = resizedTextBox(box, 100, false, 1000);
    expect([left.x, left.x + left.width, right.x, right.x + right.width]).toEqual([100, 600, 200, 700]);
    expect(resizedTextBox(box, -9999, true, 1000).x).toBe(0);
    expect(resizedTextBox(box, 9999, false, 1000).x + resizedTextBox(box, 9999, false, 1000).width).toBe(1000);
    expect(resizedTextBox(box, 9999, true, 1000).width).toBe(100);
  });
  it('aspect fit and subtitle box clamp', () => {
    expect(aspectFit({ width: 1080, height: 1920 }, { x: 0, y: 0, width: 800, height: 600 })).toEqual({ x: 231.25, y: 0, width: 337.5, height: 600 });
    expect(aspectFit({ width: 1920, height: 1080 }, { x: 0, y: 0, width: 800, height: 600 })).toEqual({ x: 0, y: 75, width: 800, height: 450 });
    expect(anchoredBox({ width: 300, height: 100 }, { width: 1080, height: 1920 }, 1, 0)).toEqual({ x: 780, y: 0, width: 300, height: 100 });
  });
  it('arrow-key nudge moves one picture pixel, ten with Shift, inside the picture', () => {
    const style = { ...standardStyle('fr'), x: 0.5, y: 0.17 };
    const r = nudged(style, 'right', 1920, 1080, false), u = nudged(style, 'up', 1920, 1080, true);
    expect(r.x).toBeCloseTo(0.5 + 1 / 1920, 12);
    expect(u.y).toBeCloseTo(0.17 + 10 / 1080, 12);
    const edge = nudged(nudged({ ...style, x: 0, y: 1 }, 'left', 1920, 1080, true), 'up', 1920, 1080, true);
    expect([edge.x, edge.y]).toEqual([0, 1]);
  });
});

const legacy = (path: string, duration: number): Project => ({ ...newProject(), videoPath: path, duration });

describe('Video editing (ripple, trim, split, dissolve)', () => {
  it('legacy video becomes one non-destructive clip', () => {
    const p = legacy('/video.mp4', 4000);
    expect(clips(p).length).toBe(1); expect(clipDuration(clips(p)[0])).toBe(4000); expect(placements(p)[0].start).toBe(0);
  });
  it('append, trim and reorder carry captions with source', () => {
    const p = { ...legacy('/a.mp4', 4000), cues: [cueOf('zh', 1500, 2500, '原字幕')] };
    const a = { ...clips(p)[0], sourceStart: 1000 }, b = newVideoClip('/b.mp4', 3000);
    const trimmed = replacingClips(p, [a, b]);
    const reordered = replacingClips(trimmed, [b, a]);
    expect([trimmed.duration, trimmed.cues[0].start, reordered.cues[0].start]).toEqual([6000, 500, 3500]);
  });
  it('split preserves source boundaries and splits crossing caption IDs', () => {
    const p = { ...legacy('/a.mp4', 4000), cues: [cueOf('fr', 1000, 3000, 'Bonjour')] };
    const q = splittingClip(p, clips(p)[0].id, 2000);
    expect(q.duration).toBe(4000); expect(clips(q).length).toBe(2); expect(clips(q)[1].sourceStart).toBe(2000);
    expect(q.cues.length).toBe(2); expect(new Set(q.cues.map((c) => c.id)).size).toBe(2);
    expect(q.cues.reduce((s, c) => s + c.end - c.start, 0)).toBe(2000);
  });
  it('dissolve shortens timeline without overlapping captions', () => {
    let p = legacy('/a.mp4', 4000);
    const a = clips(p)[0]; const b = newVideoClip('/b.mp4', 4000);
    p = replacingClips(p, [a, b]);
    p.cues = [cueOf('zh', 0, 4000, '一'), cueOf('zh', 4000, 8000, '二')];
    const q = replacingClips(p, [a, { ...b, transition: 1000 }]);
    validate(q);
    expect([q.duration, q.cues[0].end, q.cues[1].start]).toEqual([7000, 3500, 3500]);
  });
  it('clip edits reject invalid source bounds, transitions and NaN effects', () => {
    const p = newProject();
    const c = newVideoClip('a.mp4', 4000);
    expect(rejects(() => replacingClips(p, [{ ...c, sourceEnd: 5000 }]))).toBe(true);
    expect(rejects(() => replacingClips(p, [{ ...c, transition: 1000 }]))).toBe(true);
    expect(rejects(() => replacingClips(p, [{ ...c, effects: { ...c.effects, contrast: NaN } }]))).toBe(true);
  });
  it('removing a clip removes its captions and ripples remaining material', () => {
    let p = legacy('a.mp4', 2000);
    const a = clips(p)[0], b = newVideoClip('b.mp4', 2000);
    p = replacingClips(p, [a, b]);
    p.cues = [cueOf('zh', 500, 1000, '一'), cueOf('zh', 2500, 3000, '二')];
    const q = replacingClips(p, [b]);
    expect([q.duration, q.cues.length, q.cues[0].text, q.cues[0].start]).toEqual([2000, 1, '二', 500]);
  });
  it('trim-left and trim-right buttons map source points and carry captions', () => {
    const p = { ...legacy('a.mp4', 4000), cues: [cueOf('zh', 1000, 3000, '中间')] };
    const q = trimmingClip(p, clips(p)[0].id, 2000, true);
    expect([q.duration, clips(q)[0].sourceStart, q.cues[0].start, q.cues[0].end]).toEqual([2000, 2000, 0, 1000]);
    let r = legacy('a.mp4', 4000);
    const a = clips(r)[0]; r = replacingClips(r, [a, newVideoClip('b.mp4', 2000)]);
    r.cues = [cueOf('fr', 1000, 3000, 'Un'), cueOf('fr', 4500, 5000, 'Deux')];
    const s = trimmingClip(r, a.id, 2000, false);
    expect([s.duration, s.cues[0].end, s.cues[1].start, placements(s)[1].start]).toEqual([4000, 2000, 2500, 2000]);
    expect(rejects(() => trimmingClip(p, clips(p)[0].id, 0, true))).toBe(true);
    expect(rejects(() => trimmingClip(p, clips(p)[0].id, 4000, false))).toBe(true);
  });
  it('erase regions persist and survive split; invalid ones are rejected', () => {
    const clip = newVideoClip('a.mp4', 4000);
    const region = { id: crypto.randomUUID().toUpperCase(), x: 0.1, y: 0.1, width: 0.7, height: 0.2, sourceStart: 500, sourceEnd: 3500 };
    const p = replacingClips(newProject(), [{ ...clip, eraseRegions: [region] }]);
    const split = roundTrip(splittingClip(p, clip.id, 2000));
    expect(clips(split).every((c) => JSON.stringify(c.eraseRegions) === JSON.stringify([region]))).toBe(true);
    expect(rejects(() => replacingClips(newProject(), [{ ...clip, eraseRegions: [{ ...region, x: 0.9, width: 0.2 }] }]))).toBe(true);
    expect(rejects(() => replacingClips(newProject(), [{ ...clip, eraseRegions: [{ ...region, sourceStart: 4000, sourceEnd: 4000 }] }]))).toBe(true);
  });
  it('media insertion duplicates range with fresh ID and ripples subtitles; respects locks', () => {
    let p = replacingClips(newProject(), [{ ...newVideoClip('a.mp4', 4000), sourceStart: 1000 }, newVideoClip('b.mp4', 2000)]);
    p.cues = [cueOf('fr', 3500, 4000, 'B')];
    const a = clips(p)[0];
    const q = insertingCopy(p, a.id, 1);
    expect([clips(q).length, clips(q)[1].id !== a.id, clips(q)[1].sourceStart, q.duration, q.cues[0].start]).toEqual([3, true, 1000, 8000, 6500]);
    p = { ...p, lockVideoTrack: true };
    expect(rejects(() => insertingCopy(p, a.id, 0))).toBe(true);
  });
  it('main video can start at five seconds; collisions are rejected', () => {
    let p = replacingClips(newProject(), [newVideoClip('a.mp4', 2000)]);
    p.cues = [cueOf('fr', 0, 1000, 'x')];
    p = movingMainClip(p, clips(p)[0].id, 5000);
    expect([placements(p)[0].start, p.duration, p.cues[0].start]).toEqual([5000, 7000, 5000]);
    const r = roundTrip(p);
    expect(placements(r)[0].start).toBe(5000);
    let two = replacingClips(newProject(), [newVideoClip('a.mp4', 2000), newVideoClip('b.mp4', 2000)]);
    expect(rejects(() => movingMainClip(two, clips(two)[1].id, 1000))).toBe(true);
    two = { ...two, lockVideoTrack: true };
    expect(rejects(() => movingMainClip(two, clips(two)[1].id, 5000))).toBe(true);
  });
});

describe('Multiple tracks', () => {
  it('additional tracks keep absolute time and extend duration without moving captions', () => {
    const p = { ...replacingClips(newProject(), [newVideoClip('a.mp4', 2000)]), cues: [cueOf('fr', 0, 1000, 'Main')] };
    const q = addingLayer(p, clips(p)[0].id, 1500);
    expect([q.duration, layers(q)[0].clip.id !== clips(p)[0].id]).toEqual([3500, true]);
    expect(q.cues).toEqual(p.cues);
    const r = replacingLayers(q, [{ ...layers(q)[0], start: 500 }]);
    expect([r.duration, replacingLayers(r, []).duration]).toEqual([2500, 2000]);
  });
  it('dropped files form one new track', () => {
    let p = replacingClips(newProject(), [newVideoClip('a.mp4', 2000)]);
    p = addingLayer(p, clips(p)[0].id, 0);
    const q = addingLayerTrack(p, [newVideoClip('b.mp4', 1000), { ...newVideoClip('c.mp4', 500), timelineGap: 300 }], 1500);
    const track = layerTracks(q)[0];
    expect([layerTracks(q).length, track.length, track.map((l) => l.start), q.duration]).toEqual([2, 2, [1500, 2500], 3000]);
    expect(track.every((l) => layerTrackId(l) === layerTrackId(track[0]) && l.clip.timelineGap === undefined)).toBe(true);
  });
  it('stacking order: the newest track is on top and persists', () => {
    const p = replacingClips(newProject(), [newVideoClip('a.mp4', 2000)]);
    const q = addingLayer(p, clips(p)[0].id, 0);
    const r = addingLayer(q, clips(p)[0].id, 100);
    expect(renderPlacements(r)[renderPlacements(r).length - 1].clip.id).toBe(layers(r)[0].clip.id);
    expect(roundTrip(r)).toEqual(r);
  });
  it('transfer moves the original clip to a new track without rippling others', () => {
    const p = replacingClips(newProject(), [newVideoClip('a.mp4', 2000), newVideoClip('b.mp4', 2000)]);
    const b = clips(p)[1];
    const q = transferringClip(p, b.id, { kind: 'newTrack' }, 500);
    expect([clips(q).length, layers(q)[0].clip.id, layers(q)[0].start, q.duration]).toEqual([1, b.id, 500, 2500]);
  });
  it('cutting a layer keeps the track and timing', () => {
    let p = replacingClips(newProject(), [newVideoClip('a.mp4', 4000)]);
    p = addingLayer(p, clips(p)[0].id, 0);
    const q = cuttingLayer(p, layers(p)[0].clip.id, 1500);
    expect(layerTracks(q).length).toBe(1);
    expect(layers(q).map((l) => [l.start, clipDuration(l.clip)])).toEqual([[0, 1500], [1500, 2500]]);
  });
});

describe('Music', () => {
  it('music and mute persist; timeline extent exceeds video without changing duration', () => {
    const m = { ...newMusic('中文 音乐.mp3', 4000), start: 500, sourceStart: 100, sourceEnd: 1600, volume: 0.4 };
    const q: Project = { ...newProject(), duration: 2000, backgroundMusic: [m], muteVideoAudio: true };
    validate(q);
    expect(roundTrip(q).backgroundMusic).toEqual([m]);
    const long: Project = { ...newProject(), duration: 41000, backgroundMusic: [{ ...newMusic('two minutes.mp3', 120000), start: 5000 }] };
    expect([timelineExtent(long), roundTrip(long).duration]).toEqual([125000, 41000]);
  });
  it('validation rejects reversed ranges, invalid volume and duplicate IDs', () => {
    const m = newMusic('a.mp3', 2000);
    expect(rejects(() => validate({ ...newProject(), backgroundMusic: [{ ...m, sourceEnd: 0 }] }))).toBe(true);
    expect(rejects(() => validate({ ...newProject(), backgroundMusic: [{ ...m, volume: NaN }] }))).toBe(true);
    expect(rejects(() => validate({ ...newProject(), backgroundMusic: [m, m] }))).toBe(true);
  });
  it('split and trims keep source continuity and absolute positions', () => {
    const m = { ...newMusic('music.mp3', 8000), start: 1000, sourceStart: 2000, sourceEnd: 5000, volume: 0.25 };
    const q = { ...base(), backgroundMusic: [m] };
    const r = cuttingMusic(q, m.id, 2500);
    const list = r.backgroundMusic!;
    expect([list.length, list[0].id === m.id, list[0].sourceEnd, list[1].sourceStart, list[1].start, list[1].sourceEnd, list[1].volume]).toEqual([2, true, 3500, 3500, 2500, 5000, 0.25]);
    expect(r.cues).toEqual(q.cues);
    const left = cuttingMusic(q, m.id, 2500, true).backgroundMusic![0];
    const right = cuttingMusic(q, m.id, 2500, false).backgroundMusic![0];
    expect([left.start, left.sourceStart, left.sourceEnd, right.start, right.sourceStart, right.sourceEnd]).toEqual([2500, 3500, 5000, 1000, 2000, 3500]);
    const short: Project = { ...newProject(), duration: 2000, backgroundMusic: [newMusic('m.mp3', 8000)] };
    const id = short.backgroundMusic![0].id;
    expect([0, 2000, 3000].every((t) => rejects(() => cuttingMusic(short, id, t)))).toBe(true);
  });
  it('audio-only timeline length follows audio and keeps lyrics valid', () => {
    let q: Project = { ...newProject(), videoClips: [], backgroundMusic: [newMusic('song.mp3', 10_000)] };
    q = syncingAudioOnlyDuration(q);
    q.cues = [cueOf('fr', 1000, 9500, 'la')];
    validate(q);
    const cut = syncingAudioOnlyDuration(cuttingMusic(q, q.backgroundMusic![0].id, 5000, false));
    expect([cut.duration, cut.cues[0].end]).toEqual([5000, 5000]);
  });
});

describe('Project speed and persistence', () => {
  it('project speed preserves editing times and round trips', () => {
    const p = { ...newProject(), duration: 10000 };
    expect(exportDuration(p)).toBe(10000);
    expect(exportDuration({ ...p, playbackRate: 2 })).toBe(5000);
    expect(exportDuration({ ...p, playbackRate: 0.25 })).toBe(40000);
    for (const s of [0, 0.1, 3, Infinity, NaN]) expect(rejects(() => validate({ ...p, playbackRate: s }))).toBe(true);
  });
  it('native JSON (upper-case UUIDs, sorted keys) decodes; unknown fields survive', () => {
    const p = replacingClips(newProject(), [newVideoClip('/Users/me/Movies/a.mov', 3000)]);
    const json = JSON.parse(encodeProject(p));
    json.futureNativeField = { keep: true };
    json.cues = [{ id: 'abcdef01-2345-6789-abcd-ef0123456789', language: 'fr', start: 0, end: 1000, text: 'Salut' }];
    const decoded = decodeProject(json);
    expect(decoded.cues[0].id).toBe('ABCDEF01-2345-6789-ABCD-EF0123456789');
    expect(JSON.parse(encodeProject(decoded)).futureNativeField).toEqual({ keep: true });
    expect(rejects(() => decodeProject({ ...json, cues: [{ ...json.cues[0], id: 'not-a-uuid' }] }))).toBe(true);
    expect(rejects(() => decodeProject({ ...json, duration: '5000' }))).toBe(true);
  });
  it('legacy project without text tracks / speed / look decodes', () => {
    const p = replacingClips(newProject(), [newVideoClip('/a.mov', 3000)]);
    const json = JSON.parse(encodeProject(p));
    delete json.textTracks;
    const loaded = decodeProject(json);
    expect(loaded.textTracks).toBeUndefined();
    expect(clips(loaded)[0].speed).toBeUndefined();
    expect(loaded.duration).toBe(3000);
  });
});

describe('Clip speed and ramps', () => {
  it('clip speed changes timeline length and carries captions and later clips', () => {
    const q = { ...replacingClips(newProject(), [newVideoClip('/a.mov', 4000), newVideoClip('/b.mov', 2000)]) };
    q.cues = [cueOf('fr', 2000, 3000, 'a'), cueOf('fr', 4500, 5000, 'b')];
    const fast = replacingClips(q, [withSpeed(clips(q)[0], 2), clips(q)[1]]);
    const slow = replacingClips(q, [withSpeed(clips(q)[0], 0.5), clips(q)[1]]);
    expect([fast.duration, fast.cues.map((c) => c.start), fast.cues.map((c) => c.end), slow.duration, slow.cues.map((c) => c.start)])
      .toEqual([4000, [1000, 2500], [1500, 3000], 10000, [4000, 8500]]);
    const split = splittingClip(fast, clips(fast)[0].id, 500);
    const trimmed = trimmingClip(fast, clips(fast)[0].id, 1000, true);
    expect([clips(split)[0].sourceEnd, clips(split)[1].speed, split.duration, clips(trimmed)[0].sourceStart, trimmed.cues[0].start]).toEqual([1000, 2, 4000, 2000, 0]);
    const bad = structuredClone(q); bad.videoClips![0].speed = 20;
    expect(rejects(() => validate(bad))).toBe(true);
  });
  it('speed ramp maps source and timeline consistently and survives splits', () => {
    const b = newVideoClip('/a.mov', 6000);
    for (const preset of SPEED_RAMP_PRESETS) {
      const clip = withRamp(b, presetPoints(preset, 0, 6000));
      expect(isSpeedValid(clip)).toBe(true);
      expect(clipDuration(clip)).toBe(speedSegments(clip).reduce((s, x) => s + x.duration, 0));
      for (let o = 0; o < clipDuration(clip); o += 97) expect(Math.abs(timelineOffsetOfSource(clip, sourceTimeAtOffset(clip, o)) - o)).toBeLessThanOrEqual(3);
    }
    const hero = withRamp(b, presetPoints('hero', 0, 6000));
    expect(clipDuration(hero)).toBeGreaterThan(4000);
    expect(speedAtSource(hero, 3000)).toBe(0.25);
    const q = { ...replacingClips(newProject(), [hero]), cues: [cueOf('fr', 1000, 2000, 'x')] };
    const split = splittingClip(q, hero.id, Math.trunc(clipDuration(hero) / 2));
    expect(Math.abs(split.duration - q.duration)).toBeLessThanOrEqual(3);
    expect(clips(split).every((c) => JSON.stringify(c.speedRamp) === JSON.stringify(hero.speedRamp))).toBe(true);
    expect(split.cues[0].start).toBe(1000);
    expect(isSpeedValid({ ...hero, speedRamp: [{ time: 3000, speed: 1 }, { time: 1000, speed: 2 }] })).toBe(false);
    let layered = replacingLayers(replacingClips(newProject(), [newVideoClip('/m.mov', 20000)]), [newLayer(hero, 1000)]);
    layered = cuttingLayer(layered, hero.id, 1000 + Math.trunc(clipDuration(hero) / 3));
    const ls = layers(layered);
    expect(ls.length).toBe(2);
    expect(ls[1].start).toBe(ls[0].start + clipDuration(ls[0].clip));
  });
});

describe('Beats, LUTs and looks', () => {
  it('beat detector finds a 120 BPM click track', () => {
    const rate = 22050; const samples = new Float32Array(rate * 12);
    let seed = 7;
    for (let i = 0; i < samples.length; i++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; samples[i] = (((seed >>> 16) % 2000) - 1000) / 40000; }
    const clicks: number[] = [];
    for (let k = 0; k < 24; k++) {
      const start = Math.trunc((0.25 + k * 0.5) * rate); clicks.push(Math.trunc((0.25 + k * 0.5) * 1000));
      for (let j = 0; j < Math.trunc(rate * 0.03) && start + j < samples.length; j++) samples[start + j] += Math.sin(j * 0.9) * Math.exp(-j / 200);
    }
    const result = analyzeBeats(samples, rate)!;
    expect(Math.abs(result.bpm - 120)).toBeLessThan(2);
    const matched = result.beats.filter((b) => clicks.some((c) => Math.abs(c - b) <= 40)).length;
    expect(matched).toBeGreaterThanOrEqual(20);
    expect(result.beats.length).toBeLessThanOrEqual(26);
    expect(analyzeBeats(new Float32Array(22050 * 4), 22050)).toBeUndefined();
  });
  it('auto cut to beat lands cuts on beats, keeps captions with clips and respects locks', () => {
    const q = replacingClips(newProject(), [newVideoClip('/a.mov', 5300), newVideoClip('/b.mov', 2100), newVideoClip('/c.mov', 700)]);
    q.cues = [cueOf('fr', 5400, 6000, 'b')];
    const points = cutPoints(Array.from({ length: 40 }, (_, i) => i * 500), 2);
    expect(points.slice(0, 3)).toEqual([0, 1000, 2000]);
    const { project: cut, aligned } = cuttingToBeat(q, points);
    expect([aligned, placements(cut).map((x) => x.start + clipDuration(x.clip)), clips(cut)[1].sourceStart, cut.cues[0].start]).toEqual([2, [5000, 7000, 7700], 0, 5100]);
    expect(placements(cuttingToBeat(q, points, 1).project).map((x) => x.start + clipDuration(x.clip))).toEqual([1000, 2000, 2700]);
    expect(rejects(() => cuttingToBeat({ ...q, lockVideoTrack: true }, points))).toBe(true);
  });
  it('cube LUT parser reads 3D and 1D tables, rejects bad files and resamples large cubes', () => {
    let text = 'TITLE "t"\n# comment\nLUT_3D_SIZE 2\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX 1 1 1\n';
    for (let b = 0; b < 2; b++) for (let g = 0; g < 2; g++) for (let r = 0; r < 2; r++) text += `${1 - r} ${g} ${b}\n`;
    const lut = parseCube(text);
    expect([lut.size, lut.data.length, lut.data[0], lut.data[4]]).toEqual([2, 32, 1, 0]);
    expect(sampleCube(lut, [0.25, 0.5, 1])[0]).toBeCloseTo(0.75, 9);
    const oneD = parseCube('LUT_1D_SIZE 2\n0 0 0\n0.5 1 1\n');
    expect(oneD.size).toBe(33);
    expect(sampleCube(oneD, [1, 0.5, 0])[0]).toBeCloseTo(0.5, 6);
    expect(sampleCube(oneD, [1, 0.5, 0])[1]).toBeCloseTo(0.5, 6);
    let big = 'LUT_3D_SIZE 65\n';
    for (let b = 0; b < 65; b++) for (let g = 0; g < 65; g++) for (let r = 0; r < 65; r++) big += `${r / 64} ${g / 64} ${b / 64}\n`;
    const resampled = parseCube(big);
    expect(resampled.size).toBe(33);
    expect(Math.abs(sampleCube(resampled, [0.3, 0.6, 0.9])[2] - 0.9)).toBeLessThan(1e-3);
    expect(rejects(() => parseCube('LUT_3D_SIZE 2\n0 0 0\n'))).toBe(true);
    expect(rejects(() => parseCube('LUT_3D_SIZE 2\nDOMAIN_MAX 2 2 2\n'))).toBe(true);
  });
  it('built-in looks stay in range and black-and-white has no colour', () => {
    for (const look of BUILT_IN_LOOKS) expect(Array.from(bakeLook(look, 9).data).every((v) => v >= 0 && v <= 1)).toBe(true);
    const c = mapLook('blackWhite', [0.9, 0.2, 0.1]);
    expect(c[0] === c[1] && c[1] === c[2]).toBe(true);
  });
  it('clip looks persist, copy through splits and invalid intensity is rejected', () => {
    let q = replacingClips(newProject(), [newVideoClip('/a.mov', 4000)]);
    q = replacingClips(q, [{ ...clips(q)[0], look: { builtIn: 'tealOrange', intensity: 0.6 } }]);
    const split = splittingClip(q, clips(q)[0].id, 2000);
    expect(roundTrip(q)).toEqual(q);
    expect(clips(split).every((c) => c.look?.builtIn === 'tealOrange')).toBe(true);
    const bad = structuredClone(q); bad.videoClips![0].look = { builtIn: 'vivid', intensity: 1.5 };
    expect(rejects(() => validate(bad))).toBe(true);
  });
});

describe('Split screen, canvas and cover', () => {
  it('split layouts give non-overlapping cells in reading order', () => {
    const column = layoutCells('column', 3), row = layoutCells('row', 3), grid = layoutCells('grid', 4);
    expect(layoutCells('grid', 3)).toEqual([]);
    expect(column[0].y).toBeCloseTo(2 / 3); expect(row[2].x).toBeCloseTo(2 / 3);
    expect(grid[0]).toEqual({ x: 0, y: 0.5, width: 0.5, height: 0.5 });
    expect(canvasSize('portrait', { width: 1920, height: 1080 })).toEqual({ width: 1080, height: 1920 });
    expect(canvasSize('square', { width: 1281, height: 721 })).toEqual({ width: 1282, height: 1282 });
    expect([...column, ...row, ...grid].every(isFrameValid)).toBe(true);
  });
  it('split screen without main video uses the first as main and starts all at zero', () => {
    const videos = [0, 1, 2].map((i) => newVideoClip(`v${i}.mp4`, 1000 * (i + 2)));
    const p = addingSplitScreen(newProject(), videos, 'column', 'portrait', 5000);
    expect(clips(p).map((c) => c.id)).toEqual([videos[0].id]);
    expect(layerTracks(p).length).toBe(2);
    expect(layers(p).every((l) => l.start === 0)).toBe(true);
    expect(p.duration).toBe(4000);
    expect(roundTrip(p)).toEqual(p);
  });
  it('auto canvas fits each video whole', () => {
    const column = fittedCells('column', [16 / 9, 4 / 3])!;
    const ratio = 1 / (9 / 16 + 3 / 4);
    expect(column.canvasRatio).toBeCloseTo(ratio, 9);
    const videos = [newVideoClip('a.mp4', 1000), newVideoClip('b.mp4', 1000)];
    const p = addingSplitScreen(newProject(), videos, 'column', 'fitVideos', 0, [16 / 9, 16 / 9]);
    expect(p.canvasRatio).toBeCloseTo(8 / 9, 9);
    expect(canvasSize('fitVideos', { width: 1920, height: 1080 }, p.canvasRatio)).toEqual({ width: 1706, height: 1920 });
  });
  it('a shorter split cell holds its last frame; dividers move shared edges', () => {
    const p = addingSplitScreen(newProject(), [newVideoClip('short.mp4', 2000), newVideoClip('long.mp4', 6000)], 'column', 'portrait', 0);
    const short = renderPlacements(p).find((x) => clipDuration(x.clip) === 2000)!;
    expect([p.duration, visibleEnd(p, short), splitDividers(p, 4000).length]).toEqual([6000, 6000, 1]);
    const d = splitDividers(p, 1000)[0];
    const moved = movingSplitDivider(p, d, 0.3);
    expect(clips(moved)[0].frame).toEqual({ x: 0, y: 0.3, width: 1, height: 0.7 });
  });
  it('ending together trims the longer split videos', () => {
    const p = addingSplitScreen(newProject(), [newVideoClip('a.mp4', 2000), newVideoClip('b.mp4', 5000)], 'row', 'source', 0);
    const q = endingTogether(p, clips(p)[0].id);
    expect(q.duration).toBe(2000);
  });
  it('cover frame time stays inside the project; only image covers with the switch replace the picture', () => {
    expect(coverFrameTime({ time: 9000 }, 5000)).toBe(4999);
    expect(replacementImagePath({ imagePath: 'a.jpg' })).toBeUndefined();
    expect(replacementImagePath({ imagePath: 'a.jpg', replacesPicture: true })).toBe('a.jpg');
    expect(replacementImagePath({ time: 10, replacesPicture: true })).toBeUndefined();
  });
  it('export bitrate follows the sources between floor and ceiling (native check)', () => {
    expect(targetBitRate(1024, 1024, false, 400_000)).toBe(800_000);
    expect(targetBitRate(1920, 1080, false, 30_000_000)).toBe(1920 * 1080 * 6);
    expect(targetBitRate(1920, 1080, false, 5_000_000)).toBe(7_500_000);
    expect(peakSourceRate([{ start: 0, end: 5000, rate: 4_000_000 }, { start: 0, end: 5000, rate: 4_000_000 }, { start: 5000, end: 9000, rate: 3_000_000 }])).toBe(8_000_000);
    expect(targetBitRate(1920, 1080, false, 0)).toBe(1920 * 1080 * 6);
    expect(targetBitRate(1920, 1080, false, 20_000_000, true)).toBe(518_400);
    expect(targetBitRate(1024, 1024, false, 0, true)).toBe(300_000);
    expect(targetBitRate(3840, 2160, true, 1_000_000)).toBe(Math.trunc(3840 * 2160 * 1.2));
  });
});


describe('cleanTranslation', () => {
  it('removes degenerate machine-translation output', () => {
    expect(cleanTranslation('呃.................................')).toBe('呃…');
    expect(cleanTranslation('我们是否一直需要它???????????')).toBe('我们是否一直需要它?');
    expect(cleanTranslation('手机、把手上 病毒 病毒 病毒 病毒 病毒')).toBe('手机、把手上 病毒');
    expect(cleanTranslation('如果你生病了,你必须戴面具,你需要戴面具,你需要戴面具')).toBe('如果你生病了,你必须戴面具,你需要戴面具');
    expect(cleanTranslation('是的。 。 。 是的。')).toBe('是的。');
    expect(cleanTranslation('我们还有一周时间,我...,我...,我...,我...,,,,我们有一个星期。')).toBe('我们还有一周时间,我...,我们有一个星期。');
  });
  it('leaves ordinary text alone', () => {
    for (const s of ['但是呼吸道病毒 我们', 'Uh...', "If you're sick, you'll have to wear a mask.", '非常非常好', '哈哈哈', '谢谢谢谢', 'Mississippi', '1000000 欧元', 'www.example.com'])
      expect(cleanTranslation(s)).toBe(s);
  });
});

describe('Sentence grouping for translation', () => {
  const fr = (start: number, end: number, text: string) => cueOf('fr', start, end, text);

  it('groups fragments up to the end of a sentence', () => {
    const cues = [fr(0, 1000, 'Et puis avec la main on'), fr(1000, 2000, 'se contamine.'), fr(2000, 3000, 'Il faut se laver les mains !'), fr(3000, 4000, 'Voilà')];
    const groups = groupCuesForTranslation(cues);
    expect(groups.map((g) => g.indices)).toEqual([[0, 1], [2], [3]]);
    expect(groups[0].text).toBe('Et puis avec la main on se contamine.');
  });
  it('ends a group at the caps, a long silence or a change of language', () => {
    const many = Array.from({ length: 6 }, (_, i) => fr(i * 1000, i * 1000 + 900, `mot${i}`));
    expect(groupCuesForTranslation(many, { maxCues: 4 }).map((g) => g.indices)).toEqual([[0, 1, 2, 3], [4, 5]]);
    expect(groupCuesForTranslation([fr(0, 1000, 'a'.repeat(150)), fr(1000, 2000, 'b'.repeat(100))]).map((g) => g.indices)).toEqual([[0], [1]]);
    expect(groupCuesForTranslation([fr(0, 1000, 'bonjour'), fr(5000, 6000, 'tout le monde')]).map((g) => g.indices)).toEqual([[0], [1]]);
    expect(groupCuesForTranslation([fr(0, 1000, 'bonjour'), cueOf('en', 1000, 2000, 'hello')]).map((g) => g.indices)).toEqual([[0], [1]]);
    expect(groupCuesForTranslation([fr(0, 1000, 'Quoi ?»'), fr(1000, 2000, 'rien')]).map((g) => g.indices)).toEqual([[0], [1]]);
  });
  it('joins Chinese cues without spaces', () => {
    expect(groupCuesForTranslation([cueOf('zh', 0, 1000, '我们'), cueOf('zh', 1000, 2000, '走吧')])[0].text).toBe('我们，走吧');
    expect(groupCuesForTranslation([cueOf('zh', 0, 1000, '你好，'), cueOf('zh', 1000, 2000, '朋友')])[0].text).toBe('你好，朋友');
  });

  it('splits Chinese at punctuation near the proportional point', () => {
    expect(splitTranslation('然后用手，我们就会被污染。', [23, 13], 'zh')).toEqual(['然后用手', '我们就会被污染。']);
  });
  it('splits Chinese between words when there is no punctuation, never inside a Latin word', () => {
    expect(splitTranslation('然后我们用手就会被污染了', [1, 1], 'zh')).toEqual(['然后我们用手', '就会被污染了']);
    expect(splitTranslation('假期前还有一周', [1, 1], 'zh')).toEqual(['假期前', '还有一周']); // not 假期前还|有一周
    expect(splitTranslation('所以病毒主要通过手传播 然后用双手污染', [58, 36], 'zh')).toEqual(['所以病毒主要通过手传播', '然后用双手污染']);
    const parts = splitTranslation('我们用COVID测试', [1, 1], 'zh');
    expect(parts.join('')).toBe('我们用COVID测试');
    expect(parts.some((p) => /^[A-Z]+$/.test(p) || /[A-Z]$/.test(p) && /^[A-Z]/.test(parts[parts.indexOf(p) + 1] ?? ''))).toBe(false);
  });
  it('splits Latin text at word boundaries, preferring punctuation', () => {
    expect(splitTranslation('And then with the hand, we get contaminated.', [23, 13], 'en')).toEqual(['And then with the hand', 'we get contaminated.']);
    expect(splitTranslation('one two three four', [1, 1], 'en')).toEqual(['one two', 'three four']);
    expect(splitTranslation('one two three four', [1, 1, 1, 1], 'en')).toEqual(['one', 'two', 'three', 'four']);
  });
  it('never invents text: empty stays empty and too few cut points leave parts empty', () => {
    expect(splitTranslation('', [3, 4], 'zh')).toEqual(['', '']);
    expect(splitTranslation('Hello', [3, 4], 'en')).toEqual(['Hello', '']);
    expect(splitTranslation('Hi there', [1, 1, 1], 'en')).toEqual(['Hi', 'there', '']);
    expect(splitTranslation(' 你好 ', [5], 'zh')).toEqual(['你好']);
  });

  it('distributes group translations back to cue ids, keeping timing and links through the merge', () => {
    const cues = [fr(0, 1000, 'Et puis avec la main on'), fr(1000, 2000, 'se contamine.'), fr(2000, 3000, 'Merci.')];
    const groups = groupCuesForTranslation(cues);
    const translations = distributeTranslations(groups, ['然后用手，我们就会被污染。', ''], cues, 'zh');
    expect(translations).toEqual([{ id: cues[0].id, text: '然后用手' }, { id: cues[1].id, text: '我们就会被污染。' }, { id: cues[2].id, text: '' }]);
    const merged = mergeTranslationsSkippingEmpty(translations, cues, 'zh');
    expect(merged.skipped).toBe(1);
    expect(merged.cues.map((c) => [c.start, c.end, c.sourceID, c.text])).toEqual([[0, 1000, cues[0].id, '然后用手'], [1000, 2000, cues[1].id, '我们就会被污染。']]);
  });
});

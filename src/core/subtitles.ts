// Port of SRT / Translator (Project.swift), LRC (Lyrics.swift) and the Whisper post-processing rules of
// Assets/Skills/video-generate-multilingual-subtitles/scripts/transcribe_srt.py, plus WebVTT for the web app.
import type { Cue, Language } from './types';
import { invalid, newId } from './util';

// ---------------- SRT ----------------

const pad = (n: number, w: number) => String(Math.trunc(n)).padStart(w, '0');

export function srtTimestamp(ms: number): string {
  return `${pad(ms / 3600000, 2)}:${pad((ms / 60000) % 60, 2)}:${pad((ms / 1000) % 60, 2)},${pad(ms % 1000, 3)}`;
}

const INT = /^[+-]?\d+$/;

export function srtTime(value: string): number {
  const p = value.replace(/^[ \t]+|[ \t]+$/g, '').replaceAll('.', ',').split(/[:,]/).filter((x) => x !== '');
  const ok = p.length === 4 && p.every((x) => INT.test(x));
  const [h, m, s, ms] = ok ? p.map(Number) : [NaN, NaN, NaN, NaN];
  if (!ok || !(h >= 0 && m >= 0 && m < 60 && s >= 0 && s < 60 && ms >= 0 && ms < 1000 && h < 100000)) throw invalid('无效时间：{0}', [value]);
  return h * 3600000 + m * 60000 + s * 1000 + ms;
}

function normalizeNewlines(source: string): string {
  return source.replaceAll('\uFEFF', '').replaceAll('\r\n', '\n').replaceAll('\r', '\n');
}

const blankLine = (line: string) => line.replace(/[ \t]/g, '') === '';

/** Strict parser with the native app's rules: ordered, non-overlapping, non-empty cues. */
export function parseSRT(source: string, language: Language): Cue[] {
  const cues: Cue[] = [];
  let lines: string[] = [];
  const flush = () => {
    if (lines.length === 0) return;
    if (!(lines.length >= 3 && INT.test(lines[0].trim()))) throw invalid('SRT 条目格式错误');
    const times = lines[1].split('-->');
    if (times.length !== 2) throw invalid('SRT 时间格式错误');
    const start = srtTime(times[0]), end = srtTime(times[1]);
    const text = lines.slice(2).join(language === 'zh' ? '，' : '\n').trim();
    if (!(end > start && start >= (cues.length ? cues[cues.length - 1].end : 0) && text !== '')) throw invalid('SRT 包含重叠、空文本或无效时段');
    cues.push({ id: newId(), language, start, end, text });
    lines = [];
  };
  for (const line of normalizeNewlines(source).split('\n')) {
    if (blankLine(line)) flush(); else lines.push(line);
  }
  flush();
  return cues;
}

export interface LenientResult { cues: Cue[]; skipped: number; adjusted: number }

/**
 * Lenient import for real-world files: malformed blocks are skipped, overlapping cues are shortened so the
 * track stays valid, and the number of changes is reported to the user instead of silently fixing them.
 */
export function parseSubtitlesLenient(source: string, language: Language): LenientResult {
  const text = normalizeNewlines(source);
  const isVtt = /^\s*WEBVTT/.test(text);
  const raw: { start: number; end: number; text: string }[] = [];
  let skipped = 0;
  for (const block of text.split(/\n[ \t]*\n/)) {
    const lines = block.split('\n').filter((l) => !blankLine(l));
    if (lines.length === 0) continue;
    const timeIndex = lines.findIndex((l) => l.includes('-->'));
    if (timeIndex < 0) { if (!(isVtt && /^(WEBVTT|NOTE|STYLE|REGION)/.test(lines[0]))) skipped++; continue; }
    const [a, b] = lines[timeIndex].split('-->');
    try {
      const start = isVtt ? vttTime(a) : srtTime(a);
      const end = isVtt ? vttTime(b.trim().split(/\s+/)[0]) : srtTime(b.trim().split(/\s+/)[0]);
      const body = lines.slice(timeIndex + 1).map((l) => (isVtt ? stripVttTags(l) : stripSrtTags(l)).trim()).filter((l) => l !== '');
      const joined = body.join(language === 'zh' ? '，' : '\n').trim();
      if (!(end > start) || joined === '') { skipped++; continue; }
      raw.push({ start, end, text: joined });
    } catch { skipped++; }
  }
  raw.sort((x, y) => x.start - y.start);
  const cues: Cue[] = [];
  let adjusted = 0;
  for (const r of raw) {
    const prev = cues[cues.length - 1];
    let start = r.start;
    if (prev && start < prev.end) {
      if (r.end <= prev.end) { skipped++; continue; }
      start = prev.end; adjusted++;
    }
    cues.push({ id: newId(), language, start, end: r.end, text: r.text });
  }
  return { cues, skipped, adjusted };
}

const stripSrtTags = (s: string) => s.replace(/<\/?(b|i|u|font)[^>]*>/gi, '').replace(/\{\\[^}]*\}/g, '');

export function encodeSRT(cues: Cue[]): string {
  const sorted = cues.slice().sort((a, b) => a.start - b.start);
  return sorted.map((c, i) => `${i + 1}\n${srtTimestamp(c.start)} --> ${srtTimestamp(c.end)}\n${c.text}\n`).join('\n') + (cues.length ? '\n' : '');
}

/** Bilingual SRT: each block holds the primary line and the secondary language cue it overlaps most. */
export function encodeBilingualSRT(primary: Cue[], secondary: Cue[]): string {
  const merged = primary.slice().sort((a, b) => a.start - b.start).map((c) => {
    let best: Cue | undefined; let overlap = 0;
    for (const s of secondary) {
      const o = Math.min(c.end, s.end) - Math.max(c.start, s.start);
      if (o > overlap) { overlap = o; best = s; }
    }
    return { ...c, text: best ? `${c.text}\n${best.text}` : c.text };
  });
  return encodeSRT(merged);
}

// ---------------- WebVTT ----------------

export function vttTimestamp(ms: number): string {
  return `${pad(ms / 3600000, 2)}:${pad((ms / 60000) % 60, 2)}:${pad((ms / 1000) % 60, 2)}.${pad(ms % 1000, 3)}`;
}

export function vttTime(value: string): number {
  const v = value.trim();
  const m = /^(?:(\d+):)?(\d{2}):(\d{2})\.(\d{3})$/.exec(v);
  if (!m) throw invalid('无效时间：{0}', [value]);
  const h = m[1] ? Number(m[1]) : 0, mi = Number(m[2]), s = Number(m[3]), ms = Number(m[4]);
  if (mi >= 60 || s >= 60) throw invalid('无效时间：{0}', [value]);
  return h * 3600000 + mi * 60000 + s * 1000 + ms;
}

/** Removes WebVTT markup; subtitle text is untrusted and only ever rendered as plain text. */
function stripVttTags(s: string): string {
  return s.replace(/<[^>]*>/g, '').replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&nbsp;', ' ');
}

export function encodeVTT(cues: Cue[]): string {
  const sorted = cues.slice().sort((a, b) => a.start - b.start);
  const esc = (t: string) => t.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return 'WEBVTT\n\n' + sorted.map((c, i) => `${i + 1}\n${vttTimestamp(c.start)} --> ${vttTimestamp(c.end)}\n${esc(c.text)}\n`).join('\n');
}

// ---------------- LRC ----------------

export function lrcTimestamp(ms: number): string {
  const v = Math.max(0, ms);
  return `[${pad(v / 60000, 2)}:${pad((v / 1000) % 60, 2)}.${pad((v % 1000) / 10, 2)}]`;
}

export function encodeLRC(cues: Cue[], title?: string, length?: number): string {
  const lines: string[] = [];
  if (title) lines.push(`[ti:${title.replaceAll('\n', ' ')}]`);
  if (length !== undefined && length > 0) lines.push(`[length:${pad(length / 60000, 2)}:${pad((length / 1000) % 60, 2)}]`);
  const sorted = cues.slice().sort((a, b) => a.start - b.start);
  sorted.forEach((cue, index) => {
    const text = cue.text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '').join(' ');
    lines.push(lrcTimestamp(cue.start) + text);
    const next = index + 1 < sorted.length ? sorted[index + 1].start : undefined;
    if (next === undefined || next > cue.end) lines.push(lrcTimestamp(cue.end));
  });
  return lines.join('\n') + '\n';
}

// ---------------- translation merging ----------------

export interface Translation { id: string; text: string }

const LETTER = /[\p{L}\p{M}]/u;

/** Punctuation and numeric cues can legitimately have no Han characters; only equivalent nonverbal content passes. */
function nonverbalForm(text: string): string | undefined {
  const normalized = text.normalize('NFKC');
  if (LETTER.test(normalized)) return undefined;
  const compact = Array.from(normalized).filter((ch) => !/\s/u.test(ch));
  if (compact.length >= 3 && compact.every((ch) => ch === '.')) return '...';
  return compact.length === 0 ? undefined : compact.join('');
}

const containsChinese = (text: string) => Array.from(text).some((ch) => { const v = ch.codePointAt(0)!; return v >= 0x3400 && v <= 0x9fff; });

export function mergeTranslations(translations: Translation[], source: Cue[], target: Language = 'zh'): Cue[] {
  const ids = new Set(translations.map((t) => t.id));
  const sourceIds = new Set(source.map((c) => c.id));
  if (translations.length !== source.length || ids.size !== translations.length || ids.size !== sourceIds.size || [...ids].some((id) => !sourceIds.has(id))) {
    throw invalid('翻译返回缺失或重复的字幕 ID');
  }
  const map = new Map(translations.map((t) => [t.id, t.text]));
  return source.map((cue) => {
    const text = map.get(cue.id)!.split(/\r\n|\r|\n/).filter((l) => l !== '').join(target === 'zh' ? '，' : ' ').trim();
    const nv = nonverbalForm(cue.text);
    const equivalent = nv !== undefined && nv === nonverbalForm(text);
    if (!(text !== '' && (target !== 'zh' || containsChinese(text) || equivalent))) {
      throw invalid('字幕 {0} 的翻译为空或未包含中文，请重试该批次', [srtTimestamp(cue.start)]);
    }
    return { id: newId(), language: target, start: cue.start, end: cue.end, text, sourceID: cue.id };
  });
}

/** Lenient fallback: keep every non-empty translation and skip empty or missing items. */
export function mergeTranslationsSkippingEmpty(translations: Translation[], source: Cue[], target: Language = 'zh'): { cues: Cue[]; skipped: number } {
  const map = new Map<string, string>();
  for (const item of translations) if (!map.has(item.id)) map.set(item.id, item.text);
  const cues = source.flatMap((cue) => {
    const raw = map.get(cue.id);
    if (raw === undefined) return [];
    const text = raw.split(/\r\n|\r|\n/).map((l) => l.trim()).filter((l) => l !== '').join(target === 'zh' ? '，' : ' ');
    return text === '' ? [] : [{ id: newId(), language: target, start: cue.start, end: cue.end, text, sourceID: cue.id } as Cue];
  });
  return { cues, skipped: source.length - cues.length };
}

// ---------------- sentence grouping for machine translation ----------------

/**
 * Whisper cuts cues mid-sentence ("et puis avec la main on" / "se contamine."), and a small translation
 * model translates such fragments badly. Consecutive cues are therefore translated as one sentence and the
 * translation is split back across them (see `splitTranslation`).
 */
export interface TranslationGroup { indices: number[]; text: string }

export interface GroupingOptions {
  /** Most cues in one group. */
  maxCues?: number;
  /** Most source characters in one group. */
  maxChars?: number;
  /** A silence longer than this (ms) between two cues ends the group. */
  maxGap?: number;
}

const ENDS_SENTENCE = /[.?!。？！…]["'»”’)\]）」』]*$/u;
const HAN = /\p{Script=Han}/u;

/** Joins cue texts as one sentence: a space between Latin words, nothing (or a comma) between Chinese ones. */
function joinCueTexts(texts: string[]): string {
  let out = '';
  for (const raw of texts) {
    const t = raw.replace(/\s+/g, ' ').trim();
    if (!t) continue;
    if (!out) { out = t; continue; }
    const prev = out[out.length - 1], next = t[0];
    if (HAN.test(prev) && HAN.test(next)) out += '，' + t; // Chinese cues rarely carry punctuation at the cut
    else if (HAN.test(prev) || HAN.test(next) || /[，。！？、；：]/u.test(prev)) out += t;
    else out += ' ' + t;
  }
  return out;
}

/**
 * Groups consecutive cues (sorted by start) into sentences for translation. A group ends after a cue that ends
 * a sentence (`.?!。？！…`), at a change of language, at a long silence, or when it would exceed the caps.
 * Every cue index appears in exactly one group, in order.
 */
export function groupCuesForTranslation(cues: Pick<Cue, 'text' | 'start' | 'end' | 'language'>[], options: GroupingOptions = {}): TranslationGroup[] {
  const { maxCues = 4, maxChars = 220, maxGap = 1500 } = options;
  const groups: TranslationGroup[] = [];
  let current: number[] = [];
  let chars = 0;
  const flush = () => {
    if (current.length) groups.push({ indices: current, text: joinCueTexts(current.map((i) => cues[i].text)) });
    current = []; chars = 0;
  };
  cues.forEach((cue, i) => {
    const length = cue.text.trim().length;
    const prev = current.length ? cues[current[current.length - 1]] : undefined;
    if (prev && (prev.language !== cue.language || cue.start - prev.end > maxGap || current.length >= maxCues || chars + length > maxChars)) flush();
    current.push(i);
    chars += length;
    if (ENDS_SENTENCE.test(cue.text.trim())) flush();
  });
  flush();
  return groups;
}

const WORD_CHAR = /[\p{L}\p{N}]/u;
const BREAK_AFTER = /[.?!。？！…,;:，；：、"'»”’)\]）」』]/u;

/**
 * Splits a translated sentence into `weights.length` parts whose lengths follow the weights (the source cue
 * lengths). Cuts prefer punctuation, then spaces; Chinese text may also be cut between words (or, failing
 * that, characters), Latin words never are. A part is empty only when the text has too few places to cut; empty text gives empty parts.
 */
export function splitTranslation(text: string, weights: number[], target: Language): string[] {
  const n = weights.length;
  const s = text.trim();
  if (n === 0) return [];
  if (n === 1 || !s) return [s, ...Array<string>(n - 1).fill('')].slice(0, n);
  const chars = Array.from(s);
  const len = chars.length;
  const words = target === 'zh' ? wordBoundaries(s) : undefined;
  // Candidate cut positions (a cut at k starts a new part with chars[k]) and their penalty.
  const cuts: { at: number; cost: number }[] = [];
  for (let k = 1; k < len; k++) {
    const before = chars[k - 1], after = chars[k];
    if (/\s/u.test(after) || BREAK_AFTER.test(after) && !/["'«“‘([（「『]/u.test(after)) continue; // never start a part with a space or closing punctuation
    let penalty: number;
    if (BREAK_AFTER.test(before) || /\s/u.test(before) && k >= 2 && BREAK_AFTER.test(chars[k - 2])) penalty = 0;
    // The translation model separates Chinese clauses with a space ("病毒主要通过手传播 然后用双手污染").
    else if (/\s/u.test(before)) penalty = target === 'zh' && k >= 2 && HAN.test(chars[k - 2]) ? 0 : 0.1;
    else if (target === 'zh' && (HAN.test(before) || HAN.test(after) || !(WORD_CHAR.test(before) && WORD_CHAR.test(after)))) penalty = !words || words.has(k) ? 0.3 : 0.6; // between words, else between characters
    else continue; // inside a Latin word or number
    cuts.push({ at: k, cost: penalty });
  }
  const total = weights.reduce((a, w) => a + Math.max(1, w), 0);
  const ideal: number[] = [];
  let acc = 0;
  for (let j = 0; j < n - 1; j++) { acc += Math.max(1, weights[j]); ideal.push((acc / total) * len); }
  const m = cuts.length;
  const need = n - 1;
  if (m === 0) return [s, ...Array<string>(n - 1).fill('')];
  // dp[j][c]: least cost choosing cut j at candidate c (cuts strictly increasing).
  const used = Math.min(need, m);
  const cost = (c: number, j: number) => Math.abs(cuts[c].at - ideal[j]) / len + cuts[c].cost;
  let dp = cuts.map((_, c) => cost(c, 0));
  const back: number[][] = [];
  // When there are fewer candidates than cuts, the last parts are left empty.
  for (let j = 1; j < used; j++) {
    const next = Array<number>(m).fill(Infinity), from = Array<number>(m).fill(-1);
    let best = Infinity, bestAt = -1;
    for (let c = 0; c < m; c++) {
      if (c > 0 && dp[c - 1] < best) { best = dp[c - 1]; bestAt = c - 1; }
      if (bestAt >= 0) { next[c] = best + cost(c, j); from[c] = bestAt; }
    }
    back.push(from); dp = next;
  }
  let c = dp.reduce((bi, v, i) => (v < dp[bi] ? i : bi), 0);
  const chosen = [c];
  for (let j = back.length - 1; j >= 0; j--) { c = back[j][c]; chosen.unshift(c); }
  const positions = [0, ...chosen.map((i) => cuts[i].at), len];
  const parts: string[] = [];
  for (let p = 0; p + 1 < positions.length; p++) parts.push(tidyPart(chars.slice(positions[p], positions[p + 1]).join('')));
  while (parts.length < n) parts.push('');
  return parts;
}

/** Word boundaries of Chinese text (code-point offsets), or undefined where `Intl.Segmenter` is missing. */
function wordBoundaries(text: string): Set<number> | undefined {
  if (typeof Intl === 'undefined' || !('Segmenter' in Intl)) return undefined;
  const set = new Set<number>();
  let at = 0;
  for (const { segment } of new Intl.Segmenter('zh', { granularity: 'word' }).segment(text)) { at += Array.from(segment).length; set.add(at); }
  return set;
}

/** Trims a part and drops a trailing comma (subtitles do not end with one). */
const tidyPart = (part: string) => part.trim().replace(/[,，、;；]+$/u, '').trim();

/** Maps one translation per group back to one translation per cue (cue ids from `cues`, in group order). */
export function distributeTranslations(groups: TranslationGroup[], translated: string[], cues: Pick<Cue, 'id' | 'text'>[], target: Language): Translation[] {
  return groups.flatMap((g, gi) => {
    const parts = splitTranslation(translated[gi] ?? '', g.indices.map((i) => Array.from(cues[i].text.trim()).length), target);
    return g.indices.map((i, k) => ({ id: cues[i].id, text: parts[k] ?? '' }));
  });
}

// ---------------- Whisper post-processing (from transcribe_srt.py) ----------------

const HALLUCINATION_PATTERNS = [
  /sous[- ]?titrage (de la )?soci[eé]t[eé] radio[- ]?canada/g,
  /sous[- ]?titrage st ?'? ?501/g,
  /sous[- ]?titr(es|age) (r[eé]alis[eé]s? )?par (la communaut[eé] d'?)?amara\.org/g,
  /sous[- ]?titr(es|age) (fait|r[eé]alis[eé])s? par la communaut[eé] d'?amara\.org/g,
  /subtitles? by the amara\.org community/g,
  /字幕由\s*amara\.org\s*社区提供/g,
  /加拿大广播公司字幕/g,
];

/** True when the whole text consists only of known hallucinated credit lines (and punctuation). */
export function isHallucination(text: string): boolean {
  let rest = text.trim().toLowerCase().replaceAll('\u2019', "'");
  if (!rest) return false;
  for (const pattern of HALLUCINATION_PATTERNS) rest = rest.replace(pattern, ' ');
  return rest.replace(/[^\p{L}\p{N}]+/gu, '') === '';
}

/**
 * Removes the degenerate output small translation models produce on short or fragmentary input:
 * runs of dots, repeated punctuation, and a word or phrase repeated in a loop ("病毒 病毒 病毒").
 * Ordinary text is returned unchanged apart from trimming.
 */
export function cleanTranslation(text: string): string {
  let s = text
    .replace(/(?:[.。…・·]\s*){4,}/g, '…') // "我........" → "我…"
    .replace(/([?？!！])(?:\s*[?？!！])+/g, '$1') // "吗???????" → "吗?"
    .replace(/([。，、,])(?:\s*[。，、,])+/g, '$1'); // "是的。 。 。" → "是的。"
  // A separate word said 3+ times in a row ("病毒 病毒 病毒", "you, you, you") is kept once.
  s = s.replace(/(^|[\s,，、])([^\s,，、]+)(?:[\s,，、]+\2){2,}(?=$|[\s,，、])/gu, '$1$2');
  // A Chinese phrase of 3+ characters repeated back to back ("你需要戴面具,你需要戴面具") is kept once.
  // Latin text and numbers are left alone ("Mississippi", "1000000").
  s = s.replace(/((?=\p{P}*\p{Script=Han})[\p{Script=Han}\p{P}]{3,30}?)(?:\s*\1)+/gu, '$1');
  return s.replace(/\s{2,}/g, ' ').replace(/^[\s,，、。]+|[\s,，、]+$/g, '');
}

export interface TimedText { start: number; end: number; text: string } // seconds

const SENTENCE_END = '.?!。？！…';
const SOFT_BREAK = ',;:，；：、';

function flushWords(words: TimedText[]): TimedText | undefined {
  const text = words.map((w) => w.text).join('').trim();
  if (!text) return undefined;
  return { start: words[0].start, end: words[words.length - 1].end, text };
}

function findSoftCut(words: TimedText[]): number | undefined {
  for (let j = words.length - 1; j >= 0; j--) {
    const t = words[j].text.trim();
    if (t && SOFT_BREAK.includes(t[t.length - 1])) return j;
  }
  return undefined;
}

function findPauseCut(words: TimedText[], minGap = 0.2): number | undefined {
  let bestGap = minGap, best: number | undefined;
  for (let j = Math.max(1, Math.trunc(words.length / 3)); j < words.length - 1; j++) {
    const gap = words[j + 1].start - words[j].end;
    if (gap > bestGap) { bestGap = gap; best = j; }
  }
  return best;
}

function postprocess(result: TimedText[]): TimedText[] {
  const cleaned: TimedText[] = [];
  for (const item of result) {
    if (item.end <= item.start) continue;
    const last = cleaned[cleaned.length - 1];
    if (last && item.text === last.text) { last.end = Math.max(last.end, item.end); continue; }
    cleaned.push({ ...item });
  }
  const merged: TimedText[] = [];
  for (const item of cleaned) {
    const duration = item.end - item.start;
    const words = item.text.split(/\s+/).filter(Boolean).length;
    const last = merged[merged.length - 1];
    if (last && duration < 0.4 && words < 3) { last.end = item.end; last.text += ' ' + item.text; } else merged.push(item);
  }
  for (let k = 1; k < merged.length; k++) {
    if (merged[k].start < merged[k - 1].end) merged[k].start = merged[k - 1].end;
    if (merged[k].end <= merged[k].start) merged[k].end = merged[k].start + 0.3;
  }
  return merged;
}

/** Sentence + pause segmentation of Whisper words/segments (merge_words_to_segments). Times in seconds. */
export function mergeWordsToSegments(words: TimedText[], maxLineMs = 6000, pauseMs = 500, maxChars = 80): TimedText[] {
  const flat = words.filter((w) => Number.isFinite(w.start) && Number.isFinite(w.end));
  if (flat.length === 0) return [];
  const result: TimedText[] = [];
  let cur: TimedText[] = [];
  flat.forEach((w, i) => {
    cur.push(w);
    const wtext = w.text.trim();
    const curText = cur.map((x) => x.text).join('').trim();
    const curDurMs = (w.end - cur[0].start) * 1000;
    const gapMs = i + 1 < flat.length ? (flat[i + 1].start - w.end) * 1000 : 0;
    const endSentence = wtext !== '' && SENTENCE_END.includes(wtext[wtext.length - 1]);
    const bigPause = gapMs >= pauseMs;
    const tooLong = curDurMs >= maxLineMs || curText.length >= maxChars;
    if (endSentence || bigPause) {
      const seg = flushWords(cur); if (seg) result.push(seg); cur = [];
    } else if (tooLong) {
      let cut = findSoftCut(cur);
      if (cut === undefined || cut >= cur.length - 1) cut = findPauseCut(cur);
      if (cut !== undefined && cut < cur.length - 1) {
        const head = cur.slice(0, cut + 1); cur = cur.slice(cut + 1);
        const seg = flushWords(head); if (seg) result.push(seg);
      } else {
        const seg = flushWords(cur); if (seg) result.push(seg); cur = [];
      }
    }
  });
  if (cur.length) { const seg = flushWords(cur); if (seg) result.push(seg); }
  return postprocess(result);
}

/**
 * Reconciles transcription chunks that overlap in time (bounded-chunk inference): segments whose start falls
 * inside the already-accepted range are dropped when they repeat text, otherwise trimmed to start after it.
 */
export function reconcileChunks(chunks: TimedText[][]): TimedText[] {
  const out: TimedText[] = [];
  const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  for (const chunk of chunks) {
    for (const seg of chunk) {
      const last = out[out.length - 1];
      if (last && seg.start < last.end - 0.05) {
        const a = norm(seg.text), b = norm(last.text);
        if (a === '' || b.includes(a) || a.includes(b) || seg.end <= last.end) continue;
        out.push({ ...seg, start: last.end });
        continue;
      }
      out.push({ ...seg });
    }
  }
  return out.filter((s) => s.end > s.start && s.text.trim() !== '');
}

export function timedTextToCues(segments: TimedText[], language: Language, limit: number): Cue[] {
  const cues: Cue[] = [];
  for (const s of segments) {
    if (isHallucination(s.text)) continue;
    let start = Math.max(0, Math.round(s.start * 1000));
    const end = Math.min(limit, Math.round(s.end * 1000));
    const prev = cues[cues.length - 1];
    if (prev && start < prev.end) start = prev.end;
    if (!(end > start)) continue;
    const text = language === 'zh' ? s.text.trim().replace(/\s*\n\s*/g, '，') : s.text.trim();
    if (!text) continue;
    cues.push({ id: newId(), language, start, end, text });
  }
  return cues;
}


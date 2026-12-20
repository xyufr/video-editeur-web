// Subtitle text handling around SMaLL-100. The model gets only the subtitle text itself (no prompt or
// instruction). Pure functions, unit-tested in tests/unit/small100.test.ts.
//
// - Long texts are split at natural boundaries so each piece stays well inside the supplied limits
//   (256 characters, 256 input tokens, 48 generated tokens).
// - Dialogue lines ("- Oui.\n- Non.") and speaker labels ("MARIE : …", "[Narrateur] …") are kept as they are
//   and only the spoken text is translated.
// - Review flags record what a person should check: unknown tokens, truncated output, empty output, a loop of
//   repeated words, numbers that did not survive.
import { SMALL100_LIMITS } from './meta';

/** Characters per piece sent to the model: below the 256-character limit, and short enough that the
 *  48-token output limit is rarely reached (subtitle sentences are short). */
export const SAFE_CHARS = 160;

export type ReviewCode = 'unknown' | 'truncated' | 'empty' | 'repeated' | 'numbers';

export interface Unit {
  /** Kept as is before the translated text (dialogue dash, speaker label). */
  prefix: string;
  /** Text to translate (may be empty when the line is only a label). */
  text: string;
}

const DIALOGUE = /^\s*([-–—‐]\s*)/u;
const SPEAKER = /^\s*((?:[A-ZÀ-ÖØ-Þ][A-ZÀ-ÖØ-Þ0-9'’ .-]{0,23}|\[[^\]\n]{1,30}\]|\([^)\n]{1,30}\)|[\u3400-\u9fff]{1,6})\s*[:：]\s*|\[[^\]\n]{1,30}\]\s*|\([^)\n]{1,30}\)\s*)/u;
const CJK = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/u;

/**
 * Splits a cue's text into units translated separately and joined back with `joiner`.
 * Lines are joined into one sentence (Whisper and SRT wrap lines for display), except dialogue lines, which
 * stay one per speaker.
 */
export function unitsFor(text: string): { units: Unit[]; joiner: string } {
  const lines = text.replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length > 1) {
    const units = lines.map(splitPrefix);
    if (DIALOGUE.test(lines[0]) || units.every((u) => u.prefix)) return { units, joiner: '\n' };
  }
  const joined = lines.reduce((acc, l) => (!acc ? l : CJK.test(acc.slice(-1)) && CJK.test(l[0]) ? acc + l : `${acc} ${l}`), '');
  return { units: [splitPrefix(joined)], joiner: '\n' };
}

function splitPrefix(line: string): Unit {
  let prefix = '';
  let rest = line;
  const d = DIALOGUE.exec(rest);
  if (d) { prefix += d[1]; rest = rest.slice(d[0].length); }
  const s = SPEAKER.exec(rest);
  // A capitalized first word followed by a colon is a label only if the label is upper case or bracketed
  // ("MARIE :" yes, "Attention : …" no).
  if (s && rest.slice(s[0].length).trim()) {
    const label = s[1].trim();
    const isLabel = /^[[(]/.test(label) || /^[\u3400-\u9fff]/u.test(label) || label.replace(/[:：\s]/g, '') === label.replace(/[:：\s]/g, '').toUpperCase() && /[A-ZÀ-Þ]{2}/u.test(label);
    if (isLabel) { prefix += s[0]; rest = rest.slice(s[0].length); }
  }
  return { prefix, text: rest.trim() };
}

const SENTENCE_END = /[.?!…。？！]+["'»”’)\]）」』]*\s*/gu;
const CLAUSE_END = /[,;:，；：、]\s*|\s[-–—]\s/gu;

/** Splits text into pieces of at most `max` characters at sentence, then clause, then word boundaries. */
export function splitForModel(text: string, max = SAFE_CHARS): string[] {
  const t = text.trim();
  if (!t) return [];
  if ([...t].length <= max) return [t];
  for (const re of [SENTENCE_END, CLAUSE_END]) {
    const pieces = cutAfter(t, re);
    if (pieces.length > 1) return pack(pieces, max).flatMap((p) => ([...p].length > max ? splitForModel(p, max) : [p]));
  }
  // Words (Latin) or characters (CJK), as a last resort.
  const words = CJK.test(t) && !/\s/.test(t) ? [...t] : t.split(/(?<=\s)/u);
  return pack(words, max).flatMap((p) => ([...p].length > max ? chunkChars(p, max) : [p]));
}

function cutAfter(text: string, re: RegExp): string[] {
  const out: string[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    const end = (m.index ?? 0) + m[0].length;
    if (end < text.length) { out.push(text.slice(last, end)); last = end; }
  }
  out.push(text.slice(last));
  return out.filter((p) => p.trim());
}

function pack(pieces: string[], max: number): string[] {
  const out: string[] = [];
  let cur = '';
  for (const p of pieces) {
    if (cur && [...cur].length + [...p].length > max) { out.push(cur.trim()); cur = ''; }
    cur += p;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function chunkChars(text: string, max: number): string[] {
  const chars = [...text];
  const out: string[] = [];
  for (let i = 0; i < chars.length; i += max) out.push(chars.slice(i, i + max).join('').trim());
  return out.filter(Boolean);
}

/** Splits a piece in two at the best boundary near the middle (used when the output was truncated). */
export function halve(text: string): [string, string] | null {
  const chars = [...text.trim()];
  if (chars.length < 8) return null;
  const mid = chars.length / 2;
  let best = -1, bestScore = Infinity;
  for (let i = 2; i < chars.length - 2; i++) {
    const c = chars[i - 1];
    const score = /[.?!…。？！]/u.test(c) ? 0 : /[,;:，；：、]/u.test(c) ? 1 : /\s/.test(chars[i]) ? 2 : CJK.test(c) ? 3 : 9;
    const weighted = score * chars.length + Math.abs(i - mid);
    if (score < 9 && weighted < bestScore) { bestScore = weighted; best = i; }
  }
  if (best < 0) return null;
  return [chars.slice(0, best).join('').trim(), chars.slice(best).join('').trim()];
}

/** Joins translated pieces: Chinese without spaces, other languages with one space. */
export function joinPieces(pieces: string[], target: string): string {
  return pieces.filter((p) => p.trim()).reduce((acc, p) => {
    if (!acc) return p.trim();
    return target === 'zh' || (CJK.test(acc.slice(-1)) && CJK.test(p.trim()[0])) ? acc + p.trim() : `${acc} ${p.trim()}`;
  }, '');
}

/**
 * Optional, conservative formatting for Chinese subtitles: ASCII , ! ? ; : directly after a CJK character
 * become full-width. Nothing else is changed (raw model output stays available for checks).
 */
export function normalizeChinesePunctuation(text: string): string {
  const map: Record<string, string> = { ',': '，', '!': '！', '?': '？', ';': '；', ':': '：' };
  return text.replace(/([\u3400-\u9fff])\s*([,!?;:])(?=\s|$|[\u3400-\u9fff"“”'])/gu, (_, c: string, p: string) => c + map[p]).replace(/([，！？；：])\s+(?=[\u3400-\u9fff])/gu, '$1');
}

/** Review flags for one translation (empty array = nothing to check). */
export function reviewFlags(source: string, output: string, info: { unknown: number; truncated: boolean }): ReviewCode[] {
  const flags: ReviewCode[] = [];
  if (info.unknown > 0) flags.push('unknown');
  if (info.truncated) flags.push('truncated');
  if (!output.trim()) flags.push('empty');
  else if (hasRepetition(output) && !hasRepetition(source)) flags.push('repeated');
  const digits = (s: string) => (s.match(/\d+(?:[.,]\d+)?/g) ?? []).map((d) => d.replace(/[.,]/g, ''));
  const out = new Set(digits(output));
  if (digits(source).some((d) => !out.has(d))) flags.push('numbers');
  return flags;
}

/** A word or short phrase repeated three or more times in a row ("病毒病毒病毒", "le le le"). */
export function hasRepetition(text: string): boolean {
  return /(\p{L}{1,12}?)(?:[\s,，、]?\1){2,}/u.test(text);
}

export const MODEL_CHAR_LIMIT = SMALL100_LIMITS.chars;

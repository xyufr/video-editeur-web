// Subtitle translation with SMaLL-100: direct source → target (never through English), one short text per
// request, on the single shared worker. Long texts are split at natural boundaries; a truncated piece is split
// once more and retried (bounded depth, so no retry loop); problems are reported as review flags and the text
// is kept, never silently dropped.
import type { Cue, Language } from '../../core/types';
import { distributeTranslations, groupCuesForTranslation, type Translation } from '../../core/subtitles';
import { newId } from '../../core/util';
import { taskScheduler } from '../../engine/scheduler';
import type { TranslationProvider } from './provider';
import { halve, joinPieces, normalizeChinesePunctuation, reviewFlags, splitForModel, unitsFor, type ReviewCode } from './segment';

export interface TextTranslation {
  text: string;
  flags: ReviewCode[];
  /** Raw model outputs, in order (for diagnostics and tests). */
  raw: string[];
}

export interface TranslateOptions {
  /** Full-width punctuation after Chinese characters (formatting only; default true). */
  chinesePunctuation?: boolean;
  signal?: AbortSignal;
}

const MAX_SPLIT_DEPTH = 2;

/** Translates one subtitle text (possibly several lines) directly into `target`. */
export async function translateText(provider: TranslationProvider, text: string, source: Language, target: Language, options: TranslateOptions = {}): Promise<TextTranslation> {
  const { units, joiner } = unitsFor(text);
  const flags = new Set<ReviewCode>();
  const raw: string[] = [];
  const lines: string[] = [];
  for (const unit of units) {
    if (!unit.text) { lines.push(unit.prefix.trim()); continue; }
    const pieces: string[] = [];
    for (const piece of splitForModel(unit.text)) pieces.push(await translatePiece(provider, piece, source, target, 0, flags, raw, options.signal));
    let out = joinPieces(pieces, target);
    if (target === 'zh' && options.chinesePunctuation !== false) out = normalizeChinesePunctuation(out);
    for (const f of reviewFlags(unit.text, out, { unknown: 0, truncated: false })) flags.add(f);
    lines.push(out ? unit.prefix + out : '');
  }
  const result = lines.filter((l) => l !== '').join(joiner);
  if (!result.trim()) flags.add('empty');
  return { text: result, flags: [...flags], raw };
}

async function translatePiece(provider: TranslationProvider, piece: string, source: Language, target: Language, depth: number, flags: Set<ReviewCode>, raw: string[], signal?: AbortSignal): Promise<string> {
  const r = await provider.translate(piece, source, target, signal);
  if (r.truncated && depth < MAX_SPLIT_DEPTH) {
    const halves = halve(piece);
    if (halves) {
      const parts: string[] = [];
      for (const h of halves) parts.push(await translatePiece(provider, h, source, target, depth + 1, flags, raw, signal));
      return joinPieces(parts, target);
    }
  }
  raw.push(r.text);
  if (r.truncated) flags.add('truncated');
  if (r.unknown > 0) flags.add('unknown');
  if (r.repeated) flags.add('repeated');
  return r.text;
}

export interface CueTranslationProgress { done: number; total: number }

export interface CueTranslationResult {
  cues: Cue[];
  /** Source cues whose translation came back empty (left untranslated, never invented). */
  skipped: number;
  /** Source cue ids translated (also when cancelled part-way). */
  translated: Set<string>;
  flagged: number;
  cancelled: boolean;
}

/**
 * Translates source cues: consecutive fragments of one sentence are translated together and split back over
 * their cues (as for OPUS-MT). Each new cue keeps its source's timing, links to it (sourceID), stores the
 * machine output (mt) to detect later manual edits, and carries review flags. On cancel, the cues finished
 * so far are returned.
 */
export async function translateCuesSmall100(provider: TranslationProvider, source: Cue[], from: Language, to: Language, onProgress: (p: CueTranslationProgress) => void, options: TranslateOptions = {}): Promise<CueTranslationResult> {
  // Dialogue and speaker-labelled cues are translated on their own, from their original lines (grouping
  // joins lines into one sentence, which would lose who says what).
  const own = (c: Cue) => unitsFor(c.text).units.length > 1 || unitsFor(c.text).units.some((u) => u.prefix);
  const groups = groupCuesForTranslation(source, { maxChars: 200 }).flatMap((g) => (g.indices.length > 1 && g.indices.some((i) => own(source[i])) ? g.indices.map((i) => ({ indices: [i], text: source[i].text })) : [g]));
  const cues: Cue[] = [];
  const translated = new Set<string>();
  let skipped = 0, flagged = 0, done = 0, cancelled = false;
  onProgress({ done: 0, total: source.length });
  for (const g of groups) {
    if (options.signal?.aborted) { cancelled = true; break; }
    await taskScheduler.yieldIfBusy(3, options.signal);
    if (options.signal?.aborted) { cancelled = true; break; }
    let r: TextTranslation;
    try {
      r = await translateText(provider, g.indices.length === 1 ? source[g.indices[0]].text : g.text, from, to, options);
    } catch (e) {
      if (options.signal?.aborted || (e as { code?: string }).code === 'cancelled') { cancelled = true; break; }
      throw e;
    }
    const members = g.indices.map((i) => source[i]);
    const parts: Translation[] = members.length === 1 ? [{ id: members[0].id, text: r.text }] : distributeTranslations([{ indices: members.map((_, k) => k), text: g.text }], [r.text], members, to);
    for (const [k, cue] of members.entries()) {
      translated.add(cue.id);
      const text = (parts[k]?.text ?? '').trim();
      if (!text) { skipped++; continue; }
      const review = r.flags.filter((f) => f !== 'empty');
      if (review.length) flagged++;
      cues.push({ id: newId(), language: to, start: cue.start, end: cue.end, text, sourceID: cue.id, mt: text, ...(review.length ? { review } : {}) } as Cue);
    }
    done += members.length;
    onProgress({ done, total: source.length });
  }
  return { cues, skipped, translated, flagged, cancelled };
}

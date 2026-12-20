// Cue helpers ported from Project.swift.
import type { Cue } from './types';

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
export function graphemes(text: string): string[] {
  return Array.from(segmenter.segment(text), (s) => s.segment);
}
const isWhitespace = (g: string) => /^\s+$/u.test(g);

/**
 * Typewriter reveal: whole grapheme clusters; spaces and line breaks come with the next character; the last
 * fifth of the cue is reserved for reading the full text. Returns the visible prefix.
 */
export function typewriterPrefix(cue: Cue, ms: number): string {
  if (ms < cue.start) return '';
  const parts = graphemes(cue.text);
  const steps = parts.reduce((n, g) => n + (isWhitespace(g) ? 0 : 1), 0) - 1;
  const typingTime = Math.min((cue.end - cue.start) * 0.8, steps * 350);
  const elapsed = ms - cue.start;
  if (elapsed >= typingTime) return cue.text;
  let remaining = 1 + Math.trunc((elapsed * steps) / typingTime);
  let out = '';
  for (const g of parts) {
    out += g;
    if (isWhitespace(g)) continue;
    remaining -= 1;
    if (remaining === 0) return out;
  }
  return cue.text;
}

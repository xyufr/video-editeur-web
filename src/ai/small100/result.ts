// Maps the supplied translator's answer (release 2 format) onto what the app stores.
/** Release 2 adds a repetition guard: on a loop, truncation or empty output it retries once, and if that fails
 * too it answers with the *source* text ("fallback: source") plus an optional suggestion. */
export interface TranslatorResult { text: string; unknown: number; truncated: boolean; needsReview?: boolean; fallback?: 'source' | 'retry'; suggestedText?: string; reason?: 'repetition' | 'length' | 'empty' }

/** The source text is never passed off as a translation: a fallback becomes the suggestion (if any) or nothing,
 * flagged for review; a length fallback is reported as truncated so the caller splits the text and retries. */
export function adaptResult(out: TranslatorResult): { text: string; unknown: number; truncated: boolean; repeated: boolean } {
  if (out.fallback === 'source') return { text: out.suggestedText ?? '', unknown: out.unknown, truncated: out.truncated || out.reason === 'length', repeated: out.reason === 'repetition' };
  return { text: out.text, unknown: out.unknown, truncated: out.truncated, repeated: out.needsReview === true && out.reason === 'repetition' };
}

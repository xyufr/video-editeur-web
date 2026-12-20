// How machine translations enter the project. Shared by the Translate panel, the bilingual workflow and the
// per-subtitle Retranslate action. Pure functions on Project values (one undo step per apply).
import type { Cue, Language, Project } from '../core/types';

export type EngineChoice = 'auto' | 'small100' | 'opus';
export type Engine = 'small100' | 'opus';

/** A target cue the user changed after it was machine translated (never overwritten without consent). */
export function isEditedTranslation(c: Cue): boolean {
  return c.mt !== undefined && c.text !== c.mt;
}

export interface TranslationPlan {
  /** Source cues to translate. */
  source: Cue[];
  /** Edited translations kept as they are. */
  protectedCount: number;
}

/**
 * Chooses the source cues to translate.
 * - `onlyUntranslated`: source cues without any linked translation in `to`.
 * - otherwise every source cue, except those whose translation was edited by hand (unless `overwriteEdited`).
 */
export function planTranslation(p: Project, from: Language, to: Language, options: { onlyUntranslated: boolean; overwriteEdited: boolean }): TranslationPlan {
  const targets = p.cues.filter((c) => !c.trackID && c.language === to);
  const linked = new Map<string, Cue[]>();
  for (const c of targets) if (c.sourceID) linked.set(c.sourceID, [...(linked.get(c.sourceID) ?? []), c]);
  const source = p.cues.filter((c) => !c.trackID && c.language === from).sort((a, b) => a.start - b.start);
  const edited = (id: string) => (linked.get(id) ?? []).some(isEditedTranslation);
  const protectedCount = options.overwriteEdited ? 0 : targets.filter(isEditedTranslation).length;
  return {
    source: source.filter((c) => (options.onlyUntranslated ? !linked.has(c.id) : options.overwriteEdited || !edited(c.id))),
    protectedCount,
  };
}

/**
 * Adds new translations to the project.
 * - Translations previously linked to a translated source cue are replaced.
 * - With `replaceAll` (a complete run in Replace mode), the other target cues are removed too, except edited
 *   translations when `keepEdited`. A cancelled run never removes cues it did not replace.
 */
export function mergeTranslations(p: Project, to: Language, cues: Cue[], translated: Set<string>, options: { replaceAll: boolean; keepEdited: boolean }): Project {
  const kept = p.cues.filter((c) => {
    if (c.trackID || c.language !== to) return true;
    if (options.keepEdited && isEditedTranslation(c)) return true;
    if (c.sourceID && translated.has(c.sourceID)) return false;
    return !options.replaceAll;
  });
  const show = to === 'fr' ? { showFrench: true } : to === 'zh' ? { showChinese: true } : { showEnglish: true };
  return { ...p, cues: [...kept, ...cues].sort((a, b) => a.start - b.start), ...show };
}

/** Which engine runs for a choice (`null`: nothing usable is installed; the UI shows what to download). */
export function resolveEngine(choice: EngineChoice, small100Installed: boolean, opusReady: boolean): Engine | null {
  if (choice === 'small100') return 'small100'; // explicit choice: never silently switched
  if (choice === 'opus') return 'opus';
  if (small100Installed) return 'small100';
  if (opusReady) return 'opus';
  return null;
}

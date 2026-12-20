// Pieces shared by the Translate and Bilingual panels and the per-subtitle Retranslate action.
import { MODELS, translationRoute, type LangCode, type Variant } from '../../ai/catalog';
import { WHISPER_SMALL } from '../../ai/models/registry';
import { translateTexts, type AiProgress } from '../../ai/client';
import { small100Manager } from '../../ai/small100/download';
import { small100Provider } from '../../ai/small100/provider';
import { translateCuesSmall100 } from '../../ai/small100/translate';
import { distributeTranslations, groupCuesForTranslation, mergeTranslationsSkippingEmpty, type Translation } from '../../core/subtitles';
import type { Cue, Language } from '../../core/types';
import { t } from '../../i18n';
import { useEditor } from '../../state/store';
import { resolveEngine, type Engine, type EngineChoice } from '../../state/translation';
import { Row, Select } from '../primitives';
import { exactSize, useModel } from './ModelCard';
import { useCapabilities } from './ModelHub';
import { useSmall100 } from './Small100Card';

export interface AsrChoice { key: string; id: string; variant: Variant; label: string; rank: number }

/**
 * Speech-recognition models that can run now: the self-hosted Whisper small (WebGPU FP16) first, then models
 * installed by earlier versions (imported or already stored), WebGPU before WASM and larger before smaller.
 */
export function useAsrChoices(ready: (id: string, v: Variant) => boolean, webgpu: boolean): AsrChoice[] {
  const whisper = useModel(WHISPER_SMALL);
  const caps = useCapabilities();
  const out: AsrChoice[] = [];
  if (whisper.status === 'installed') {
    if (caps?.whisperGpu) out.push({ key: `${WHISPER_SMALL.id}|webgpu`, id: WHISPER_SMALL.id, variant: 'webgpu', label: t('Whisper small · GPU (recommended)'), rank: 100 });
    out.push({ key: `${WHISPER_SMALL.id}|wasm`, id: WHISPER_SMALL.id, variant: 'wasm', label: t('Whisper small · CPU only (slower)'), rank: 50 });
  }
  for (const m of MODELS.filter((x) => x.kind === 'asr')) {
    for (const v of Object.keys(m.variants) as Variant[]) {
      if (!ready(m.id, v) || (v === 'webgpu' && !webgpu)) continue;
      out.push({ key: `${m.id}|${v}`, id: m.id, variant: v, label: `${m.title} · ${v === 'webgpu' ? 'WebGPU' : 'WASM'} · ${t('imported')}`, rank: (m.id === 'whisper-small' ? 30 : m.id === 'whisper-base' ? 20 : 10) + (v === 'webgpu' ? 5 : 0) });
    }
  }
  return out.sort((a, b) => b.rank - a.rank);
}

export const LANG_LABEL = () => ({ fr: t('French'), en: t('English'), zh: t('Chinese') }) as Record<LangCode, string>;

export const ENGINE_OPTIONS = () => [
  { value: 'auto' as EngineChoice, label: t('Automatic') },
  { value: 'small100' as EngineChoice, label: t('SMaLL-100 (Direct, recommended)') },
  { value: 'opus' as EngineChoice, label: t('OPUS-MT (Lightweight)') },
];

/** Engine selection shared by the Translate and Bilingual panels: the choice is remembered locally. */
export function useEngine(from: LangCode, to: LangCode, ready: (id: string, v: Variant) => boolean) {
  const choice = useEditor((s) => s.prefs.translationEngine ?? 'auto');
  const setChoice = (v: EngineChoice) => useEditor.getState().setPrefs({ translationEngine: v });
  const sm = useSmall100();
  const route = translationRoute(from, to);
  const opusMissing = route.filter((m) => !ready(m.id, 'wasm'));
  const small100Installed = sm.status === 'installed';
  const engine = from === to ? null : resolveEngine(choice, small100Installed, opusMissing.length === 0);
  const blocker = engine === 'small100' && !small100Installed ? t('SMaLL-100 is not installed ({0}).', exactSize(sm.total))
    : engine === 'opus' && opusMissing.length ? t('Needed models: {0}', opusMissing.map((m) => m.title).join(', '))
      : engine === null && from !== to ? t('No translation model is installed. Download SMaLL-100 ({0}, direct FR/ZH/EN) or the OPUS-MT models for this pair ({1}).', exactSize(sm.total), route.map((m) => m.title).join(' + ')) : null;
  return { choice, setChoice, engine, route, blocker, small100: sm };
}

export function EngineRow({ e }: { e: ReturnType<typeof useEngine> }) {
  return (
    <>
      <Row label={t('Translation engine')}><Select value={e.choice} testId="ai-engine" onChange={(v) => e.setChoice(v)} options={ENGINE_OPTIONS()} /></Row>
      {e.choice === 'auto' && e.engine && <p className="text-[11px] text-muted" data-testid="ai-engine-auto">{e.engine === 'small100' ? t('Automatic: SMaLL-100, direct translation') : t('Automatic: OPUS-MT (SMaLL-100 is not installed)')}</p>}
      {e.engine === 'small100' && <p className="text-[11px] text-muted">{t('Direct translation without an intermediate language. Runs on this device (WebAssembly, INT8).')}</p>}
      {e.engine === 'opus' && e.route.length > 1 && <p className="text-[12px] text-warn">{t('No direct {0}→{1} model is available: the text is translated through English ({2}). Quality is lower than a direct model.', e.route[0].languages[0].toUpperCase(), e.route[e.route.length - 1].languages[1].toUpperCase(), e.route.map((m) => m.title).join(' + '))}</p>}
    </>
  );
}

export interface TranslationRun { cues: Cue[]; translated: Set<string>; skipped: number; flagged: number; cancelled: boolean; engine: Engine }

/** Runs one batch with the chosen engine. SMaLL-100 returns partial results when cancelled. */
export async function runTranslation(engine: Engine, source: Cue[], from: LangCode, to: LangCode, onProgress: (p: AiProgress) => void, signal: AbortSignal): Promise<TranslationRun | null> {
  if (!source.length) return { cues: [], translated: new Set(), skipped: 0, flagged: 0, cancelled: false, engine };
  if (engine === 'small100') {
    const provider = small100Provider();
    onProgress({ stage: 'loading', done: 0, total: source.length });
    try {
      await provider.initialize((l, total) => onProgress({ stage: 'loading', done: Math.round((l / total) * 100), total: 100 }), signal);
    } catch (err) {
      if ((err as { code?: string }).code === 'cancelled') return null;
      throw err;
    }
    const r = await translateCuesSmall100(provider, source, from as Language, to as Language, (p) => onProgress({ stage: 'translating', done: p.done, total: p.total }), { signal });
    return { ...r, engine };
  }
  // OPUS-MT (unchanged behaviour): whole sentences, split back over their cues. Cancel stops the worker.
  const groups = groupCuesForTranslation(source);
  const r = await translateTexts(groups.map((g) => g.text), from, to, onProgress);
  const translations: Translation[] = distributeTranslations(groups, r.texts, source, to);
  const merged = mergeTranslationsSkippingEmpty(translations, source, to);
  return { cues: merged.cues.map((c) => ({ ...c, mt: c.text })), translated: new Set(source.map((c) => c.id)), skipped: merged.skipped, flagged: 0, cancelled: false, engine };
}

/**
 * Retranslates one translated subtitle from its linked source cue with the preferred engine (SMaLL-100 when
 * installed under Automatic). Replaces only that cue's text (one undo step); a hand-edited translation is
 * replaced only after the user confirms.
 */
export async function retranslateCue(cueId: string): Promise<void> {
  const s = useEditor.getState();
  const cue = s.project.cues.find((c) => c.id === cueId);
  const src = cue?.sourceID ? s.project.cues.find((c) => c.id === cue.sourceID) : undefined;
  if (!cue || !src) throw new Error(t('The source subtitle of this translation no longer exists'));
  if (cue.mt !== undefined && cue.text !== cue.mt && !window.confirm(t('This translation was edited by hand. Replace your edit with a new machine translation?'))) return;
  const installed = (await small100Manager().refresh()).status === 'installed';
  const choice = s.prefs.translationEngine ?? 'auto';
  const engine = resolveEngine(choice, installed, false) ?? 'opus';
  if (engine === 'small100' && !installed) throw new Error(t('SMaLL-100 is not installed ({0}).', exactSize(small100Manager().state.total)));
  const out = await runTranslation(engine, [src], src.language as LangCode, cue.language as LangCode, () => {}, new AbortController().signal);
  const next = out?.cues[0];
  if (!next) { s.toast(t('The model returned no translation; the subtitle is unchanged'), 'info'); return; }
  s.apply((p) => ({ ...p, cues: p.cues.map((c) => (c.id === cueId ? { ...c, text: next.text, mt: next.text, review: (next as Cue).review } : c)) }));
}

export const REVIEW_LABEL = (code: string) => ({
  unknown: t('unknown words (check names and rare terms)'), truncated: t('output reached the length limit'), empty: t('empty translation'),
  repeated: t('repeated words'), numbers: t('a number from the source is missing'),
} as Record<string, string>)[code] ?? code;

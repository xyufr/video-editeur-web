// One-click bilingual subtitles: local audio → Whisper transcription (editable source cues) → Whisper is
// released → direct translation (SMaLL-100 by default) into a separate, editable target track linked to the
// source cues. Every stage shows real progress and can be cancelled. Source cues are kept when translation is
// cancelled, and a later run can translate only what is missing without transcribing again.
import { Check, Circle, Loader2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { MODELS, type LangCode, type Variant } from '../../ai/catalog';
import { cancelAi, transcribeProject, type AiProgress } from '../../ai/client';
import type { Language } from '../../core/types';
import { t } from '../../i18n';
import { resolverFor, useEditor } from '../../state/store';
import { isEditedTranslation, mergeTranslations, planTranslation } from '../../state/translation';
import { Row, Select, Toggle } from '../primitives';
import { EngineRow, LANG_LABEL, runTranslation, useEngine } from './aiShared';

type Stage = 'audio' | 'whisper' | 'transcribing' | 'mt' | 'translating' | 'tracks' | 'done';
const STAGES: Stage[] = ['audio', 'whisper', 'transcribing', 'mt', 'translating', 'tracks', 'done'];
const stageLabel = (s: Stage) => ({
  audio: t('Preparing audio'), whisper: t('Loading Whisper'), transcribing: t('Transcribing audio'), mt: t('Loading translation model'),
  translating: t('Translating subtitles'), tracks: t('Creating subtitle tracks'), done: t('Completed'),
})[s];

const SHOW: Record<LangCode, 'showFrench' | 'showChinese' | 'showEnglish'> = { fr: 'showFrench', zh: 'showChinese', en: 'showEnglish' };

export function BilingualPanel({ ready, webgpu, goModels }: { ready: (id: string, v: Variant) => boolean; webgpu: boolean; goModels: () => void }) {
  const project = useEditor((s) => s.project);
  const [from, setFrom] = useState<LangCode>('fr');
  const [to, setTo] = useState<LangCode>('zh');
  const [showSource, setShowSource] = useState(true);
  const [showTarget, setShowTarget] = useState(true);
  const existing = project.cues.filter((c) => !c.trackID && c.language === from).length;
  const [reuse, setReuse] = useState(true);
  const asr = MODELS.filter((m) => m.kind === 'asr').flatMap((m) => (Object.keys(m.variants) as Variant[]).filter((v) => ready(m.id, v) && (v !== 'webgpu' || webgpu)).map((v) => ({ m, v })));
  // Recommended: Whisper small on WebGPU; otherwise the largest installed model, WebGPU first.
  const rank = (a: { m: { id: string }; v: Variant }) => (a.m.id === 'whisper-small' ? 30 : a.m.id === 'whisper-base' ? 20 : 10) + (a.v === 'webgpu' ? 5 : 0);
  const [asrChoice, setAsrChoice] = useState('');
  const asrSel = asr.find((a) => `${a.m.id}|${a.v}` === asrChoice) ?? [...asr].sort((a, b) => rank(b) - rank(a))[0];
  const e = useEngine(from, to, ready);
  const [stage, setStage] = useState<Stage | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const L = LANG_LABEL();
  const skipAsr = reuse && existing > 0;
  const busy = stage !== null && stage !== 'done';

  const run = async () => {
    const controller = new AbortController();
    abort.current = controller;
    setError(null); setProgress(null);
    const s = useEditor.getState();
    try {
      if (!skipAsr) {
        if (!asrSel) throw new Error(t('Download a Whisper model first (tiny is about 41 MB).'));
        setStage('audio');
        const r = await transcribeProject(s.project, resolverFor(s.media, s.luts), { model: asrSel.m.id, variant: asrSel.v, language: from }, (p: AiProgress) => {
          setStage(p.stage === 'audio' ? 'audio' : p.stage === 'loading' ? 'whisper' : 'transcribing');
          setProgress({ done: p.done, total: p.total });
        });
        if (controller.signal.aborted) return;
        // Whisper's memory is released before the translation model is loaded.
        cancelAi();
        if (!r.cues.length) { s.toast(t('No speech was recognized'), 'info'); setStage(null); return; }
        // Source subtitles are committed right away (their own undo step), so a cancelled translation keeps them.
        // Translations of the replaced source cues go too, except ones edited by hand.
        s.apply((p) => {
          const removed = new Set(p.cues.filter((c) => !c.trackID && c.language === r.language).map((c) => c.id));
          const keep = p.cues.filter((c) => c.trackID !== undefined || (c.language !== r.language && !(c.sourceID && removed.has(c.sourceID) && !isEditedTranslation(c))));
          return { ...p, cues: [...keep, ...r.cues].sort((a, b) => a.start - b.start), [SHOW[from]]: showSource };
        });
        if (r.audioErrors.length) s.toast(t('Some audio could not be decoded: {0}', r.audioErrors.join('; ')), 'error');
      }
      const plan = planTranslation(useEditor.getState().project, from as Language, to as Language, { onlyUntranslated: skipAsr, overwriteEdited: false });
      setStage('mt');
      const out = await runTranslation(e.engine!, plan.source, from, to, (p) => {
        setStage(p.stage === 'loading' ? 'mt' : 'translating');
        setProgress(p.stage === 'loading' ? null : { done: p.done, total: p.total });
      }, controller.signal);
      if (!out) { setStage(null); return; }
      setStage('tracks');
      useEditor.getState().apply((p) => ({
        ...mergeTranslations(p, to as Language, out.cues, out.translated, { replaceAll: false, keepEdited: true }),
        [SHOW[from]]: showSource, [SHOW[to]]: showTarget,
      }));
      setStage(out.cancelled ? null : 'done');
      const msg = out.cancelled ? t('Translation cancelled: {0} subtitles translated and kept', out.cues.length) : t('Bilingual subtitles created: {0} {1} and {2} {3}', useEditor.getState().project.cues.filter((c) => !c.trackID && c.language === from).length, L[from], out.cues.length, L[to]);
      useEditor.getState().toast(out.flagged ? `${msg} · ${t('{0} to review', out.flagged)}` : msg, out.cancelled || out.flagged ? 'info' : 'success');
      // Completed: close the dialog (the toast reports the result). Cancelled: stay open to resume.
      if (!out.cancelled) useEditor.getState().setDialog(null);
    } catch (err) {
      const msg = (err as Error).message;
      setStage(null);
      if (msg !== 'cancelled' && !controller.signal.aborted) setError(msg);
    } finally { abort.current = null; }
  };

  const cancel = () => {
    abort.current?.abort();
    // Transcription runs in the AI worker: stop it at once.
    if (stage === 'audio' || stage === 'whisper' || stage === 'transcribing') { cancelAi(); setStage(null); }
  };

  const blocked = (!skipAsr && !asrSel) || !!e.blocker || from === to || project.duration <= 0 && !skipAsr;
  return (
    <div data-testid="bilingual-panel">
      <Row label={t('Source language')}><Select value={from} testId="bi-from" onChange={(v) => { setFrom(v as LangCode); if (v === to) setTo(v === 'zh' ? 'fr' : 'zh'); }} options={(['fr', 'en', 'zh'] as const).map((l) => ({ value: l, label: L[l] }))} /></Row>
      <Row label={t('Target language')}><Select value={to} testId="bi-to" onChange={(v) => setTo(v as LangCode)} options={(['fr', 'en', 'zh'] as const).filter((l) => l !== from).map((l) => ({ value: l, label: L[l] }))} /></Row>
      <Row label={t('Speech recognition')}>
        {asr.length ? <Select value={asrSel ? `${asrSel.m.id}|${asrSel.v}` : ''} testId="bi-asr" onChange={setAsrChoice} options={asr.map((a) => ({ value: `${a.m.id}|${a.v}`, label: `${a.m.title} · ${a.v === 'webgpu' ? 'WebGPU' : 'WASM'}` }))} />
          : <span className="text-[12px] text-muted">{t('No Whisper model installed')}</span>}
      </Row>
      <EngineRow e={e} />
      {existing > 0 && <Toggle label={t('Use the {0} existing {1} subtitles (skip transcription, translate only what is missing)', existing, L[from])} checked={reuse} onChange={setReuse} testId="bi-reuse" />}
      <Toggle label={t('Show source subtitles')} checked={showSource} onChange={setShowSource} testId="bi-show-source" />
      <Toggle label={t('Show target subtitles')} checked={showTarget} onChange={setShowTarget} testId="bi-show-target" />
      <p className="mt-2 text-[11px] text-muted">{t('Recommended: French → Chinese, Whisper small (WebGPU) and SMaLL-100 (WebAssembly, INT8). Both subtitle tracks stay editable and are exported together.')}</p>
      {stage && (
        <ol className="mt-2 grid grid-cols-2 gap-x-4 gap-y-0.5 text-[12px]" data-testid="bi-stages">
          {STAGES.filter((st) => !(skipAsr && (st === 'audio' || st === 'whisper' || st === 'transcribing'))).map((st) => {
            const i = STAGES.indexOf(st), cur = STAGES.indexOf(stage);
            return (
              <li key={st} className={`flex items-center gap-1.5 ${i === cur ? 'text-ink' : i < cur ? 'text-accent' : 'text-faint'}`} data-testid={`bi-stage-${st}`} data-state={i < cur || stage === 'done' ? 'done' : i === cur ? 'active' : 'pending'}>
                {i < cur || stage === 'done' ? <Check size={12} /> : i === cur ? <Loader2 size={12} className="animate-spin" /> : <Circle size={10} />}
                {stageLabel(st)}{i === cur && progress && stage !== 'done' ? `: ${progress.done} / ${progress.total}` : ''}
              </li>
            );
          })}
        </ol>
      )}
      {stage && progress && busy && <div className="mt-1 h-1.5 overflow-hidden rounded bg-input"><div className="h-full bg-accent transition-[width]" style={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }} /></div>}
      <div className="mt-3 flex items-center gap-2">
        {busy ? <button className="btn btn-danger" onClick={cancel} data-testid="bi-cancel">{t('Cancel')}</button>
          : <button className="btn btn-primary" onClick={() => void run()} disabled={blocked} data-testid="bi-start">{t('Generate bilingual subtitles')}</button>}
        {(e.blocker || (!skipAsr && !asrSel)) && !busy && <><span className="text-[12px] text-muted" data-testid="bi-blocker">{e.blocker ?? t('Download a Whisper model first (tiny is about 41 MB).')}</span><button className="btn" onClick={goModels}>{t('Open models')}</button></>}
        {error && <span className="text-[12px] text-danger" data-testid="bi-error">{error}</span>}
      </div>
    </div>
  );
}

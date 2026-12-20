// One-click bilingual subtitles: local audio → Whisper transcription (editable source cues) → Whisper is
// released → direct translation (SMaLL-100 by default) into a separate, editable target track linked to the
// source cues. Every stage shows real progress and can be cancelled. Source cues are kept when translation is
// cancelled, and a later run can translate only what is missing without transcribing again.
import { Check, Circle, Loader2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { LangCode, Variant } from '../../ai/catalog';
import { cancelAi, releaseWhisper, transcribeProject, type AiProgress } from '../../ai/client';
import { clipDuration } from '../../core/clipSpeed';
import { renderPlacements } from '../../core/project';
import type { Language } from '../../core/types';
import { t } from '../../i18n';
import { resolverFor, useEditor } from '../../state/store';
import { isEditedTranslation, mergeTranslations, planTranslation } from '../../state/translation';
import { Row, Select, Toggle } from '../primitives';
import { EngineRow, LANG_LABEL, runTranslation, useAsrChoices, useEngine } from './aiShared';

type Stage = 'audio' | 'whisper' | 'transcribing' | 'mt' | 'translating' | 'tracks' | 'done';
const STAGES: Stage[] = ['audio', 'whisper', 'transcribing', 'mt', 'translating', 'tracks', 'done'];
const stageLabel = (s: Stage) => ({
  audio: t('Preparing audio'), whisper: t('Loading Whisper'), transcribing: t('Transcribing audio'), mt: t('Loading translation model'),
  translating: t('Translating subtitles'), tracks: t('Creating subtitle tracks'), done: t('Completed'),
})[s];

type Mode = 'both' | 'transcribe' | 'translate';
type Scope = 'timeline' | 'range' | 'clip';

const fmtTime = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

const SHOW: Record<LangCode, 'showFrench' | 'showChinese' | 'showEnglish'> = { fr: 'showFrench', zh: 'showChinese', en: 'showEnglish' };

export function BilingualPanel({ ready, webgpu, goModels }: { ready: (id: string, v: Variant) => boolean; webgpu: boolean; goModels: () => void }) {
  const project = useEditor((s) => s.project);
  const [from, setFrom] = useState<LangCode>('fr');
  const [to, setTo] = useState<LangCode>('zh');
  const [showSource, setShowSource] = useState(true);
  const [showTarget, setShowTarget] = useState(true);
  const selection = useEditor((s) => s.selection);
  const [mode, setMode] = useState<Mode>('both');
  const [scope, setScope] = useState<Scope>('timeline');
  // Part of the timeline to process: in/out markers, or the selected clip.
  const inOut = project.web?.inPoint !== undefined && project.web?.outPoint !== undefined && project.web.outPoint > project.web.inPoint ? { start: project.web.inPoint, end: project.web.outPoint } : undefined;
  const clipSel = selection.kind === 'clip' ? renderPlacements(project).find((pl) => selection.ids.includes(pl.clip.id)) : undefined;
  const clipRange = clipSel ? { start: clipSel.start, end: clipSel.start + clipDuration(clipSel.clip) } : undefined;
  const range = scope === 'range' ? inOut : scope === 'clip' ? clipRange : undefined;
  const inRange = (c: { start: number; end: number }) => !range || (c.end > range.start && c.start < range.end);
  const existing = project.cues.filter((c) => !c.trackID && c.language === from && inRange(c)).length;
  const [reuse, setReuse] = useState(true);
  const asr = useAsrChoices(ready, webgpu);
  const [asrChoice, setAsrChoice] = useState('');
  const asrSel = asr.find((a) => a.key === asrChoice) ?? asr[0];
  const e = useEngine(from, to, ready);
  const [stage, setStage] = useState<Stage | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<{ done: number; failed: number; flagged: number } | null>(null);
  const started = useRef(0);
  const stageStarted = useRef(0);
  const [, tick] = useState(0);
  const abort = useRef<AbortController | null>(null);
  const L = LANG_LABEL();
  const skipAsr = mode === 'translate' || (mode === 'both' && reuse && existing > 0);
  const translate = mode !== 'transcribe';
  const busy = stage !== null && stage !== 'done';
  useEffect(() => {
    if (!busy) return;
    const id = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [busy]);
  const enter = (st: Stage) => setStage((cur) => { if (cur !== st) stageStarted.current = performance.now(); return st; });

  const run = async () => {
    const controller = new AbortController();
    abort.current = controller;
    setError(null); setProgress(null); setSummary(null);
    started.current = performance.now();
    const s = useEditor.getState();
    try {
      if (!skipAsr) {
        if (!asrSel) throw new Error(t('Download Whisper small first (Local AI → Models).'));
        enter('audio');
        const r = await transcribeProject(s.project, resolverFor(s.media, s.luts), { model: asrSel.id, variant: asrSel.variant, language: from, range }, (p: AiProgress) => {
          enter(p.stage === 'audio' ? 'audio' : p.stage === 'loading' ? 'whisper' : 'transcribing');
          setProgress({ done: p.done, total: p.total });
        });
        if (controller.signal.aborted) return;
        // Whisper's GPU memory is released before the translation model is loaded.
        await releaseWhisper();
        cancelAi();
        if (!r.cues.length) { s.toast(t('No speech was recognized'), 'info'); setStage(null); return; }
        // Source subtitles are committed right away (their own undo step, saved by autosave), so a cancelled
        // translation keeps them. Only source cues inside the processed range are replaced; translations of the
        // replaced source cues go too, except ones edited by hand.
        s.apply((p) => {
          const removed = new Set(p.cues.filter((c) => !c.trackID && c.language === r.language && inRange(c)).map((c) => c.id));
          const keep = p.cues.filter((c) => c.trackID !== undefined || (!removed.has(c.id) && !(c.sourceID && removed.has(c.sourceID) && !isEditedTranslation(c))));
          return { ...p, cues: [...keep, ...r.cues].sort((a, b) => a.start - b.start), [SHOW[from]]: showSource };
        });
        if (r.audioErrors.length) s.toast(t('Some audio could not be decoded: {0}', r.audioErrors.join('; ')), 'error');
        if (!translate) {
          enter('done');
          s.toast(t('{0} {1} subtitles created', r.cues.length, L[from]), 'success');
          s.setDialog(null);
          return;
        }
      }
      const plan = planTranslation(useEditor.getState().project, from as Language, to as Language, { onlyUntranslated: skipAsr, overwriteEdited: false });
      const source = plan.source.filter(inRange);
      enter('mt');
      const out = await runTranslation(e.engine!, source, from, to, (p) => {
        enter(p.stage === 'loading' ? 'mt' : 'translating');
        setProgress(p.stage === 'loading' ? null : { done: p.done, total: p.total });
      }, controller.signal);
      if (!out) { setStage(null); return; }
      enter('tracks');
      setSummary({ done: out.cues.length, failed: out.skipped, flagged: out.flagged });
      useEditor.getState().apply((p) => ({
        ...mergeTranslations(p, to as Language, out.cues, out.translated, { replaceAll: false, keepEdited: true }),
        [SHOW[from]]: showSource, [SHOW[to]]: showTarget,
      }));
      setStage(out.cancelled ? null : 'done');
      const failed = out.skipped ? ` · ${t('{0} left untranslated', out.skipped)}` : '';
      const msg = out.cancelled ? t('Translation cancelled: {0} subtitles translated and kept', out.cues.length) : t('Bilingual subtitles created: {0} {1} and {2} {3}', useEditor.getState().project.cues.filter((c) => !c.trackID && c.language === from).length, L[from], out.cues.length, L[to]);
      useEditor.getState().toast(`${msg}${failed}${out.flagged ? ` · ${t('{0} to review', out.flagged)}` : ''}`, out.cancelled || out.flagged || out.skipped ? 'info' : 'success');
      // Completed: close the dialog (the toast reports the result). Cancelled or with failures: stay open so
      // "Retry missing translations" can continue without transcribing again.
      if (!out.cancelled && !out.skipped) useEditor.getState().setDialog(null);
      else setReuse(true);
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

  const blocked = (!skipAsr && !asrSel) || (translate && !!e.blocker) || from === to || (project.duration <= 0 && !skipAsr) || (mode === 'translate' && existing === 0) || (scope !== 'timeline' && !range);
  const elapsed = busy ? (performance.now() - started.current) / 1000 : 0;
  // ETA only while translating (per-cue rate is stable there); transcription windows vary too much.
  const eta = stage === 'translating' && progress && progress.done > 2 ? ((performance.now() - stageStarted.current) / 1000 / progress.done) * (progress.total - progress.done) : undefined;
  return (
    <div data-testid="bilingual-panel">
      <Row label={t('Source language')}><Select value={from} testId="bi-from" onChange={(v) => { setFrom(v as LangCode); if (v === to) setTo(v === 'zh' ? 'fr' : 'zh'); }} options={(['fr', 'en', 'zh'] as const).map((l) => ({ value: l, label: L[l] }))} /></Row>
      <Row label={t('Target language')}><Select value={to} testId="bi-to" onChange={(v) => setTo(v as LangCode)} options={(['fr', 'en', 'zh'] as const).filter((l) => l !== from).map((l) => ({ value: l, label: L[l] }))} /></Row>
      <Row label={t('Task')}><Select value={mode} testId="bi-mode" onChange={(v) => setMode(v as Mode)} options={[{ value: 'both', label: t('Transcription and translation') }, { value: 'transcribe', label: t('Transcription only') }, { value: 'translate', label: t('Translation only (existing subtitles)') }]} /></Row>
      <Row label={t('Process')}><Select value={scope} testId="bi-scope" onChange={(v) => setScope(v as Scope)} options={[
        { value: 'timeline', label: t('Entire timeline') },
        { value: 'range', label: inOut ? t('In/out range ({0} – {1})', fmtTime(inOut.start / 1000), fmtTime(inOut.end / 1000)) : t('In/out range (set I and O on the timeline)') },
        { value: 'clip', label: clipRange ? t('Selected clip ({0} – {1})', fmtTime(clipRange.start / 1000), fmtTime(clipRange.end / 1000)) : t('Selected clip (select a clip first)') },
      ]} /></Row>
      {mode !== 'translate' && <Row label={t('Speech recognition')}>
        {asr.length ? <Select value={asrSel?.key ?? ''} testId="bi-asr" onChange={setAsrChoice} options={asr.map((a) => ({ value: a.key, label: a.label }))} />
          : <span className="text-[12px] text-muted">{t('No speech recognition model installed')}</span>}
      </Row>}
      {translate && <EngineRow e={e} />}
      {mode === 'both' && existing > 0 && <Toggle label={t('Use the {0} existing {1} subtitles (skip transcription, translate only what is missing)', existing, L[from])} checked={reuse} onChange={setReuse} testId="bi-reuse" />}
      <Toggle label={t('Show source subtitles')} checked={showSource} onChange={setShowSource} testId="bi-show-source" />
      <Toggle label={t('Show target subtitles')} checked={showTarget} onChange={setShowTarget} testId="bi-show-target" />
      <p className="mt-2 text-[11px] text-muted">{t('Recommended: French → Chinese, Whisper small (WebGPU) and SMaLL-100 (WebAssembly, INT8). Both subtitle tracks stay editable and are exported together.')}</p>
      {busy && <p className="mt-1 text-[11px] tabular-nums text-muted" data-testid="bi-elapsed">{t('Elapsed {0}', fmtTime(elapsed))}{eta !== undefined ? ` · ${t('about {0} left', fmtTime(eta))}` : ''}</p>}
      {summary && !busy && <p className="mt-1 text-[11px] text-muted" data-testid="bi-summary">{t('{0} translated · {1} failed · {2} to review', summary.done, summary.failed, summary.flagged)}</p>}
      {stage && (
        <ol className="mt-2 grid grid-cols-2 gap-x-4 gap-y-0.5 text-[12px]" data-testid="bi-stages">
          {STAGES.filter((st) => !(skipAsr && (st === 'audio' || st === 'whisper' || st === 'transcribing')) && !(!translate && (st === 'mt' || st === 'translating' || st === 'tracks'))).map((st) => {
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
          : <button className="btn btn-primary" onClick={() => void run()} disabled={blocked} data-testid="bi-start">{summary?.failed && mode !== 'transcribe' ? t('Retry missing translations') : mode === 'transcribe' ? t('Transcribe') : mode === 'translate' ? t('Translate') : t('Generate bilingual subtitles')}</button>}
        {((translate && e.blocker) || (!skipAsr && !asrSel)) && !busy && <><span className="text-[12px] text-muted" data-testid="bi-blocker">{(translate && e.blocker) || t('Download Whisper small first (Local AI → Models).')}</span><button className="btn" onClick={goModels}>{t('Open models')}</button></>}
        {error && <span className="text-[12px] text-danger" data-testid="bi-error">{error}</span>}
      </div>
    </div>
  );
}

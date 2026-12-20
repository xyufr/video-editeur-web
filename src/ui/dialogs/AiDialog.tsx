// Local transcription and translation. The self-hosted models (Whisper small WebGPU, SMaLL-100) are downloaded
// from this site only after the user confirms a dialog that shows size, memory, languages, backend and licence.
// Models of earlier versions (Whisper tiny/base/small, OPUS-MT) are never downloaded from Hugging Face any more:
// copies already on this device keep working, and their files can be imported from a folder.
import { confirmDialog } from '../ConfirmDialog';
import { Cpu, FolderInput, Loader2, Trash2, Zap } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { small100Manager } from '../../ai/small100/download';
import { managerFor } from '../../ai/models/manager';
import { mergeTranslations, planTranslation } from '../../state/translation';
import { BilingualPanel } from './BilingualPanel';
import { EngineRow, LANG_LABEL, runTranslation, useAsrChoices, useEngine } from './aiShared';
import { ModelsPanel } from './ModelHub';
import { useModel } from './ModelCard';
import { WHISPER_SMALL } from '../../ai/models/registry';
import { useSmall100 } from './Small100Card';
import { MODELS, variantSize, type LangCode, type ModelSpec, type Variant } from '../../ai/catalog';
import { cancelAi, releaseWhisper, transcribeProject, type AiProgress } from '../../ai/client';
import { deleteModel, importModelFiles, modelState, modelStorageBytes, type ModelState } from '../../ai/modelStore';
import type { Language } from '../../core/types';
import { capabilities } from '../../engine/capabilities';
import { formatBytes, t } from '../../i18n';
import { resolverFor, useEditor } from '../../state/store';
import { Modal, Row, Select, Toggle } from '../primitives';

type AiTab = 'transcribe' | 'translate' | 'bilingual' | 'models';
let requestedTab: AiTab | null = null;
/** Opens Local AI on a given tab (used by the AI menu). */
export function openAiDialog(tab: AiTab) { requestedTab = tab; useEditor.getState().setDialog('ai'); }


export function AiDialog() {
  const open = useEditor((s) => s.dialog === 'ai');
  const close = () => useEditor.getState().setDialog(null);
  const [states, setStates] = useState<Record<string, ModelState>>({});
  const [usage, setUsage] = useState(0);
  const [webgpu, setWebgpu] = useState(false);
  const [tab, setTab] = useState<AiTab>('transcribe');
  useEffect(() => { if (open && requestedTab) { setTab(requestedTab); requestedTab = null; } }, [open]);

  const refresh = useCallback(async () => {
    const next: Record<string, ModelState> = {};
    for (const m of MODELS) for (const v of Object.keys(m.variants) as Variant[]) next[`${m.id}|${v}`] = await modelState(m, v);
    setStates(next);
    // Whisper/OPUS-MT (Cache Storage) plus SMaLL-100 chunks (OPFS/IndexedDB).
    setUsage(await modelStorageBytes() + (await small100Manager().refresh()).loaded + (await managerFor(WHISPER_SMALL).refresh()).loaded);
  }, []);
  useEffect(() => { if (open) { void refresh(); void capabilities().then((c) => setWebgpu(c.webgpu)); } }, [open, refresh]);
  const small100Status = useSmall100().status;
  const whisperStatus = useModel(WHISPER_SMALL).status;
  useEffect(() => { if (open && ['installed', 'not-installed'].includes(small100Status) && ['installed', 'not-installed'].includes(whisperStatus)) void refresh(); }, [open, refresh, small100Status, whisperStatus]);

  const ready = (id: string, v: Variant) => states[`${id}|${v}`]?.complete ?? false;

  const importFiles = (m: ModelSpec, v: Variant) => {
    const input = document.createElement('input');
    input.type = 'file'; input.multiple = true;
    (input as HTMLInputElement & { webkitdirectory: boolean }).webkitdirectory = true;
    input.onchange = async () => {
      const r = await importModelFiles(m, v, [...(input.files ?? [])]);
      useEditor.getState().toast(r.missing.length ? t('Imported {0} files; missing: {1}', r.imported, r.missing.join(', ')) : t('Imported {0} files', r.imported), r.missing.length ? 'error' : 'success');
      void refresh();
    };
    input.click();
  };

  return (
    <Modal open={open} onClose={close} title={t('Local AI: transcription and translation')} width="w-[760px]" testId="ai-dialog">
      <p className="mb-3 text-[12px] text-muted">{t('Everything runs in this browser with open models. Your audio and subtitles never leave this device. Models are downloaded once from this site, only when you ask, and stored separately from your projects. Quality is below large cloud models; review the results.')}</p>
      <div className="mb-3 flex gap-1 border-b border-grid">
        {(['transcribe', 'translate', 'bilingual', 'models'] as const).map((k) => (
          <button key={k} className={`-mb-px border-b-2 px-3 py-1.5 text-[13px] ${tab === k ? 'border-accent text-ink' : 'border-transparent text-muted hover:text-ink'}`} onClick={() => setTab(k)} data-testid={`ai-tab-${k}`}>
            {{ transcribe: t('Transcribe'), translate: t('Translate'), bilingual: t('Bilingual subtitles'), models: t('Models ({0})', formatBytes(usage)) }[k]}
          </button>
        ))}
      </div>
      {tab === 'transcribe' && <TranscribePanel ready={ready} webgpu={webgpu} goModels={() => setTab('models')} />}
      {tab === 'translate' && <TranslatePanel ready={ready} goModels={() => setTab('models')} />}
      {tab === 'bilingual' && <BilingualPanel ready={ready} webgpu={webgpu} goModels={() => setTab('models')} />}
      {tab === 'models' && <ModelsPanel legacy={(
        <section className="rounded-md border border-grid p-2" data-testid="legacy-models">
          <div className="text-[12px] font-medium">{t('Other models (import only)')}</div>
          <p className="text-[11px] text-muted">{t('Models of earlier versions, which came from Hugging Face. This site no longer contacts Hugging Face: copies already on this device keep working, and you can import their files from a folder (for example from another computer).')}</p>
          {MODELS.map((m) => (
            <div key={m.id} className="mt-1.5">
              <div className="flex items-baseline gap-2 text-[12px]">
                <span className="font-medium">{m.title}</span>
                <span className="text-[11px] text-muted">{m.kind === 'asr' ? t('Speech to text · FR/EN/ZH · auto-detect') : t('Translation {0}', m.languages.map((l) => l.toUpperCase()).join(' → '))}</span>
                <span className="ml-auto text-[11px] text-faint">{m.license}</span>
              </div>
              {(Object.keys(m.variants) as Variant[]).map((v) => {
                const key = `${m.id}|${v}`;
                const st = states[key];
                return (
                  <div key={v} className="mt-0.5 flex items-center gap-2 text-[12px]" data-testid={`model-${m.id}-${v}`}>
                    {v === 'webgpu' ? <Zap size={13} className="text-accent" /> : <Cpu size={13} className="text-muted" />}
                    <span className="w-48">{v === 'webgpu' ? t('WebGPU (fp16)') : t('WebAssembly CPU (8-bit)')}</span>
                    <span className="w-20 tabular-nums text-muted">{formatBytes(variantSize(m, v))}</span>
                    {st?.complete ? (
                      <>
                        <span className="flex-1 text-accent" data-testid="model-ready">{t('Ready (stored on this device)')}</span>
                        <button className="btn !py-0.5" onClick={async () => {
                          const ok = await confirmDialog({ title: t('Delete {0} from this device?', `${m.title}${v ? ` (${v})` : ''}`), note: t('Your projects and subtitles are not affected. Imported models must be imported again.'), confirmLabel: t('Delete model') });
                          if (ok) { await deleteModel(m, v); void refresh(); }
                        }}><Trash2 size={13} />{t('Delete')}</button>
                      </>
                    ) : (
                      <>
                        <span className="flex-1 text-muted">{st && st.downloaded > 0 ? t('Partly imported ({0})', formatBytes(st.downloaded)) : t('Local import only')}</span>
                        <button className="btn !py-0.5" onClick={() => importFiles(m, v)} title={t('Import the model files from a folder on your disk')} data-testid="legacy-import"><FolderInput size={13} />{t('Import')}</button>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </section>
      )} />}
    </Modal>
  );
}

export function useJob() {
  const [progress, setProgress] = useState<AiProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const started = useRef(0);
  return { progress, setProgress, busy, setBusy, error, setError, started };
}

export function ProgressView({ progress, started, onCancel }: { progress: AiProgress | null; started: number; onCancel: () => void }) {
  const ratio = progress && progress.total ? progress.done / progress.total : 0;
  const elapsed = (performance.now() - started) / 1000;
  const label = progress ? { audio: t('Reading audio…'), loading: t('Loading model…'), transcribing: t('Transcribing…'), translating: t('Translating…') }[progress.stage] : t('Starting…');
  return (
    <div className="mt-3" data-testid="ai-progress">
      <div className="h-2 overflow-hidden rounded bg-input"><div className="h-full bg-accent transition-[width]" style={{ width: `${ratio * 100}%` }} /></div>
      <div className="mt-1 flex items-center gap-2 text-[12px] text-muted">
        <Loader2 size={13} className="animate-spin" />{label}{progress ? ` ${progress.done}/${progress.total}` : ''}<span className="ml-2">{Math.round(elapsed)} s</span>
        <button className="btn btn-danger ml-auto !py-0.5" onClick={onCancel} data-testid="ai-cancel">{t('Cancel')}</button>
      </div>
    </div>
  );
}

function TranscribePanel({ ready, webgpu, goModels }: { ready: (id: string, v: Variant) => boolean; webgpu: boolean; goModels: () => void }) {
  const available = useAsrChoices(ready, webgpu);
  const [choice, setChoice] = useState('');
  const [language, setLanguage] = useState<LangCode | 'auto'>('auto');
  const [replace, setReplace] = useState(true);
  const job = useJob();
  const project = useEditor((s) => s.project);
  const selected = available.find((a) => a.key === choice) ?? available[0];
  const hasAudio = project.duration > 0;

  const run = async () => {
    if (!selected) return;
    const s = useEditor.getState();
    job.setBusy(true); job.setError(null); job.setProgress(null); job.started.current = performance.now();
    try {
      const r = await transcribeProject(s.project, resolverFor(s.media, s.luts), { model: selected.id, variant: selected.variant, language }, job.setProgress);
      await releaseWhisper();
      if (!r.cues.length) { s.toast(t('No speech was recognized'), 'info'); return; }
      s.apply((p) => {
        const kept = replace ? p.cues.filter((c) => c.trackID !== undefined || c.language !== r.language) : p.cues;
        return { ...p, cues: [...kept, ...r.cues].sort((a, b) => a.start - b.start), ...(r.language === 'fr' ? { showFrench: true } : r.language === 'zh' ? { showChinese: true } : { showEnglish: true }) };
      });
      s.toast(t('{0} subtitles created ({1}, {2})', r.cues.length, LANG_LABEL()[r.language as LangCode], r.backend), 'success');
      if (r.audioErrors.length) s.toast(t('Some audio could not be decoded: {0}', r.audioErrors.join('; ')), 'error');
    } catch (e) {
      const msg = (e as Error).message;
      if (msg !== 'cancelled') job.setError(msg.startsWith('model-not-downloaded') ? t('The model is not downloaded') : msg);
    } finally { job.setBusy(false); }
  };

  if (!available.length) return (
    <div className="py-6 text-center">
      <p className="text-muted">{t('Download Whisper small first (Local AI → Models).')}</p>
      <button className="btn btn-primary mt-2" onClick={goModels}>{t('Choose a model')}</button>
    </div>
  );
  return (
    <div data-testid="transcribe-panel">
      <Row label={t('Model')}><Select value={selected?.key ?? ''} testId="ai-asr" onChange={setChoice} options={available.map((a) => ({ value: a.key, label: a.label }))} /></Row>
      <Row label={t('Spoken language')}><Select value={language} testId="ai-language" onChange={(v) => setLanguage(v as LangCode | 'auto')} options={[{ value: 'auto', label: t('Detect automatically') }, { value: 'fr', label: t('French') }, { value: 'en', label: t('English') }, { value: 'zh', label: t('Chinese') }]} /></Row>
      <Toggle label={t('Replace existing subtitles in that language')} checked={replace} onChange={setReplace} />
      <p className="mt-2 text-[11px] text-muted">{t('The main video track is transcribed (music excluded), 30-second windows with 5 seconds of overlap. Known hallucinated credit lines are removed.')}</p>
      {job.busy ? <ProgressView progress={job.progress} started={job.started.current} onCancel={() => { cancelAi(); job.setBusy(false); }} /> : (
        <div className="mt-3 flex items-center gap-2">
          <button className="btn btn-primary" onClick={() => void run()} disabled={!hasAudio} data-testid="ai-transcribe">{job.error ? t('Retry') : t('Transcribe')}</button>
          {job.error && <span className="text-[12px] text-danger" data-testid="ai-error">{job.error}</span>}
        </div>
      )}
    </div>
  );
}

function TranslatePanel({ ready, goModels }: { ready: (id: string, v: Variant) => boolean; goModels: () => void }) {
  const project = useEditor((s) => s.project);
  const counts = { fr: 0, en: 0, zh: 0 } as Record<LangCode, number>;
  for (const c of project.cues) if (!c.trackID) counts[c.language as LangCode]++;
  // New projects default to French → Simplified Chinese.
  const [from, setFrom] = useState<LangCode>(() => (['fr', 'en', 'zh'] as const).find((l) => counts[l] > 0) ?? 'fr');
  const [to, setTo] = useState<LangCode>(from === 'zh' ? 'fr' : 'zh');
  const [replace, setReplace] = useState(true);
  const [onlyUntranslated, setOnlyUntranslated] = useState(false);
  const [overwriteEdited, setOverwriteEdited] = useState(false);
  const job = useJob();
  const abort = useRef<AbortController | null>(null);
  const e = useEngine(from, to, ready);
  const L = LANG_LABEL();
  const plan = planTranslation(project, from as Language, to as Language, { onlyUntranslated, overwriteEdited });

  const run = async () => {
    const s = useEditor.getState();
    const current = planTranslation(s.project, from as Language, to as Language, { onlyUntranslated, overwriteEdited });
    job.setBusy(true); job.setError(null); job.setProgress(null); job.started.current = performance.now();
    const controller = new AbortController();
    abort.current = controller;
    try {
      const out = await runTranslation(e.engine!, current.source, from, to, job.setProgress, controller.signal);
      if (!out) return;
      s.apply((p) => mergeTranslations(p, to as Language, out.cues, replace || onlyUntranslated ? out.translated : new Set(), { replaceAll: replace && !onlyUntranslated && !out.cancelled, keepEdited: !overwriteEdited }));
      const msg = out.cancelled ? t('Translation cancelled: {0} subtitles translated and kept', out.cues.length)
        : out.skipped ? t('{0} subtitles translated; {1} left untranslated (empty model output)', out.cues.length, out.skipped) : t('{0} subtitles translated', out.cues.length);
      s.toast(out.flagged ? `${msg} · ${t('{0} to review', out.flagged)}` : msg, out.skipped || out.flagged || out.cancelled ? 'info' : 'success');
      // A completed translation closes the dialog (the toast reports it); a cancelled one keeps it open.
      if (!out.cancelled) s.setDialog(null);
    } catch (err) {
      const msg = (err as Error).message;
      if (msg !== 'cancelled') job.setError(msg.startsWith('model-not-downloaded') ? t('The model is not downloaded') : msg);
    } finally { job.setBusy(false); abort.current = null; }
  };

  return (
    <div data-testid="translate-panel">
      <Row label={t('From')}><Select value={from} testId="ai-from" onChange={(v) => { setFrom(v as LangCode); if (v === to) setTo(v === 'zh' ? 'fr' : 'zh'); }} options={(['fr', 'en', 'zh'] as const).map((l) => ({ value: l, label: `${L[l]} (${counts[l]})` }))} /></Row>
      <Row label={t('To')}><Select value={to} testId="ai-to" onChange={(v) => setTo(v as LangCode)} options={(['fr', 'en', 'zh'] as const).filter((l) => l !== from).map((l) => ({ value: l, label: L[l] }))} /></Row>
      <EngineRow e={e} />
      <Toggle label={t('Replace existing subtitles in the target language')} checked={replace} onChange={setReplace} />
      <Toggle label={t('Only subtitles without a translation (resume)')} checked={onlyUntranslated} onChange={setOnlyUntranslated} testId="ai-only-untranslated" />
      {!onlyUntranslated && (plan.protectedCount > 0 || overwriteEdited) && <Toggle label={t('Also overwrite {0} translations you edited by hand', plan.protectedCount || '')} checked={overwriteEdited} onChange={setOverwriteEdited} testId="ai-overwrite-edited" />}
      <p className="mt-2 text-[11px] text-muted">{t('Each translated subtitle keeps the timing of its source and a link to it. Subtitles the model leaves empty are skipped, never invented.')}</p>
      {e.blocker ? (
        <div className="mt-3 flex items-center gap-2 text-[12px]" data-testid="ai-engine-blocker">
          <span className="text-muted">{e.blocker}</span>
          <button className="btn" onClick={goModels}>{t('Open models')}</button>
        </div>
      ) : job.busy ? <ProgressView progress={job.progress} started={job.started.current} onCancel={() => { abort.current?.abort(); if (e.engine === 'opus') { cancelAi(); job.setBusy(false); } }} /> : (
        <div className="mt-3 flex items-center gap-2">
          <button className="btn btn-primary" onClick={() => void run()} disabled={plan.source.length === 0} data-testid="ai-translate">{job.error ? t('Retry') : t('Translate {0} subtitles', plan.source.length)}</button>
          {job.error && <span className="text-[12px] text-danger" data-testid="ai-error">{job.error}</span>}
        </div>
      )}
    </div>
  );
}


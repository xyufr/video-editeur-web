// Model card for SMaLL-100 FR/ZH/EN in Local AI → Models. Same layout language as the Whisper / OPUS-MT rows.
// Nothing is downloaded until the user confirms the download dialog; the size shown is the model's real
// size from its manifest (not the size of any archive).
import { Cpu, Download, FolderInput, Languages, Loader2, Pause, Play, RotateCcw, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { small100Manager, type Small100State } from '../../ai/small100/download';
import { SMALL100_BYTES_HINT, SMALL100_LICENSE, SMALL100_LICENSE_URL, SMALL100_VERSION } from '../../ai/small100/meta';
import { small100Provider } from '../../ai/small100/provider';
import { formatBytes, t } from '../../i18n';
import { useEditor } from '../../state/store';
import { Modal, Select } from '../primitives';

/** "249.6 MB (238.0 MiB)": decimal megabytes and binary mebibytes, labelled correctly. */
export const exactSize = (n: number) => `${(n / 1e6).toFixed(1)} MB (${(n / 1048576).toFixed(1)} MiB)`;

export function useSmall100(readManifest = false): Small100State {
  const m = small100Manager();
  const [state, setState] = useState(m.state);
  useEffect(() => {
    const off = m.subscribe(setState);
    void m.refresh();
    if (readManifest && navigator.onLine) void m.readManifest();
    return off;
  }, [m, readManifest]);
  return state;
}

const fmtEta = (s?: number) => (s === undefined || !Number.isFinite(s) ? '—' : s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : s >= 60 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${Math.max(1, Math.round(s))} s`);

export function Small100Card() {
  const st = useSmall100(true);
  const m = small100Manager();
  const [consent, setConsent] = useState(false);
  const [storage, setStorage] = useState<{ usage: number; quota: number } | null>(null);
  const total = st.manifest?.totalBytes ?? st.total ?? SMALL100_BYTES_HINT;
  const toast = useEditor((s) => s.toast);

  useEffect(() => {
    void navigator.storage?.estimate?.().then((e) => setStorage({ usage: e.usage ?? 0, quota: e.quota ?? 0 })).catch(() => {});
  }, [st.status, st.partsDone]);

  const run = (p: Promise<unknown>) => p.catch((e: Error) => toast(t('Download failed: {0}', e.message), 'error'));
  const start = () => { setConsent(false); void run(m.download().then(() => { if (m.state.status === 'installed') toast(t('{0} downloaded', 'SMaLL-100'), 'success'); })); };
  const remove = async () => {
    if (!window.confirm(t('Delete the SMaLL-100 model from this device? Your projects and subtitles are not affected.'))) return;
    await small100Provider().dispose();
    await m.remove();
    toast(t('SMaLL-100 was deleted from this device'), 'info');
  };
  const importFiles = () => {
    const input = document.createElement('input');
    input.type = 'file'; input.multiple = true;
    (input as HTMLInputElement & { webkitdirectory: boolean }).webkitdirectory = true;
    input.onchange = async () => {
      try {
        const r = await m.importFiles([...(input.files ?? [])]);
        toast(r.rejected.length ? t('Imported {0} files; rejected: {1}', r.imported, r.rejected.join(', ')) : t('Imported {0} files', r.imported), r.rejected.length ? 'error' : 'success');
      } catch (e) { toast((e as Error).message, 'error'); }
    };
    input.click();
  };

  const ratio = total ? Math.min(1, st.loaded / total) : 0;
  const statusText: Record<Small100State['status'], string> = {
    unknown: '…', 'not-installed': t('Not downloaded'), partial: t('Partly downloaded ({0})', formatBytes(st.loaded)), downloading: t('Downloading…'),
    paused: t('Paused at {0}%', Math.floor(ratio * 100)), verifying: t('Verifying SHA-256…'), installed: t('Ready (stored on this device)'),
    error: t('Error'), 'update-available': t('A new version of the model is available'),
  };

  return (
    <div className="rounded-md border border-accent/50 p-2" data-testid="model-small100" data-status={st.status}>
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="font-medium">{t('SMaLL-100 · Direct FR / ZH / EN Translation')}</span>
        <span className="rounded bg-accent px-1.5 py-px text-[10px] font-semibold text-white" data-testid="small100-badge">{t('Recommended for French → Chinese')}</span>
        <a className="ml-auto text-[11px] text-accent underline" href={SMALL100_LICENSE_URL} target="_blank" rel="noreferrer noopener">{t('MIT licence (base model)')}</a>
      </div>
      <p className="text-[11px] text-muted">{t('Direct translation between French, Chinese and English. Optimized for French subtitles. Runs entirely on your device.')}</p>
      <dl className="mt-1 grid grid-cols-[120px_1fr] gap-x-2 gap-y-0.5 text-[11px]">
        <dt className="text-muted">{t('Version')}</dt><dd>{SMALL100_VERSION}</dd>
        <dt className="text-muted">{t('Languages')}</dt><dd>{t('French, Chinese, English · 6 direct directions')}</dd>
        <dt className="text-muted">{t('Download size')}</dt><dd data-testid="small100-size">{exactSize(total)} · {t('{0} chunks', st.partsTotal)}</dd>
        <dt className="text-muted">{t('Runtime')}</dt><dd>{t('ONNX Runtime Web · WebAssembly (CPU, 1 thread) · INT8')}</dd>
        <dt className="text-muted">{t('Stored on device')}</dt><dd data-testid="small100-stored">{formatBytes(st.status === 'installed' ? total : st.loaded)}{st.backend ? ` · ${st.backend === 'opfs' ? 'OPFS' : 'IndexedDB'}` : ''}{storage?.quota ? ` · ${t('browser storage {0} of {1} used', formatBytes(storage.usage), formatBytes(storage.quota))}` : ''}</dd>
      </dl>
      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[12px]">
        <Cpu size={13} className="text-muted" />
        <span className={`min-w-40 flex-1 ${st.status === 'installed' ? 'text-accent' : st.status === 'error' ? 'text-danger' : 'text-muted'}`} data-testid={st.status === 'installed' ? 'model-ready' : 'small100-status'}>{statusText[st.status]}</span>
        {(st.status === 'not-installed' || st.status === 'unknown') && <>
          <button className="btn !py-0.5" onClick={importFiles} title={t('Import the model files from a folder on your disk')}><FolderInput size={13} />{t('Import')}</button>
          <button className="btn btn-primary !py-0.5" onClick={() => setConsent(true)} disabled={st.status === 'unknown'} data-testid="small100-download"><Download size={13} />{t('Download…')}</button>
        </>}
        {st.status === 'update-available' && <button className="btn btn-primary !py-0.5" onClick={() => setConsent(true)} data-testid="small100-update"><Download size={13} />{t('Update')}</button>}
        {(st.status === 'partial' || st.status === 'paused') && <>
          <button className="btn btn-primary !py-0.5" onClick={() => void run(m.download())} data-testid="small100-resume"><Play size={13} />{t('Resume')}</button>
          <button className="btn !py-0.5" onClick={() => void m.cancel()} data-testid="small100-cancel"><X size={13} />{t('Cancel')}</button>
        </>}
        {st.status === 'downloading' && <>
          <button className="btn !py-0.5" onClick={() => m.pause()} data-testid="small100-pause"><Pause size={13} />{t('Pause')}</button>
          <button className="btn !py-0.5" onClick={() => void m.cancel()} data-testid="small100-cancel"><X size={13} />{t('Cancel')}</button>
        </>}
        {st.status === 'verifying' && <Loader2 size={14} className="animate-spin text-muted" />}
        {st.status === 'error' && <button className="btn btn-primary !py-0.5" onClick={() => void run(m.download())} data-testid="small100-retry"><RotateCcw size={13} />{st.corrupted.length ? t('Repair ({0} chunks)', st.corrupted.length) : t('Retry')}</button>}
        {(st.status === 'installed' || st.status === 'error' || st.status === 'update-available') && <button className="btn !py-0.5" onClick={() => void remove()} data-testid="small100-delete"><Trash2 size={13} />{t('Delete')}</button>}
      </div>
      {(st.status === 'downloading' || st.status === 'paused' || st.status === 'verifying' || st.status === 'partial') && (
        <div className="mt-1" data-testid="small100-progress">
          <div className="h-1.5 overflow-hidden rounded bg-input"><div className="h-full bg-accent" style={{ width: `${ratio * 100}%` }} /></div>
          <div className="mt-0.5 flex flex-wrap gap-x-3 text-[11px] tabular-nums text-muted">
            <span data-testid="small100-percent">{(ratio * 100).toFixed(1)}%</span>
            <span>{formatBytes(st.loaded)} / {formatBytes(total)}</span>
            <span>{t('{0} of {1} chunks', st.partsDone, st.partsTotal)}</span>
            {st.status === 'downloading' && <><span>{formatBytes(st.speed)}/s</span><span>{t('{0} left', formatBytes(Math.max(0, total - st.loaded)))}</span><span>{t('About {0} left', fmtEta(st.eta))}</span></>}
          </div>
        </div>
      )}
      {st.error && st.status === 'error' && <p className="mt-1 text-[11px] text-danger" data-testid="small100-error">{st.error}</p>}
      {st.status === 'installed' && <TestTranslation />}
      {consent && (
        <Modal open onClose={() => setConsent(false)} title={t('Download {0}?', 'SMaLL-100 FR / ZH / EN')} width="w-[480px]" testId="small100-consent" footer={<>
          <button className="btn" onClick={() => setConsent(false)}>{t('Cancel')}</button>
          <button className="btn btn-primary" onClick={start} data-testid="small100-consent-accept">{t('Download {0}', exactSize(Math.max(0, total - st.loaded)))}</button>
        </>}>
          <dl className="grid grid-cols-[130px_1fr] gap-y-1 text-[12px]">
            <dt className="text-muted">{t('Model')}</dt><dd>SMaLL-100 FR / ZH / EN</dd>
            <dt className="text-muted">{t('Version')}</dt><dd>{SMALL100_VERSION}</dd>
            <dt className="text-muted">{t('Download size')}</dt><dd>{exactSize(total)}</dd>
            <dt className="text-muted">{t('Memory (approx.)')}</dt><dd>{t('about {0} MB while running', 400)}</dd>
            <dt className="text-muted">{t('Languages')}</dt><dd>FR ↔ ZH, FR ↔ EN, EN ↔ ZH</dd>
            <dt className="text-muted">{t('Backend')}</dt><dd>{t('WebAssembly CPU (8-bit)')}</dd>
            <dt className="text-muted">{t('License')}</dt><dd>{SMALL100_LICENSE}</dd>
            <dt className="text-muted">{t('Downloaded from')}</dt><dd>{location.host}</dd>
          </dl>
          <p className="mt-3 text-[12px] text-muted">{t('Only the model files are requested. No audio, video, subtitle or project data is sent.')} {t('Each chunk is checked with SHA-256 and stored in this browser; pause and resume keep the chunks already downloaded.')}</p>
        </Modal>
      )}
    </div>
  );
}

function TestTranslation() {
  const [text, setText] = useState('Je suis arrivé à Paris hier.');
  const [target, setTarget] = useState<'zh' | 'fr' | 'en'>('zh');
  const [out, setOut] = useState<{ text: string; ms: number; note: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true); setOut(null);
    const started = performance.now();
    try {
      const p = small100Provider();
      const src = /[\u3400-\u9fff]/u.test(text) ? 'zh' : /\b(the|and|is|you|please)\b/i.test(text) ? 'en' : 'fr';
      const r = await p.translate(text.trim(), src, target === src ? (src === 'zh' ? 'fr' : 'zh') : target);
      setOut({ text: r.text, ms: performance.now() - started, note: [r.unknown ? t('{0} unknown tokens', r.unknown) : '', r.truncated ? t('output reached the length limit') : ''].filter(Boolean).join(' · ') });
    } catch (e) {
      setOut({ text: '', ms: performance.now() - started, note: (e as Error).message });
    } finally { setBusy(false); }
  };
  return (
    <div className="mt-2 rounded border border-grid p-2" data-testid="small100-test">
      <div className="flex items-center gap-2">
        <Languages size={13} className="text-muted" />
        <input className="field flex-1" value={text} maxLength={256} onChange={(e) => setText(e.target.value)} data-testid="small100-test-input" aria-label={t('Test translation')} />
        <Select value={target} onChange={(v) => setTarget(v)} testId="small100-test-target" options={[{ value: 'zh', label: '中文' }, { value: 'fr', label: 'Français' }, { value: 'en', label: 'English' }]} />
        <button className="btn !py-0.5" onClick={() => void run()} disabled={busy || !text.trim()} data-testid="small100-test-run">{busy ? <Loader2 size={13} className="animate-spin" /> : null}{t('Test translation')}</button>
      </div>
      {out && <p className="mt-1 text-[12px]"><span data-testid="small100-test-output">{out.text}</span> <span className="text-[11px] text-muted">{(out.ms / 1000).toFixed(2)} s{out.note ? ` · ${out.note}` : ''}</span></p>}
    </div>
  );
}

// Card for a self-hosted model in Local AI → Models (Whisper small WebGPU, SMaLL-100). Nothing is downloaded
// until the user confirms the download dialog; the size shown is the model's real size from its manifest.
// Every control maps to the shared download manager: download, import, pause, resume, cancel, retry, repair
// (only the corrupted chunks), update, delete, plus a model-specific test.
import { confirmDialog } from '../ConfirmDialog';
import { Cpu, Download, FolderInput, Loader2, Pause, Play, RotateCcw, Trash2, X, Zap } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { managerFor, type ModelInstallState } from '../../ai/models/manager';
import type { ModelDescriptor } from '../../ai/models/types';
import { formatBytes, t } from '../../i18n';
import { useEditor } from '../../state/store';
import { Modal } from '../primitives';

/** "249.6 MB (238.0 MiB)": decimal megabytes and binary mebibytes, labelled correctly. */
export const exactSize = (n: number) => `${(n / 1e6).toFixed(1)} MB (${(n / 1048576).toFixed(1)} MiB)`;

export function useModel(d: ModelDescriptor, readManifest = false): ModelInstallState {
  const m = managerFor(d);
  const [state, setState] = useState(m.state);
  useEffect(() => {
    const off = m.subscribe(setState);
    void m.refresh();
    if (readManifest && navigator.onLine) void m.readManifest();
    return off;
  }, [m, readManifest]);
  return state;
}

export const fmtEta = (s?: number) => (s === undefined || !Number.isFinite(s) ? '—' : s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : s >= 60 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${Math.max(1, Math.round(s))} s`);

export interface ModelCardProps {
  d: ModelDescriptor;
  /** Prefix of the card's test ids (kept stable for the E2E tests). */
  tid: string;
  title: string;
  badge?: string;
  description: string;
  languages: string;
  runtime: string;
  memoryMB: number;
  /** A limitation of this device (shown under the details; the model can still be installed). */
  note?: string;
  /** Frees the model's worker before Delete. */
  dispose(): Promise<void> | void;
  test?: ReactNode;
}

export function ModelCard({ d, tid, title, badge, description, languages, runtime, memoryMB, note, dispose, test }: ModelCardProps) {
  const st = useModel(d, true);
  const m = managerFor(d);
  const [consent, setConsent] = useState(false);
  const total = st.manifest?.totalBytes ?? st.total ?? d.bytesHint;
  const toast = useEditor((s) => s.toast);
  const gpu = d.backend.startsWith('WebGPU');

  const run = (p: Promise<unknown>) => p.catch((e: Error) => toast(t('Download failed: {0}', e.message), 'error'));
  const start = () => { setConsent(false); void run(m.download().then(() => { if (m.state.status === 'installed') toast(t('{0} downloaded', d.title), 'success'); })); };
  const remove = async () => {
    const ok = await confirmDialog({
      title: t('Delete {0} from this device?', d.title),
      items: st.status === 'installed' || st.loaded > 0 ? [exactSize(st.status === 'installed' ? total : st.loaded)] : undefined,
      note: t('Your projects and subtitles are not affected. The model can be downloaded again later.'),
      confirmLabel: t('Delete model'),
    });
    if (!ok) return;
    await dispose();
    await m.remove();
    toast(t('{0} was deleted from this device', d.title), 'info');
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
  const statusText: Record<ModelInstallState['status'], string> = {
    unknown: '…', 'not-installed': t('Not downloaded'), partial: t('Partly downloaded ({0})', formatBytes(st.loaded)), downloading: t('Downloading…'),
    paused: t('Paused at {0}%', Math.floor(ratio * 100)), verifying: t('Verifying SHA-256…'), installed: t('Ready offline (stored on this device)'),
    error: st.corrupted.length ? t('Corrupted') : t('Error'), 'update-available': t('A new version of the model is available'),
  };

  return (
    <div className="rounded-md border border-grid p-2" data-testid={`model-${tid}`} data-status={st.status}>
      <div className="flex flex-wrap items-baseline gap-2">
        {gpu ? <Zap size={13} className="self-center text-accent" /> : <Cpu size={13} className="self-center text-muted" />}
        <span className="font-medium">{title}</span>
        {badge && <span className="rounded bg-accent px-1.5 py-px text-[10px] font-semibold text-white" data-testid={`${tid}-badge`}>{badge}</span>}
        <a className="ml-auto text-[11px] text-accent underline" href={d.licenseUrl} target="_blank" rel="noreferrer noopener">{t('Source and licence')}</a>
      </div>
      <p className="text-[11px] text-muted">{description}</p>
      <dl className="mt-1 grid grid-cols-[120px_1fr] gap-x-2 gap-y-0.5 text-[11px]">
        <dt className="text-muted">{t('Version')}</dt><dd>{d.version}</dd>
        <dt className="text-muted">{t('Languages')}</dt><dd>{languages}</dd>
        <dt className="text-muted">{t('Download size')}</dt><dd data-testid={`${tid}-size`}>{exactSize(total)} · {t('{0} chunks', d.weightChunks)}{st.partsTotal !== d.weightChunks ? ` · ${t('{0} files', st.partsTotal)}` : ''}</dd>
        <dt className="text-muted">{t('Runtime')}</dt><dd>{runtime}</dd>
        <dt className="text-muted">{t('Stored on device')}</dt><dd data-testid={`${tid}-stored`}>{formatBytes(st.status === 'installed' ? total : st.loaded)}{st.backend ? ` · ${st.backend === 'opfs' ? 'OPFS' : 'IndexedDB'}` : ''}</dd>
      </dl>
      {note && <p className="mt-1 text-[11px] text-warn" data-testid={`${tid}-note`}>{note}</p>}
      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[12px]">
        <span className={`min-w-40 flex-1 ${st.status === 'installed' ? 'text-accent' : st.status === 'error' ? 'text-danger' : 'text-muted'}`} data-testid={st.status === 'installed' ? 'model-ready' : `${tid}-status`}>{statusText[st.status]}</span>
        {(st.status === 'not-installed' || st.status === 'unknown') && <>
          <button className="btn !py-0.5" onClick={importFiles} title={t('Import the model files from a folder on your disk')} data-testid={`${tid}-import`}><FolderInput size={13} />{t('Import')}</button>
          <button className="btn btn-primary !py-0.5" onClick={() => setConsent(true)} disabled={st.status === 'unknown'} data-testid={`${tid}-download`}><Download size={13} />{t('Download…')}</button>
        </>}
        {st.status === 'update-available' && <button className="btn btn-primary !py-0.5" onClick={() => setConsent(true)} data-testid={`${tid}-update`}><Download size={13} />{t('Update')}</button>}
        {(st.status === 'partial' || st.status === 'paused') && <>
          <button className="btn btn-primary !py-0.5" onClick={() => void run(m.download())} data-testid={`${tid}-resume`}><Play size={13} />{t('Resume')}</button>
          <button className="btn !py-0.5" onClick={() => void m.cancel()} data-testid={`${tid}-cancel`}><X size={13} />{t('Cancel')}</button>
        </>}
        {st.status === 'downloading' && <>
          <button className="btn !py-0.5" onClick={() => m.pause()} data-testid={`${tid}-pause`}><Pause size={13} />{t('Pause')}</button>
          <button className="btn !py-0.5" onClick={() => void m.cancel()} data-testid={`${tid}-cancel`}><X size={13} />{t('Cancel')}</button>
        </>}
        {st.status === 'verifying' && <Loader2 size={14} className="animate-spin text-muted" />}
        {st.status === 'error' && <button className="btn btn-primary !py-0.5" onClick={() => void run(m.download())} data-testid={`${tid}-retry`}><RotateCcw size={13} />{st.corrupted.length ? t('Repair ({0} chunks)', st.corrupted.length) : t('Retry')}</button>}
        {(st.status === 'installed' || st.status === 'error' || st.status === 'update-available') && <button className="btn !py-0.5" onClick={() => void remove()} data-testid={`${tid}-delete`}><Trash2 size={13} />{t('Delete')}</button>}
      </div>
      {(st.status === 'downloading' || st.status === 'paused' || st.status === 'verifying' || st.status === 'partial') && (
        <div className="mt-1" data-testid={`${tid}-progress`}>
          <div className="h-1.5 overflow-hidden rounded bg-input"><div className="h-full bg-accent" style={{ width: `${ratio * 100}%` }} /></div>
          <div className="mt-0.5 flex flex-wrap gap-x-3 text-[11px] tabular-nums text-muted">
            <span data-testid={`${tid}-percent`}>{(ratio * 100).toFixed(1)}%</span>
            <span>{formatBytes(st.loaded)} / {formatBytes(total)}</span>
            <span>{t('{0} of {1} chunks', st.partsDone, st.partsTotal)}</span>
            {st.status === 'downloading' && <><span>{formatBytes(st.speed)}/s</span><span>{t('{0} left', formatBytes(Math.max(0, total - st.loaded)))}</span><span>{t('About {0} left', fmtEta(st.eta))}</span></>}
          </div>
        </div>
      )}
      {st.error && st.status === 'error' && <p className="mt-1 text-[11px] text-danger" data-testid={`${tid}-error`}>{st.error}</p>}
      {st.status === 'installed' && test}
      {consent && (
        <Modal open onClose={() => setConsent(false)} title={t('Download {0}?', d.title)} width="w-[480px]" testId={`${tid}-consent`} footer={<>
          <button className="btn" onClick={() => setConsent(false)}>{t('Cancel')}</button>
          <button className="btn btn-primary" onClick={start} data-testid={`${tid}-consent-accept`}>{t('Download {0}', exactSize(Math.max(0, total - st.loaded)))}</button>
        </>}>
          <ConsentDetails rows={[[t('Model'), `${d.title} (${d.id})`], [t('Version'), d.version], [t('Download size'), exactSize(total)], [t('Memory (approx.)'), t('about {0} MB while running', memoryMB)], [t('Languages'), languages], [t('Backend'), d.backend], [t('License'), d.license]]} />
        </Modal>
      )}
    </div>
  );
}

export function ConsentDetails({ rows }: { rows: [string, string][] }) {
  return (
    <>
      <dl className="grid grid-cols-[130px_1fr] gap-y-1 text-[12px]">
        {rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted">{k}</dt><dd>{v}</dd></div>)}
        <dt className="text-muted">{t('Downloaded from')}</dt><dd>{location.host}</dd>
      </dl>
      <p className="mt-3 text-[12px] text-muted">{t('Only the model files are requested. No audio, video, subtitle or project data is sent.')} {t('Each chunk is checked with SHA-256 and stored in this browser; pause and resume keep the chunks already downloaded.')}</p>
    </>
  );
}

// Local AI → Models: the recommended bundle (Whisper small WebGPU + SMaLL-100), the self-hosted model cards,
// device diagnostics and offline readiness. Every size comes from the model manifests; nothing is downloaded
// until the user confirms.
import { CheckCircle2, CircleAlert, Download, HardDrive, Loader2, ShieldCheck, Wifi, WifiOff, X, Zap } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { detectCapabilities, type Capabilities } from '../../ai/models/capabilities';
import { managerFor } from '../../ai/models/manager';
import { RECOMMENDED, SMALL100, WHISPER_SMALL } from '../../ai/models/registry';
import { deviceLabel, whisperProvider } from '../../ai/whisper/provider';
import { formatBytes, t } from '../../i18n';
import { downloadOfflineComponents, offlineStatus, type OfflineStatus } from '../../pwa/offline';
import { useEditor } from '../../state/store';
import { Modal } from '../primitives';
import { ConsentDetails, exactSize, ModelCard, useModel } from './ModelCard';
import { Small100Card } from './Small100Card';

export function useCapabilities(): Capabilities | null {
  const [caps, setCaps] = useState<Capabilities | null>(null);
  useEffect(() => { void detectCapabilities().then(setCaps); }, []);
  return caps;
}

/** Why Whisper small cannot use the GPU here (it then runs on the CPU, slower), or undefined when it can. */
export function noGpuReason(c: Capabilities | null): string | undefined {
  if (!c) return undefined;
  const cpu = t('Whisper small then runs on the CPU (WebAssembly), about 3× slower. Nothing ever runs on a remote service.');
  if (!c.secure) return `${t('WebGPU needs a secure (HTTPS) page.')} ${cpu}`;
  if (!c.webgpu) return `${t('WebGPU is not available in this browser.')} ${cpu}`;
  if (!c.fp16) return `${t('This GPU does not support WebGPU shader-f16.')} ${cpu}`;
  if (!c.gpuLimitsOk) return `${t('This GPU’s WebGPU buffer limits are too small for Whisper small FP16.')} ${cpu}`;
  return undefined;
}

export function ModelsPanel({ legacy }: { legacy: React.ReactNode }) {
  const caps = useCapabilities();
  return (
    <div className="flex max-h-[60vh] flex-col gap-2 overflow-y-auto pr-1" data-testid="model-list">
      <RecommendedBundle caps={caps} />
      <WhisperCard caps={caps} />
      <Small100Card badge={false} />
      <Diagnostics caps={caps} />
      <OfflinePanel />
      {legacy}
    </div>
  );
}

function RecommendedBundle({ caps }: { caps: Capabilities | null }) {
  const whisper = useModel(WHISPER_SMALL, true);
  const small = useModel(SMALL100, true);
  const [consent, setConsent] = useState(false);
  const [running, setRunning] = useState(false);
  const toast = useEditor((s) => s.toast);
  const noGpu = noGpuReason(caps);
  const states = [whisper, small];
  const sizes = RECOMMENDED.map((d, i) => states[i].manifest?.totalBytes ?? d.bytesHint);
  const combined = sizes[0] + sizes[1];
  const wanted = RECOMMENDED.map((d, i) => ({ d, st: states[i], size: sizes[i] }));
  const remaining = wanted.reduce((n, x) => n + (x.st.status === 'installed' ? 0 : Math.max(0, x.size - x.st.loaded)), 0);
  const allReady = wanted.length > 0 && wanted.every((x) => x.st.status === 'installed');
  const busy = running || states.some((s) => s.status === 'downloading' || s.status === 'verifying');
  const loaded = wanted.reduce((n, x) => n + (x.st.status === 'installed' ? x.size : x.st.loaded), 0);
  const total = wanted.reduce((n, x) => n + x.size, 0);

  const start = async () => {
    setConsent(false);
    setRunning(true);
    try {
      const est = await navigator.storage?.estimate?.().catch(() => undefined);
      if (est?.quota && est.quota - (est.usage ?? 0) < remaining * 1.05) throw new Error(t('Not enough storage: {0} needed, {1} available', formatBytes(remaining), formatBytes(est.quota - (est.usage ?? 0))));
      // One model at a time: at most three chunk downloads run at once.
      for (const d of RECOMMENDED) {
        const m = managerFor(d);
        if ((await m.refresh()).status === 'installed') continue;
        await m.download();
        if (m.state.status !== 'installed') return; // paused, cancelled or failed: the card shows why
      }
      toast(t('The recommended models are ready, also offline'), 'success');
    } catch (e) { toast(t('Download failed: {0}', (e as Error).message), 'error'); }
    finally { setRunning(false); }
  };

  return (
    <section className="rounded-md border border-accent/60 bg-accent/5 p-2.5" data-testid="bundle" data-ready={allReady}>
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="font-semibold">{t('Recommended configuration')}</span>
        <span className="text-[12px] text-muted">·</span>
        <span className="text-[12px]">{t('French-Chinese bilingual subtitles')}</span>
        <span className="ml-auto text-[11px] tabular-nums text-muted" data-testid="bundle-size">{exactSize(combined)}</span>
      </div>
      <ul className="mt-1.5 grid grid-cols-2 gap-2 text-[12px]">
        <li className="rounded border border-grid p-1.5" data-testid="bundle-whisper">
          <div className="flex items-center gap-1.5 font-medium"><Zap size={13} className="text-accent" />Whisper small<span className="ml-auto text-[11px] font-normal tabular-nums text-muted">{exactSize(sizes[0])}</span></div>
          <div className="text-[11px] text-muted">{noGpu ? t('Speech recognition on the CPU on this device (no WebGPU FP16).') : t('GPU-accelerated speech recognition.')}</div>
          <BundleState st={whisper.status} />
        </li>
        <li className="rounded border border-grid p-1.5" data-testid="bundle-small100">
          <div className="flex items-center gap-1.5 font-medium"><ShieldCheck size={13} className="text-accent" />SMaLL-100<span className="ml-auto text-[11px] font-normal tabular-nums text-muted">{exactSize(sizes[1])}</span></div>
          <div className="text-[11px] text-muted">{t('Direct translation running locally.')}</div>
          <BundleState st={small.status} />
        </li>
      </ul>
      <p className="mt-1.5 text-[11px] text-muted">{t('Runs entirely on your device: videos, audio and subtitles are never uploaded.')}</p>
      {noGpu && <p className="mt-1 text-[11px] text-warn" data-testid="bundle-no-gpu">{noGpu}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {allReady ? (
          <span className="flex items-center gap-1.5 text-[12px] text-accent" data-testid="bundle-ready"><CheckCircle2 size={14} />{t('Bundle ready · works offline')}</span>
        ) : (
          <button className="btn btn-primary" disabled={busy || !caps} onClick={() => setConsent(true)} data-testid="bundle-download">
            {busy ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}{t('Download recommended models')}
          </button>
        )}
        {!allReady && <span className="text-[11px] tabular-nums text-muted" data-testid="bundle-remaining">{t('Remaining download: {0}', exactSize(remaining))}</span>}
      </div>
      {busy && total > 0 && (
        <div className="mt-1.5" data-testid="bundle-progress">
          <div className="h-1.5 overflow-hidden rounded bg-input"><div className="h-full bg-accent" style={{ width: `${(loaded / total) * 100}%` }} /></div>
          <div className="mt-0.5 text-[11px] tabular-nums text-muted">{((loaded / total) * 100).toFixed(1)}% · {formatBytes(loaded)} / {formatBytes(total)}</div>
        </div>
      )}
      {consent && (
        <Modal open onClose={() => setConsent(false)} title={t('Download recommended models')} width="w-[500px]" testId="bundle-consent" footer={<>
          <button className="btn" onClick={() => setConsent(false)}>{t('Cancel')}</button>
          <button className="btn btn-primary" onClick={() => void start()} data-testid="bundle-consent-accept">{t('Download {0}', exactSize(remaining))}</button>
        </>}>
          <ConsentDetails rows={[
            ...wanted.map((x): [string, string] => [x.d.title, `${exactSize(x.size)} · ${x.d.backend}${x.st.status === 'installed' ? ` · ${t('already installed')}` : ''}`]),
            [t('Remaining download'), exactSize(remaining)],
            [t('Memory (approx.)'), t('about {0} MB while running', 1400)],
          ]} />
        </Modal>
      )}
    </section>
  );
}

function BundleState({ st }: { st: string }) {
  const text = st === 'installed' ? t('Installed') : st === 'downloading' ? t('Downloading…') : st === 'verifying' ? t('Verifying SHA-256…') : st === 'paused' ? t('Paused') : st === 'partial' ? t('Partly downloaded') : st === 'error' ? t('Error') : st === 'update-available' ? t('Update available') : t('Not installed');
  return <div className={`mt-0.5 text-[11px] ${st === 'installed' ? 'text-accent' : st === 'error' ? 'text-warn' : 'text-faint'}`}>{text}</div>;
}

function WhisperCard({ caps }: { caps: Capabilities | null }) {
  return (
    <ModelCard
      d={WHISPER_SMALL} tid="whisper"
      title={t('Whisper small · GPU speech recognition')}
      description={t('Speech to text for French, English and Chinese with timestamps. The encoder runs on the GPU (WebGPU, FP16), the decoder on the CPU (WebAssembly). Original weights onnx-community/whisper-small, served from this site.')}
      languages={t('French, English, Chinese · automatic detection')}
      runtime={t('Transformers.js 3.7.6 · ONNX Runtime Web · encoder WebGPU FP16 · decoder WebAssembly')}
      memoryMB={1400}
      note={noGpuReason(caps)}
      dispose={() => whisperProvider().release()}
      test={<GpuTest />}
    />
  );
}

/** Loads the model on the GPU and runs one real inference on two seconds of low noise. */
function GpuTest() {
  const caps = useCapabilities();
  const [out, setOut] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true); setOut(null);
    try {
      const p = whisperProvider();
      const mode = caps?.whisperGpu ? 'gpu' : 'cpu';
      const load = await p.initialize(mode);
      const audio = new Float32Array(32000);
      for (let i = 0; i < audio.length; i++) audio[i] = (Math.random() - 0.5) * 0.02;
      const r = await p.transcribe(audio, 0, 'fr', mode);
      setOut(t('Inference OK ({0}) · model load {1} s · 2 s of audio in {2} s', t(deviceLabel(r.device)), (load / 1000).toFixed(1), (r.ms / 1000).toFixed(2)) + (caps?.adapter && mode === 'gpu' ? ` · ${caps.adapter}` : ''));
    } catch (e) { setOut((e as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 rounded border border-grid p-2 text-[12px]" data-testid="whisper-test">
      <button className="btn !py-0.5" onClick={() => void run()} disabled={busy} data-testid="whisper-test-run">{busy ? <Loader2 size={13} className="animate-spin" /> : <Zap size={13} />}{t('Test the model')}</button>
      {out && <span className="text-[11px] text-muted" data-testid="whisper-test-output">{out}</span>}
    </div>
  );
}

function Diagnostics({ caps }: { caps: Capabilities | null }) {
  const [persisted, setPersisted] = useState<boolean | undefined>(caps?.persisted);
  useEffect(() => setPersisted(caps?.persisted), [caps]);
  const small = useModel(SMALL100);
  const whisper = useModel(WHISPER_SMALL);
  if (!caps) return null;
  const backend = small.backend ?? whisper.backend ?? (caps.opfs ? 'opfs' : 'idb');
  const rows: [string, string, boolean][] = [
    ['WebGPU', caps.webgpu ? `${t('Available')}${caps.adapter ? ` · ${caps.adapter}` : ''}` : t('Not available'), caps.webgpu],
    ['FP16 (shader-f16)', caps.fp16 ? t('Supported') : t('Not supported'), caps.fp16],
    [t('Speech recognition'), caps.whisperGpu ? t('GPU encoder (WebGPU FP16) + CPU decoder (WASM)') : t('CPU (WebAssembly)'), caps.whisperGpu],
    [t('Translation'), caps.wasm ? `CPU / WASM${caps.wasmSimd ? ' · SIMD' : ''}` : t('Not available'), caps.wasm],
    [t('Model storage'), backend === 'opfs' ? 'OPFS' : 'IndexedDB', caps.opfs || caps.indexedDb],
    [t('Network dependency'), t('None after installation'), true],
  ];
  return (
    <section className="rounded-md border border-grid p-2" data-testid="ai-diagnostics">
      <div className="mb-1 flex items-center gap-1.5 text-[12px] font-medium"><HardDrive size={13} className="text-muted" />{t('This device')}</div>
      <dl className="grid grid-cols-[150px_1fr] gap-x-2 gap-y-0.5 text-[11px]">
        {rows.map(([k, v, good]) => <div key={k} className="contents"><dt className="text-muted">{k}</dt><dd className={good ? '' : 'text-warn'} data-testid={`diag-${k.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}>{v}</dd></div>)}
        <dt className="text-muted">{t('Browser storage')}</dt>
        <dd>
          {caps.quota ? t('{0} of {1} used', formatBytes(caps.usage ?? 0), formatBytes(caps.quota)) : '—'}
          {' · '}{persisted ? t('persistent (not evicted automatically)') : t('may be evicted when the disk is full')}
          {!persisted && navigator.storage?.persist && <button className="ml-2 text-accent underline" onClick={() => void navigator.storage.persist().then(setPersisted)} data-testid="storage-persist">{t('Ask to keep the models')}</button>}
        </dd>
      </dl>
    </section>
  );
}

function OfflinePanel() {
  const [st, setSt] = useState<OfflineStatus | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [abort, setAbort] = useState<AbortController | null>(null);
  const toast = useEditor((s) => s.toast);
  const refresh = useCallback(() => { void offlineStatus().then(setSt); }, []);
  useEffect(refresh, [refresh]);
  const run = async () => {
    const a = new AbortController();
    setAbort(a);
    try {
      await downloadOfflineComponents((done, total) => setProgress({ done, total }), a.signal);
      toast(t('Offline editing components are ready'), 'success');
    } catch (e) { if ((e as Error).name !== 'AbortError') toast((e as Error).message, 'error'); }
    finally { setAbort(null); setProgress(null); refresh(); }
  };
  if (!st) return null;
  const yes = (b: boolean, ok: string, no: string) => <span className={b ? 'text-accent' : 'text-warn'}>{b ? ok : no}</span>;
  return (
    <section className="rounded-md border border-grid p-2" data-testid="offline-panel" data-ready={st.ready}>
      <div className="mb-1 flex items-center gap-1.5 text-[12px] font-medium">{st.ready ? <Wifi size={13} className="text-accent" /> : <WifiOff size={13} className="text-muted" />}{t('Offline use')}</div>
      <dl className="grid grid-cols-[150px_1fr] gap-x-2 gap-y-0.5 text-[11px]">
        <dt className="text-muted">{t('Application resources')}</dt><dd data-testid="offline-shell">{yes(st.serviceWorker && st.shell, t('Installed'), t('Not installed yet'))}</dd>
        <dt className="text-muted">{t('Subtitle fonts')}</dt><dd data-testid="offline-fonts">{yes(st.fonts.total > 0 && st.fonts.cached === st.fonts.total, t('Installed'), `${st.fonts.cached} / ${st.fonts.total}`)}</dd>
        <dt className="text-muted">Whisper small</dt><dd data-testid="offline-whisper">{yes(st.models[WHISPER_SMALL.id], t('Installed'), t('Not installed'))}</dd>
        <dt className="text-muted">SMaLL-100</dt><dd data-testid="offline-small100">{yes(st.models[SMALL100.id], t('Installed'), t('Not installed'))}</dd>
        <dt className="text-muted">{t('AI runtime files')}</dt><dd data-testid="offline-runtimes">{yes(st.runtimes.cached === st.runtimes.total, t('Installed'), `${st.runtimes.cached} / ${st.runtimes.total}`)}</dd>
        <dt className="text-muted">{t('Video export engine')}</dt><dd>{yes(st.webcodecs, t('Available'), t('Not available (no WebCodecs)'))}</dd>
        <dt className="text-muted">{t('Offline editing')}</dt><dd data-testid="offline-ready">{yes(st.ready, t('Ready'), t('Not ready'))}</dd>
      </dl>
      <div className="mt-1.5 flex items-center gap-2">
        {abort ? (
          <>
            <Loader2 size={13} className="animate-spin text-muted" />
            <span className="text-[11px] tabular-nums text-muted">{progress ? `${progress.done} / ${progress.total}` : '…'}</span>
            <button className="btn !py-0.5" onClick={() => abort.abort()}><X size={13} />{t('Cancel')}</button>
          </>
        ) : (st.fonts.cached < st.fonts.total || st.runtimes.cached < st.runtimes.total) && (
          <button className="btn !py-0.5" onClick={() => void run()} data-testid="offline-download"><Download size={13} />{t('Download offline editing components')}</button>
        )}
        {!st.serviceWorker && <span className="flex items-center gap-1 text-[11px] text-warn"><CircleAlert size={12} />{t('Reload the page once to install the application for offline use.')}</span>}
      </div>
    </section>
  );
}

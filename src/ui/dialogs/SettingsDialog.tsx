// Preferences, storage management, privacy statement and diagnostics (all values measured in this browser).
import { confirmDialog } from '../ConfirmDialog';
import { Fragment, useCallback, useEffect, useState } from 'react';
import { clearAllModels, modelStorageBytes } from '../../ai/modelStore';
import { capabilities, type Capabilities } from '../../engine/capabilities';
import { clearOpfsExports } from '../../engine/sinks';
import { LANGS, formatBytes, t } from '../../i18n';
import { db, storageEstimate } from '../../state/db';
import { THEMES, useEditor, type AutosaveIntervalMs } from '../../state/store';
import { Modal, Row, Select, SliderField, Toggle } from '../primitives';
import { perfMonitor } from '../../perf/monitor';
import { perfStore } from '../../perf/store';
import { exportPerformanceCsv, exportPerformanceJson } from '../../perf/exporter';
import type { OverlayMode, PerfSettings, RefreshIntervalMs, ShortcutPreset } from '../../perf/types';

export function SettingsDialog() {
  const open = useEditor((s) => s.dialog === 'settings');
  const prefs = useEditor((s) => s.prefs);
  const setPrefs = useEditor((s) => s.setPrefs);
  const close = () => useEditor.getState().setDialog(null);
  const [tab, setTab] = useState<'general' | 'storage' | 'privacy' | 'diagnostics' | 'shortcuts'>('general');
  const [storage, setStorage] = useState<{ usage: number; quota: number; persisted: boolean; models: number; projects: number } | null>(null);
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [perf, setPerf] = useState<PerfSettings>(() => perfStore.getSettings());
  useEffect(() => perfStore.subscribeSettings(setPerf), []);
  const refresh = useCallback(async () => {
    const est = await storageEstimate();
    setStorage({ ...est, models: await modelStorageBytes(), projects: (await db.listProjects()).length });
  }, []);
  useEffect(() => { if (open) { void refresh(); void capabilities().then(setCaps); } }, [open, refresh]);
  const toast = useEditor.getState().toast;
  const yes = (v: boolean | undefined) => <span className={v ? 'text-accent' : 'text-danger'}>{v ? t('yes') : t('no')}</span>;

  return (
    <Modal open={open} onClose={close} title={t('Settings')} width="w-[680px]" testId="settings-dialog">
      <div className="mb-3 flex gap-1 border-b border-grid">
        {(['general', 'storage', 'privacy', 'diagnostics', 'shortcuts'] as const).map((k) => (
          <button key={k} className={`-mb-px border-b-2 px-3 py-1.5 text-[13px] ${tab === k ? 'border-accent text-ink' : 'border-transparent text-muted hover:text-ink'}`} onClick={() => setTab(k)} data-testid={`settings-tab-${k}`}>
            {{ general: t('General'), storage: t('Storage'), privacy: t('Privacy'), diagnostics: t('Diagnostics'), shortcuts: t('Shortcuts') }[k]}
          </button>
        ))}
      </div>
      <div className="max-h-[60vh] overflow-y-auto pb-8">
        {tab === 'general' && <>
          <Row label={t('Appearance')}><Select value={prefs.theme} testId="settings-theme" onChange={(v) => setPrefs({ theme: v })} options={THEMES.map((th) => ({ value: th, label: { light: t('Light'), sunny: t('Sunny'), dark: t('Dark') }[th] }))} /></Row>
          <Row label={t('Language')}><Select value={prefs.lang} testId="settings-lang" onChange={(v) => setPrefs({ lang: v })} options={LANGS.map((l) => ({ value: l.id, label: l.label }))} /></Row>
          <Row label={t('Preview quality')}><Select value={prefs.previewQuality} onChange={(v) => setPrefs({ previewQuality: v })} options={[{ value: 'auto', label: t('Auto quality') }, { value: 'full', label: t('Full') }, { value: 'half', label: '1/2' }, { value: 'quarter', label: '1/4' }]} /></Row>
          <Row label={t('Renderer')} hint={t('Canvas 2D is slower and supports fewer effects; use it only if WebGL 2 misbehaves.')}>
            <Select value={prefs.compositor} onChange={(v) => setPrefs({ compositor: v })} options={[{ value: 'auto', label: t('WebGL 2 (recommended)') }, { value: 'canvas2d', label: 'Canvas 2D' }]} />
          </Row>
          <Row label={t('Auto-save')} hint={t('Automatically save edits in this browser\'s local storage.')}>
            <Toggle label={t('Enable auto-save')} checked={prefs.autosave} testId="settings-autosave" onChange={(v) => setPrefs({ autosave: v })} />
          </Row>
          {prefs.autosave && (
            <Row label={t('Auto-save delay')}>
              <Select<string> value={String(prefs.autosaveIntervalMs)} testId="settings-autosave-interval"
                onChange={(v) => setPrefs({ autosaveIntervalMs: Number(v) as AutosaveIntervalMs })}
                options={[
                  { value: '1500', label: t('1.5 s (instant)') },
                  { value: '5000', label: t('5 s') },
                  { value: '15000', label: t('15 s') },
                  { value: '30000', label: t('30 s') },
                ]} />
            </Row>
          )}
        </>}
        {tab === 'storage' && storage && <div className="flex flex-col gap-2 text-[13px]" data-testid="storage-panel">
          <p>{t('This site uses {0} of {1} available to it in this browser.', formatBytes(storage.usage), formatBytes(storage.quota))}</p>
          <p className="text-muted">{t('AI models: {0} · Saved projects: {1}', formatBytes(storage.models), storage.projects)}</p>
          <p className="text-muted">{storage.persisted ? t('Storage is persistent: the browser will not clear it automatically.') : t('Storage is "best effort": the browser may clear it when the disk is low.')}</p>
          <div className="flex flex-wrap gap-2">
            {!storage.persisted && <button className="btn" onClick={async () => { const ok = await navigator.storage?.persist?.(); toast(ok ? t('Persistent storage granted') : t('The browser declined persistent storage'), ok ? 'success' : 'info'); void refresh(); }}>{t('Request persistent storage')}</button>}
            <button className="btn" onClick={async () => { await clearOpfsExports(); toast(t('Temporary export files removed'), 'success'); void refresh(); }}>{t('Clear temporary export files')}</button>
            <button className="btn btn-danger" onClick={async () => {
              const ok = await confirmDialog({ title: t('Delete all downloaded AI models?'), note: t('Your projects and subtitles are not affected. The models can be downloaded again later.'), confirmLabel: t('Delete AI models') });
              if (ok) { await clearAllModels(); void refresh(); }
            }}>{t('Delete AI models')}</button>
          </div>
          <p className="mt-2 rounded-md border border-warn/40 bg-warn/10 p-2 text-[12px]">{t('Clearing this site\'s data in the browser settings deletes saved projects, file permissions and downloaded models. Your original media files on disk are never affected. Save important projects as .frzh files.')}</p>
        </div>}
        {tab === 'privacy' && <div className="flex flex-col gap-2 text-[13px]" data-testid="privacy-panel">
          <p>{t('Video Éditeur runs entirely in your browser.')}</p>
          <ul className="list-disc pl-5 text-muted">
            <li>{t('Videos, audio, images, subtitles and projects are opened from your disk and processed on this device. They are never uploaded.')}</li>
            <li>{t('Exports are encoded locally and written directly to your disk.')}</li>
            <li>{t('Transcription and translation run locally. The only network requests they cause are model downloads you start yourself, from huggingface.co, which contain no user data.')}</li>
            <li>{t('No account, no analytics, no tracking, no cookies.')}</li>
            <li>{t('Projects, preferences and model files are stored in this browser\'s site storage.')}</li>
          </ul>
        </div>}
        {tab === 'diagnostics' && <div className="flex flex-col gap-3 text-[12px]" data-testid="diagnostics-panel">
          <div className="rounded-md border border-grid bg-panel2/50 p-3" data-testid="perf-settings-section">
            <div className="mb-2 flex items-center justify-between">
              <span className="section-title">{t('Performance Monitor')}</span>
              <div className="flex items-center gap-1.5">
                <button className="btn !px-2 !py-0.5 text-[11px]" onClick={() => perfStore.resetPosition()}>{t('Reset position')}</button>
                <button className="btn !px-2 !py-0.5 text-[11px]" onClick={() => perfMonitor.resetStats()}>{t('Reset statistics')}</button>
                <button className="btn !px-2 !py-0.5 text-[11px]" onClick={() => exportPerformanceJson(caps)} data-testid="settings-export-perf-json">{t('Export JSON')}</button>
                <button className="btn !px-2 !py-0.5 text-[11px]" onClick={() => exportPerformanceCsv()}>{t('Export CSV')}</button>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-x-6 gap-y-1">
              <Toggle label={t('Enable real-time performance monitor')} checked={perf.enabled} onChange={(v) => perfStore.updateSettings({ enabled: v })} testId="perf-setting-enabled" />
              <Toggle label={t('Show floating overlay')} checked={perf.visible} onChange={(v) => perfStore.updateSettings({ visible: v })} testId="perf-setting-visible" />
            </div>
            <div className="mt-2 grid grid-cols-2 gap-x-6 gap-y-1">
              <Row label={t('Display mode')}>
                <Select<OverlayMode> value={perf.mode} testId="perf-setting-mode" onChange={(v) => perfStore.updateSettings({ mode: v })} options={[
                  { value: 'micro', label: t('FPS only') },
                  { value: 'compact', label: t('Compact mode') },
                  { value: 'detailed', label: t('Detailed mode') },
                  { value: 'graph', label: t('Graph mode') },
                ]} />
              </Row>
              <Row label={t('Refresh rate')}>
                <Select<string> value={String(perf.refreshMs)} onChange={(v) => perfStore.updateSettings({ refreshMs: Number(v) as RefreshIntervalMs })} options={[
                  { value: '250', label: '250 ms' },
                  { value: '500', label: '500 ms' },
                  { value: '1000', label: '1000 ms' },
                  { value: '2000', label: '2000 ms' },
                ]} />
              </Row>
              <Row label={t('Overlay opacity')}>
                <SliderField value={perf.opacity} min={0.35} max={0.98} step={0.05} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => perfStore.updateSettings({ opacity: v })} />
              </Row>
              <Row label={t('Toggle shortcut')}>
                <Select<ShortcutPreset> value={perf.shortcut} onChange={(v) => perfStore.updateSettings({ shortcut: v })} options={[
                  { value: 'Mod+Shift+P', label: '⌘/Ctrl + Shift + P' },
                  { value: 'Alt+Shift+P', label: 'Alt + Shift + P' },
                ]} />
              </Row>
            </div>
            <div className="mt-2 grid grid-cols-3 gap-x-4 gap-y-1 border-t border-grid pt-2">
              <Toggle label={t('Show FPS')} checked={perf.showFps} onChange={(v) => perfStore.updateSettings({ showFps: v })} />
              <Toggle label={t('Show memory')} checked={perf.showMemory} onChange={(v) => perfStore.updateSettings({ showMemory: v })} />
              <Toggle label={t('Show GPU')} checked={perf.showGpu} onChange={(v) => perfStore.updateSettings({ showGpu: v })} />
              <Toggle label={t('Show AI')} checked={perf.showAi} onChange={(v) => perfStore.updateSettings({ showAi: v })} />
              <Toggle label={t('Show export metrics')} checked={perf.showExport} onChange={(v) => perfStore.updateSettings({ showExport: v })} />
              <Toggle label={t('Show real-time graphs')} checked={perf.showGraphs} onChange={(v) => perfStore.updateSettings({ showGraphs: v })} />
              <Toggle label={t('Show performance warnings')} checked={perf.showWarnings} onChange={(v) => perfStore.updateSettings({ showWarnings: v })} />
            </div>
          </div>
          {caps && <div className="grid grid-cols-2 gap-x-6 gap-y-0.5 text-[12px]">
          <span className="text-muted">WebCodecs</span>{yes(caps.webCodecs)}
          <span className="text-muted">WebGL 2</span>{yes(caps.webgl2)}
          <span className="text-muted">WebGPU</span><span>{yes(caps.webgpu)} {caps.webgpuAdapter}</span>
          <span className="text-muted">OffscreenCanvas</span>{yes(caps.offscreenCanvas)}
          <span className="text-muted">{t('File System Access (save to disk)')}</span>{yes(caps.fileSystemAccess)}
          <span className="text-muted">OPFS</span>{yes(caps.opfs)}
          <span className="text-muted">{t('Cross-origin isolated (threads)')}</span>{yes(caps.crossOriginIsolated)}
          <span className="text-muted">WASM SIMD</span>{yes(caps.wasmSimd)}
          <span className="text-muted">Service worker</span>{yes(caps.serviceWorker)}
          <span className="text-muted">{t('CPU threads')}</span><span>{caps.hardwareConcurrency}</span>
          <span className="text-muted">{t('Device memory (browser hint)')}</span><span>{caps.deviceMemory ? `${caps.deviceMemory} GB` : t('not reported')}</span>
          <span className="col-span-2 mt-2 text-muted">{t('Encoders (isConfigSupported)')}</span>
          {caps.encode.map((e) => <Fragment key={e.codec}><span className="text-muted">{e.codec}</span>{yes(e.ok)}</Fragment>)}
          <span className="col-span-2 mt-2 text-muted">{t('Decoders (1080p)')}</span>
          {caps.decode.map((e) => <Fragment key={e.codec}><span className="text-muted">{e.codec}</span>{yes(e.ok)}</Fragment>)}
          <span className="col-span-2 mt-2 select-all break-all text-faint">{navigator.userAgent}</span>
          </div>}
        </div>}
        {tab === 'shortcuts' && <div className="grid grid-cols-[160px_1fr] gap-y-1 text-[13px]">
          {[
            ['Space', t('Play / pause')], ['← / →', t('Previous / next frame')], ['⇧ ← / ⇧ →', t('Back / forward 1 second')], ['Home / End', t('Go to start / end')],
            ['S', t('Split at playhead')], ['⌫ / Delete', t('Delete selection (ripple)')], ['I / O', t('Set in / out point')],
            ['⌘/Ctrl Z', t('Undo')], ['⌘/Ctrl ⇧ Z', t('Redo')], ['⌘/Ctrl C / V', t('Copy / paste clips or subtitles')], ['⌘/Ctrl D', t('Duplicate')],
            ['⌘/Ctrl S', t('Save')], ['⌘/Ctrl E', t('Export')], ['⌘/Ctrl I', t('Import media')], ['+ / −', t('Zoom timeline (⌘/Ctrl + wheel)')],
            ['⌘/Ctrl ⇧ P', t('Toggle Performance Monitor')],
          ].map(([k, v]) => <Fragment key={k}><span className="kbd w-fit">{k}</span><span>{v}</span></Fragment>)}
          <p className="col-span-2 mt-2 text-[12px] text-muted">{t('Shortcuts are ignored while typing in a text field.')}</p>
        </div>}
      </div>
    </Modal>
  );
}

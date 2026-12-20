// Editor shell: toolbar, media panel | preview | inspector, timeline, status bar. Panels are resizable and
// collapsible; sizes persist in preferences.
import { ConfirmDialogHost } from './ConfirmDialog';
import * as Tooltip from '@radix-ui/react-tooltip';
import { PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, X } from 'lucide-react';
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { setLanguage, t } from '../i18n';
import { autosaveController, importFiles, loadStoredProject } from '../state/actions';
import { db } from '../state/db';
import { isDirty, useEditor } from '../state/store';
import { useDialogTriggers } from './dialogs/dialogTriggers';
import { Inspector } from './Inspector';
import { MediaPanel } from './MediaPanel';
import { Preview } from './Preview';
import { IconButton } from './primitives';
import { handleShortcut } from './shortcuts';
import { Timeline } from './timeline/Timeline';
import { Toolbar } from './Toolbar';
import { UpdatePrompt } from './UpdatePrompt';
import { PerformanceStatusButton } from './perf/PerformanceStatusButton';
import { perfStore } from '../perf/store';

const ExportDialog = lazy(() => import('./dialogs/ExportDialog').then((m) => ({ default: m.ExportDialog })));
const AiDialog = lazy(() => import('./dialogs/AiDialog').then((m) => ({ default: m.AiDialog })));
const SettingsDialog = lazy(() => import('./dialogs/SettingsDialog').then((m) => ({ default: m.SettingsDialog })));
const ProjectsDialog = lazy(() => import('./dialogs/ProjectsDialog').then((m) => ({ default: m.ProjectsDialog })));
const SubtitleTools = lazy(() => import('./dialogs/SubtitleTools').then((m) => ({ default: m.SubtitleTools })));
const PerformanceOverlay = lazy(() => import('./perf/PerformanceOverlay').then((m) => ({ default: m.PerformanceOverlay })));

function Splitter({ axis, onDrag }: { axis: 'x' | 'y'; onDrag: (delta: number) => void }) {
  const last = useRef(0);
  return (
    <div role="separator" aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
      className={`${axis === 'x' ? 'w-1 cursor-col-resize' : 'h-1 cursor-row-resize'} shrink-0 bg-grid/60 transition-colors hover:bg-accent/60`}
      onPointerDown={(e) => {
        last.current = axis === 'x' ? e.clientX : e.clientY;
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        const move = (ev: PointerEvent) => { const v = axis === 'x' ? ev.clientX : ev.clientY; onDrag(v - last.current); last.current = v; };
        const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      }} />
  );
}

function Panel({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="flex h-full min-h-0 flex-col bg-panel">
      <header className="flex h-8 shrink-0 items-center gap-1 border-b border-grid px-2"><span className="section-title flex-1">{title}</span>{actions}</header>
      <div className="min-h-0 flex-1">{children}</div>
    </section>
  );
}

function Toasts() {
  const toasts = useEditor((s) => s.toasts);
  const dismiss = useEditor((s) => s.dismissToast);
  return (
    <div className="pointer-events-none fixed bottom-10 right-4 z-50 flex w-96 flex-col gap-2" aria-live="polite">
      {toasts.map((x) => (
        <div key={x.id} role={x.kind === 'error' ? 'alert' : 'status'} data-testid={`toast-${x.kind}`}
          className={`pointer-events-auto flex items-start gap-2 rounded-md border px-3 py-2 text-[13px] shadow-lg ${x.kind === 'error' ? 'border-danger/60 bg-(--ve-toast-error)' : x.kind === 'success' ? 'border-accent/50 bg-(--ve-toast-success)' : 'border-grid bg-panel2'}`}>
          <span className="flex-1 whitespace-pre-wrap break-words">{x.text}</span>
          {x.action && <button className="btn !py-0" onClick={() => { x.action!.run(); dismiss(x.id); }}>{x.action.label}</button>}
          <button aria-label={t('Dismiss')} onClick={() => dismiss(x.id)} className="text-muted hover:text-ink"><X size={14} /></button>
        </div>
      ))}
    </div>
  );
}

function StatusBar() {
  const project = useEditor((s) => s.project);
  const media = useEditor((s) => s.media);
  const selection = useEditor((s) => s.selection);
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const a = () => setOnline(true), b = () => setOnline(false);
    window.addEventListener('online', a); window.addEventListener('offline', b);
    return () => { window.removeEventListener('online', a); window.removeEventListener('offline', b); };
  }, []);
  const offline = media.filter((m) => m.status === 'offline' || m.status === 'permission').length;
  return (
    <footer className="flex h-6 shrink-0 items-center gap-4 border-t border-grid bg-panel px-3 text-[11px] text-muted" data-testid="status-bar">
      <span>{t('{0} clips · {1} subtitles · {2} media', (project.videoClips?.length ?? 0) + (project.videoLayers?.length ?? 0), project.cues.length, media.length)}</span>
      {selection.ids.length > 0 && <span>{t('{0} selected', selection.ids.length)}</span>}
      {offline > 0 && <span className="text-warn">{t('{0} media offline', offline)}</span>}
      <span className="flex-1" />
      <span title={t('All processing happens on this device')}>🔒 {t('Local only — nothing is uploaded')}</span>
      <span className={online ? '' : 'text-warn'}>{online ? t('Online') : t('Offline')}</span>
      <PerformanceStatusButton />
    </footer>
  );
}

export function App() {
  const prefs = useEditor((s) => s.prefs);
  const setPrefs = useEditor((s) => s.setPrefs);
  const dialog = useEditor((s) => s.dialog);
  const subtitleTool = useDialogTriggers((s) => s.subtitleTool);
  const [perfVisible, setPerfVisible] = useState(() => perfStore.getSettings().visible);
  useEffect(() => perfStore.subscribeSettings((s) => setPerfVisible(s.visible)), []);
  const [, setLangTick] = useState(0);
  const [booted, setBooted] = useState(false);

  useEffect(() => { setLanguage(prefs.lang); setLangTick((n) => n + 1); }, [prefs.lang]);

  // Restore the last project (metadata only; files are reopened through stored handles when permitted).
  useEffect(() => {
    void (async () => {
      try { const last = await db.getKv<string>('lastProject'); if (last) await loadStoredProject(last); } catch (e) { console.warn('restore failed', e); }
      setBooted(true);
    })();
  }, []);

  // Autosave with debounce + max-wait guarantee (to this browser's IndexedDB).
  const revision = useEditor((s) => s.revision);
  useEffect(() => {
    if (!booted) return;
    if (!prefs.autosave) {
      autosaveController.cancel();
      return;
    }
    if (isDirty(useEditor.getState())) {
      autosaveController.schedule(prefs.autosaveIntervalMs);
    }
  }, [revision, booted, prefs.autosave, prefs.autosaveIntervalMs]);

  useEffect(() => {
    const flushIfNeeded = () => {
      const s = useEditor.getState();
      if (s.prefs.autosave && isDirty(s)) void autosaveController.flush();
    };
    const key = (e: KeyboardEvent) => handleShortcut(e);
    const onVisibility = () => { if (document.hidden) flushIfNeeded(); };
    const onPageHide = () => flushIfNeeded();
    const unload = (e: BeforeUnloadEvent) => {
      const s = useEditor.getState();
      if (isDirty(s) || s.saveStatus === 'saving' || s.saveStatus === 'error') {
        if (s.prefs.autosave) void autosaveController.flush();
        e.preventDefault();
      }
    };
    const drop = (e: DragEvent) => { if (e.dataTransfer?.files.length && !e.defaultPrevented) { e.preventDefault(); void importFiles([...e.dataTransfer.files]); } };
    const over = (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); };
    window.addEventListener('keydown', key);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', unload);
    window.addEventListener('drop', drop);
    window.addEventListener('dragover', over);
    return () => {
      window.removeEventListener('keydown', key);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', unload);
      window.removeEventListener('drop', drop);
      window.removeEventListener('dragover', over);
    };
  }, []);

  const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
  const left = prefs.collapsed.media ? 0 : prefs.leftWidth;
  const right = prefs.collapsed.inspector ? 0 : prefs.rightWidth;
  const toggle = (id: 'media' | 'inspector') => setPrefs({ collapsed: { ...prefs.collapsed, [id]: !prefs.collapsed[id] } });

  return (
    <Tooltip.Provider delayDuration={400}>
      <div className="flex h-full flex-col bg-window text-ink" data-testid="app" data-lang={prefs.lang}>
        <Toolbar />
        {typeof VideoDecoder === 'undefined' && (
          <div role="alert" data-testid="no-webcodecs" className="border-b border-danger/40 bg-danger/15 px-3 py-1.5 text-[12px]">
            {t('This browser does not support WebCodecs, so videos cannot be decoded or exported. Use a recent Chrome, Edge, Safari or Firefox.')}
          </div>
        )}
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1">
            {left > 0 ? <>
              <div style={{ width: left }} className="min-w-0 shrink-0">
                <Panel title={t('Media')} actions={<IconButton label={t('Hide media panel')} onClick={() => toggle('media')}><PanelLeftClose size={14} /></IconButton>}><MediaPanel /></Panel>
              </div>
              <Splitter axis="x" onDrag={(d) => setPrefs({ leftWidth: clamp(useEditor.getState().prefs.leftWidth + d, 200, 520) })} />
            </> : (
              <div className="flex shrink-0 flex-col items-center border-r border-grid bg-panel px-0.5 py-1">
                <IconButton label={t('Show media panel')} onClick={() => toggle('media')}><PanelLeftOpen size={14} /></IconButton>
              </div>
            )}
            <div className="flex min-w-0 flex-1 flex-col">
              <div className="min-h-0 flex-1"><Preview /></div>
            </div>
            {right > 0 ? <>
              <Splitter axis="x" onDrag={(d) => setPrefs({ rightWidth: clamp(useEditor.getState().prefs.rightWidth - d, 240, 560) })} />
              <div style={{ width: right }} className="min-w-0 shrink-0">
                <Panel title={t('Inspector')} actions={<IconButton label={t('Hide inspector')} onClick={() => toggle('inspector')}><PanelRightClose size={14} /></IconButton>}><Inspector /></Panel>
              </div>
            </> : (
              <div className="flex shrink-0 flex-col items-center border-l border-grid bg-panel px-0.5 py-1">
                <IconButton label={t('Show inspector')} onClick={() => toggle('inspector')}><PanelRightOpen size={14} /></IconButton>
              </div>
            )}
          </div>
          <Splitter axis="y" onDrag={(d) => setPrefs({ timelineHeight: clamp(useEditor.getState().prefs.timelineHeight - d, 140, Math.max(160, window.innerHeight - 260)) })} />
          <div style={{ height: prefs.timelineHeight }} className="shrink-0 bg-tl"><Timeline /></div>
        </div>
        <StatusBar />
        <Toasts />
        <ConfirmDialogHost />
        <Suspense fallback={null}>
          {dialog === 'export' && <ExportDialog />}
          {dialog === 'ai' && <AiDialog />}
          {dialog === 'settings' && <SettingsDialog />}
          {dialog === 'projects' && <ProjectsDialog />}
          {subtitleTool !== null && <SubtitleTools />}
        </Suspense>
        <UpdatePrompt />
        {perfVisible && <Suspense fallback={null}><PerformanceOverlay /></Suspense>}
      </div>
    </Tooltip.Provider>
  );
}

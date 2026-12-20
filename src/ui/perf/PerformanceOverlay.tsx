// Real-Time Performance Monitor Floating HUD Overlay (V2).
// Independent UI layer: never part of project state, undo/redo, or video export canvas.
// Supports Ultra-Compact (FPS-only), Compact, Detailed (Sections A–F), and Graph modes,
// drag + edge snap + viewport clamp, resize, collapse, minimize, pin, opacity, click-through with safe unlock,
// leak baseline capture/comparison, local sanitized report export, and fullscreen preview portal.
import {
  Activity,
  AlertTriangle,
  BarChart2,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Eye,
  EyeOff,
  Gauge,
  Minimize2,
  Maximize2,
  Pause,
  Pin,
  PinOff,
  Play,
  RotateCcw,
  ShieldAlert,
  Sliders,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { capabilities, type Capabilities } from '../../engine/capabilities';
import { formatBytes, t } from '../../i18n';
import { buildSummaryText, exportPerformanceCsv, exportPerformanceJson } from '../../perf/exporter';
import { perfMonitor } from '../../perf/monitor';
import { perfStore } from '../../perf/store';
import type {
  HealthLevel,
  MetricAccuracy,
  OverlayMode,
  PerfSettings,
  PerfSnapshot,
  TimeWindowSec,
} from '../../perf/types';

import { PerformanceGraphs } from './PerformanceGraphs';

const SNAP_PX = 12;
const MARGIN_PX = 8;

const MODE_DEFAULT_WIDTH: Record<OverlayMode, number> = {
  micro: 178,
  compact: 228,
  detailed: 320,
  graph: 332,
};

const HEALTH_DOT: Record<HealthLevel, string> = {
  good: 'bg-[#34d399]',
  warn: 'bg-[#fbbf24]',
  critical: 'bg-[#f87171]',
  idle: 'bg-[#94a3b8]',
  paused: 'bg-[#60a5fa]',
};

const HEALTH_TEXT: Record<HealthLevel, string> = {
  good: 'text-[#34d399]',
  warn: 'text-[#fbbf24]',
  critical: 'text-[#f87171]',
  idle: 'text-[#94a3b8]',
  paused: 'text-[#60a5fa]',
};

function accuracyBadge(acc: MetricAccuracy): string {
  if (acc === 'measured') return t('Measured');
  if (acc === 'estimated') return t('Estimated');
  return t('Unavailable');
}

function fmtMb(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes)) return 'N/A';
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

function fmtSignedMb(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes)) return 'N/A';
  const mb = bytes / 1048576;
  return `${mb >= 0 ? '+' : ''}${mb.toFixed(1)} MB`;
}

function fmtMs(v: number | null, dec = 2): string {
  if (v === null || !Number.isFinite(v)) return 'N/A';
  return `${v.toFixed(dec)} ms`;
}

function defaultPosition(width: number): { x: number; y: number } {
  // Default to the top-right corner of the preview area (or viewport fallback)
  const preview = typeof document !== 'undefined' ? document.querySelector('[data-testid="preview"]') : null;
  if (preview) {
    const r = preview.getBoundingClientRect();
    if (r.width > 120 && r.height > 80) {
      return {
        x: Math.max(MARGIN_PX, Math.round(r.right - width - 12)),
        y: Math.max(MARGIN_PX, Math.round(r.top + 10)),
      };
    }
  }
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  return { x: Math.max(MARGIN_PX, vw - width - 16), y: 54 };
}

function clampPos(x: number, y: number, w: number, h: number): { x: number; y: number } {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  return {
    x: Math.max(MARGIN_PX, Math.min(Math.max(MARGIN_PX, vw - w - MARGIN_PX), x)),
    y: Math.max(MARGIN_PX, Math.min(Math.max(MARGIN_PX, vh - Math.min(h, 64) - MARGIN_PX), y)),
  };
}

function snapPos(x: number, y: number, w: number, h: number): { x: number; y: number } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let sx = x;
  let sy = y;
  if (Math.abs(x - MARGIN_PX) < SNAP_PX) sx = MARGIN_PX;
  if (Math.abs(vw - MARGIN_PX - (x + w)) < SNAP_PX) sx = vw - MARGIN_PX - w;
  if (Math.abs(y - MARGIN_PX) < SNAP_PX) sy = MARGIN_PX;
  if (Math.abs(vh - MARGIN_PX - (y + h)) < SNAP_PX) sy = vh - MARGIN_PX - h;
  return clampPos(sx, sy, w, h);
}

function MetricRow({
  label,
  value,
  accuracy = 'measured',
  tip,
  tone,
}: {
  label: string;
  value: string;
  accuracy?: MetricAccuracy;
  tip?: string;
  tone?: HealthLevel;
}) {
  const title = tip ? `${label}: ${value} — ${tip} [${accuracyBadge(accuracy)}]` : `${label}: ${value} [${accuracyBadge(accuracy)}]`;
  return (
    <div className="flex items-baseline justify-between gap-2 py-[1.5px] text-[11px] leading-tight" title={title}>
      <span className="shrink-0 text-[#9aa5b6]">{label}</span>
      <span className={`min-w-0 truncate text-right font-mono tabular-nums ${tone ? HEALTH_TEXT[tone] : 'text-[#edf2f9]'}`}>
        {value}
      </span>
    </div>
  );
}

function CollapsibleSection({
  title,
  defaultOpen = true,
  forceOpen,
  badge,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  forceOpen?: boolean;
  badge?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  useEffect(() => {
    if (forceOpen) setOpen(true);
  }, [forceOpen]);
  return (
    <div className="border-t border-white/10 pt-1.5">
      <button
        type="button"
        className="flex w-full items-center gap-1 text-left text-[10px] font-semibold uppercase tracking-wider text-[#9aa5b6] hover:text-white"
        onClick={() => setOpen((v) => !v)}
      >
        {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
        <span className="flex-1">{title}</span>
        {badge && <span className="font-mono text-[9.5px] font-normal normal-case text-[#7b8799]">{badge}</span>}
      </button>
      {open && <div className="mt-1">{children}</div>}
    </div>
  );
}

function statusPillLabel(snap: PerfSnapshot): { text: string; tone: HealthLevel } {
  if (snap.pausedMonitoring) return { text: t('FROZEN'), tone: 'paused' };
  const st = snap.rendering.status;
  if (st === 'idle') return { text: 'IDLE', tone: 'idle' };
  if (st === 'paused') return { text: 'PAUSED', tone: 'paused' };
  if (st === 'scrubbing') return { text: 'SCRUB', tone: 'good' };
  if (st === 'hidden') return { text: 'BG', tone: 'idle' };
  return { text: 'LIVE', tone: snap.health.overall };
}

export function PerformanceOverlay() {
  const [settings, setSettings] = useState<PerfSettings>(() => perfStore.getSettings());
  const [snapshot, setSnapshot] = useState<PerfSnapshot | null>(() => perfStore.getSnapshot());
  const [copied, setCopied] = useState(false);
  const [showControls, setShowControls] = useState(false);
  const [fullscreenEl, setFullscreenEl] = useState<Element | null>(null);
  const capsRef = useRef<Capabilities | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => perfStore.subscribeSettings(setSettings), []);
  useEffect(() => {
    if (!settings.visible) return;
    setSnapshot(perfStore.getSnapshot() ?? perfMonitor.buildSnapshot());
    return perfStore.subscribeSnapshot(setSnapshot);
  }, [settings.visible]);

  useEffect(() => {
    if (!settings.visible) return;
    void capabilities().then((c) => { capsRef.current = c; });
  }, [settings.visible]);

  // Keep overlay visible when preview enters fullscreen mode.
  useEffect(() => {
    const onFs = () => setFullscreenEl(document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  // Re-clamp on viewport resize so the window can never escape visible bounds.
  useEffect(() => {
    if (!settings.visible) return;
    const onResize = () => {
      const s = perfStore.getSettings();
      if (!s.position) return;
      const w = boxRef.current?.offsetWidth ?? MODE_DEFAULT_WIDTH[s.mode];
      const h = boxRef.current?.offsetHeight ?? 200;
      const clamped = clampPos(s.position.x, s.position.y, w, h);
      if (clamped.x !== s.position.x || clamped.y !== s.position.y) {
        perfStore.updateSettings({ position: clamped });
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [settings.visible]);

  if (!settings.visible || !snapshot) return null;

  const width = settings.minimized
    ? 170
    : settings.size?.w && settings.mode !== 'micro'
      ? Math.max(200, Math.min(460, settings.size.w))
      : MODE_DEFAULT_WIDTH[settings.mode];

  const pos = settings.position ?? defaultPosition(width);
  const clamped = clampPos(pos.x, pos.y, width, boxRef.current?.offsetHeight ?? 220);

  const onDragStart = (e: React.PointerEvent) => {
    if (settings.pinned || settings.clickThrough) return;
    if ((e.target as HTMLElement).closest('button, input, select')) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const originX = clamped.x;
    const originY = clamped.y;
    const el = boxRef.current;
    const w = el?.offsetWidth ?? width;
    const h = el?.offsetHeight ?? 200;
    const move = (ev: PointerEvent) => {
      const next = clampPos(originX + (ev.clientX - startX), originY + (ev.clientY - startY), w, h);
      if (el) {
        el.style.left = `${next.x}px`;
        el.style.top = `${next.y}px`;
      }
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      const snapped = snapPos(originX + (ev.clientX - startX), originY + (ev.clientY - startY), w, h);
      perfStore.updateSettings({ position: snapped });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const onResizeStart = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = width;
    const move = (ev: PointerEvent) => {
      const w = Math.max(200, Math.min(460, Math.round(startW + (ev.clientX - startX))));
      if (boxRef.current) boxRef.current.style.width = `${w}px`;
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      const w = Math.max(200, Math.min(460, Math.round(startW + (ev.clientX - startX))));
      perfStore.updateSettings({ size: { w, h: settings.size?.h ?? 0 } });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const r = snapshot.rendering;
  const m = snapshot.memory;
  const w = snapshot.workers;
  const ai = snapshot.ai;
  const ex = snapshot.export;
  const st = snapshot.storage;
  const pill = statusPillLabel(snapshot);

  const memoryDisplay = m.jsHeapUsedBytes !== null
    ? `${(m.jsHeapUsedBytes / 1048576).toFixed(0)} MB`
    : `${(m.estimatedGpuBytes / 1048576).toFixed(0)} MB*`;

  const qualityLabel = r.previewQuality === 'auto'
    ? `Auto ${r.previewScalePct}%`
    : r.previewQuality === 'full'
      ? 'Full 100%'
      : r.previewQuality === 'half'
        ? '1/2 (50%)'
        : '1/4 (25%)';

  const aiShort = ai.state === 'idle'
    ? t('Idle')
    : ai.state === 'loading'
      ? `${t('Loading')} ${ai.whisperLoadProgressPct ?? 0}%`
      : ai.state === 'transcribing'
        ? `Whisper ${ai.whisperRealtimeFactor ? `${ai.whisperRealtimeFactor.toFixed(1)}×` : '…'}`
        : ai.state === 'translating'
          ? `SMaLL100 ${ai.translationSentencesPerSec ? `${ai.translationSentencesPerSec.toFixed(1)}/s` : '…'}`
          : t('Error');

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(buildSummaryText());
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard unavailable
    }
  };

  const bgStyle = {
    left: clamped.x,
    top: clamped.y,
    width,
    backgroundColor: `rgba(14, 17, 24, ${settings.opacity})`,
  };

  const content = (
    <>
      <div
        ref={boxRef}
        data-testid="perf-overlay"
        data-mode={settings.mode}
        style={bgStyle}
        className={`fixed z-[60] select-none rounded-xl border border-white/14 text-[#edf2f9] shadow-[0_10px_28px_rgba(0,0,0,0.48)] ${settings.clickThrough ? 'pointer-events-none' : 'pointer-events-auto'}`}
      >
        {/* Header / drag handle */}
        <div
          onPointerDown={onDragStart}
          className={`flex items-center gap-1.5 border-b border-white/10 px-2.5 py-1.5 ${settings.pinned ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'}`}
        >
          <span className={`h-2 w-2 shrink-0 rounded-full ${HEALTH_DOT[pill.tone]}`} aria-hidden="true" />
          <span className="text-[10px] font-bold tracking-[0.08em] text-[#d6dfec]">
            {settings.mode === 'micro' || settings.minimized ? 'FPS' : 'PERFORMANCE'}
          </span>
          <span className={`rounded px-1 py-[1px] font-mono text-[9.5px] font-semibold ${HEALTH_TEXT[pill.tone]} bg-white/8`} data-testid="perf-status-badge">
            {pill.text}
          </span>
          <span className="flex-1" />
          {!settings.minimized && settings.mode !== 'micro' && (
            <>
              <button
                type="button"
                title={settings.pinned ? t('Unpin position') : t('Pin position')}
                className={`rounded p-0.5 hover:bg-white/10 ${settings.pinned ? 'text-[#53e3ce]' : 'text-[#8e99ab]'}`}
                onClick={() => perfStore.updateSettings({ pinned: !settings.pinned })}
              >
                {settings.pinned ? <Pin size={11} /> : <PinOff size={11} />}
              </button>
              <button
                type="button"
                title={t('Opacity and display options')}
                className={`rounded p-0.5 hover:bg-white/10 ${showControls ? 'text-[#53e3ce]' : 'text-[#8e99ab]'}`}
                onClick={() => setShowControls((v) => !v)}
              >
                <Sliders size={11} />
              </button>
              <button
                type="button"
                title={t('Enable click-through mode')}
                className="rounded p-0.5 text-[#8e99ab] hover:bg-white/10 hover:text-white"
                onClick={() => perfStore.updateSettings({ clickThrough: true })}
              >
                <EyeOff size={11} />
              </button>
            </>
          )}
          <button
            type="button"
            title={settings.minimized ? t('Restore') : t('Minimize')}
            className="rounded p-0.5 text-[#8e99ab] hover:bg-white/10 hover:text-white"
            onClick={() => perfStore.updateSettings({ minimized: !settings.minimized })}
          >
            {settings.minimized ? <Maximize2 size={11} /> : <Minimize2 size={11} />}
          </button>
          <button
            type="button"
            title={t('Close')}
            data-testid="perf-close"
            className="rounded p-0.5 text-[#8e99ab] hover:bg-white/10 hover:text-[#f87171]"
            onClick={() => perfStore.updateSettings({ visible: false })}
          >
            <X size={11} />
          </button>
        </div>

        {/* Minimized / Ultra-Compact (Micro FPS) mode */}
        {(settings.minimized || settings.mode === 'micro') ? (
          <div className="flex items-center justify-between px-2.5 py-1.5 font-mono text-[12px] tabular-nums">
            <span className={HEALTH_TEXT[snapshot.health.fps]}>
              {r.status === 'playing' ? `${r.contentFps.toFixed(2)} / ${r.targetFps}` : pill.text}
            </span>
            <span className="text-[10px] text-[#9aa5b6]">{r.frameTimeMs.toFixed(1)} ms</span>
            {settings.mode === 'micro' && !settings.minimized && (
              <button
                type="button"
                title={t('Compact mode')}
                className="ml-1 rounded bg-white/8 px-1 py-0.5 text-[9.5px] text-[#cbd5e1] hover:bg-white/16"
                onClick={() => perfStore.updateSettings({ mode: 'compact' })}
              >
                +
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Mode Switcher Bar */}
            <div className="flex items-center gap-1 border-b border-white/10 px-2 py-1 text-[10px]">
              {([
                ['micro', 'FPS'],
                ['compact', t('Compact')],
                ['detailed', t('Detailed')],
                ['graph', t('Graphs')],
              ] as const).map(([modeId, label]) => (
                <button
                  key={modeId}
                  type="button"
                  data-testid={`perf-mode-${modeId}`}
                  onClick={() => perfStore.updateSettings({ mode: modeId, collapsed: false })}
                  className={`flex-1 rounded px-1.5 py-0.5 font-medium transition-colors ${
                    settings.mode === modeId
                      ? 'bg-[#08776f] text-white'
                      : 'text-[#9aa5b6] hover:bg-white/8 hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
              <button
                type="button"
                title={settings.collapsed ? t('Expand') : t('Collapse')}
                className="rounded px-1 py-0.5 text-[#9aa5b6] hover:bg-white/8 hover:text-white"
                onClick={() => perfStore.updateSettings({ collapsed: !settings.collapsed })}
              >
                {settings.collapsed ? <ChevronRight size={11} /> : <ChevronDown size={11} />}
              </button>
            </div>

            {/* Inline Quick Controls (Opacity & Refresh) */}
            {showControls && !settings.collapsed && (
              <div className="border-b border-white/10 bg-black/25 px-2.5 py-1.5 text-[10px]">
                <div className="flex items-center gap-2">
                  <span className="w-16 text-[#9aa5b6]">{t('Opacity')}</span>
                  <input
                    type="range"
                    min={0.35}
                    max={0.98}
                    step={0.05}
                    value={settings.opacity}
                    onChange={(e) => perfStore.updateSettings({ opacity: Number(e.target.value) })}
                    className="flex-1"
                  />
                  <span className="w-8 text-right font-mono tabular-nums">{Math.round(settings.opacity * 100)}%</span>
                </div>
                <div className="mt-1 flex items-center gap-1">
                  <span className="w-16 text-[#9aa5b6]">{t('Refresh')}</span>
                  {([250, 500, 1000, 2000] as const).map((ms) => (
                    <button
                      key={ms}
                      type="button"
                      onClick={() => perfStore.updateSettings({ refreshMs: ms })}
                      className={`rounded px-1.5 py-0.5 font-mono ${settings.refreshMs === ms ? 'bg-[#08776f] text-white' : 'bg-white/8 text-[#9aa5b6] hover:text-white'}`}
                    >
                      {ms < 1000 ? `${ms}ms` : `${ms / 1000}s`}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Main Body */}
            {!settings.collapsed && (
              <div className="max-h-[68vh] overflow-y-auto px-2.5 py-2">
                {/* COMPACT MODE */}
                {settings.mode === 'compact' && (
                  <div className="flex flex-col gap-0.5" data-testid="perf-compact-body">
                    {settings.showFps && (
                      <>
                        <MetricRow
                          label="FPS"
                          value={r.status === 'playing' ? `${r.contentFps.toFixed(2)} / ${r.targetFps}` : `${pill.text} (${r.targetFps})`}
                          tone={snapshot.health.fps}
                          tip={t('Content presentation FPS vs target video FPS (UI RAF: {0} fps)', r.uiFps.toFixed(0))}
                        />
                        <MetricRow
                          label={t('Frame Time')}
                          value={`${r.frameTimeMs.toFixed(2)} ms`}
                          tone={snapshot.health.frameTime}
                          tip={t('P95: {0} ms · Budget: {1} ms', r.frameTimeP95.toFixed(2), r.frameBudgetMs.toFixed(2))}
                        />
                        <MetricRow
                          label={t('Dropped')}
                          value={`${r.droppedPct.toFixed(2)}%`}
                          tone={snapshot.health.dropped}
                          tip={t('{0} dropped of {1} frames', r.droppedFrames, r.totalPresentedFrames)}
                        />
                      </>
                    )}
                    {settings.showGpu && (
                      <MetricRow label={t('Renderer')} value={r.renderer} accuracy="measured" />
                    )}
                    {settings.showMemory && (
                      <MetricRow
                        label={t('Memory')}
                        value={memoryDisplay}
                        accuracy={m.jsHeapUsedBytes !== null ? 'measured' : 'estimated'}
                        tone={snapshot.health.memory}
                        tip={t('JS Heap (Measured). Est. GPU: {0}', fmtMb(m.estimatedGpuBytes))}
                      />
                    )}
                    <MetricRow label={t('Preview')} value={r.previewResolution ?? '—'} />
                    <MetricRow label={t('Quality')} value={qualityLabel} />
                    {settings.showAi && (
                      <MetricRow label="AI" value={aiShort} />
                    )}
                    {settings.showExport && ex.active && (
                      <MetricRow label={t('Export')} value={`${ex.encodeFps.toFixed(1)} fps · ${ex.exportSpeedX.toFixed(2)}×`} tone="good" />
                    )}
                  </div>
                )}

                {/* DETAILED MODE (Sections A–F + Insights + Leak Detection) */}
                {settings.mode === 'detailed' && (
                  <div className="flex flex-col gap-2" data-testid="perf-detailed-body">
                    {/* SECTION A — Rendering */}
                    <CollapsibleSection title={t('Rendering')} badge={r.renderer} defaultOpen>
                      <MetricRow label={t('Renderer')} value={r.renderer} />
                      <MetricRow label={t('GPU Adapter')} value={r.gpuAdapter ?? 'N/A'} accuracy={r.gpuAdapter ? 'measured' : 'unavailable'} />
                      <MetricRow label={t('Source Resolution')} value={r.sourceResolution ?? 'N/A'} accuracy={r.sourceResolution ? 'measured' : 'unavailable'} />
                      <MetricRow label={t('Project Resolution')} value={r.projectResolution ?? 'N/A'} accuracy={r.projectResolution ? 'measured' : 'unavailable'} />
                      <MetricRow label={t('Preview Resolution')} value={r.previewResolution ?? 'N/A'} />
                      <MetricRow label="DPR" value={`${r.dpr.toFixed(2)}×`} />
                      <MetricRow label={t('Preview Quality')} value={qualityLabel} />
                      <MetricRow label={t('Target FPS')} value={`${r.targetFps} fps`} />
                      <MetricRow label={t('Actual Content FPS')} value={r.status === 'playing' ? `${r.contentFps.toFixed(2)} fps` : pill.text} tone={snapshot.health.fps} />
                      <MetricRow label={t('UI FPS')} value={`${r.uiFps.toFixed(1)} fps${r.displayRefreshRate ? ` (${r.displayRefreshRate}Hz)` : ''}`} />
                      <MetricRow label={t('Frame Time')} value={fmtMs(r.frameTimeMs)} tone={snapshot.health.frameTime} />
                      <MetricRow label="P50 / P95 / P99" value={`${r.frameTimeP50.toFixed(1)} / ${r.frameTimeP95.toFixed(1)} / ${r.frameTimeP99.toFixed(1)} ms`} />
                      <MetricRow label={t('Decode Time')} value={fmtMs(r.decodeTimeMs)} />
                      <MetricRow label={t('CPU Submit Time')} value={fmtMs(r.cpuSubmitTimeMs)} />
                      <MetricRow
                        label={t('GPU Composite Time')}
                        value={r.gpuCompositeTimeMs !== null ? fmtMs(r.gpuCompositeTimeMs) : 'N/A'}
                        accuracy={r.gpuCompositeTimeMs !== null ? 'measured' : 'unavailable'}
                        tip={r.gpuTimerSupported ? 'EXT_disjoint_timer_query_webgl2' : t('WebGL timer query unavailable; see CPU Submit Time')}
                      />
                      <MetricRow label={t('Dropped Frames')} value={`${r.droppedFrames} (${r.droppedPct.toFixed(2)}%)`} tone={snapshot.health.dropped} />
                      <MetricRow label={t('Seek Latency')} value={r.seekLatencyMs !== null ? `${r.seekLatencyMs.toFixed(0)} ms (P95 ${r.seekLatencyP95?.toFixed(0) ?? '—'})` : 'N/A'} accuracy={r.seekLatencyMs !== null ? 'measured' : 'unavailable'} />
                      <MetricRow label={t('Tracks / Effects')} value={`${r.activeVideoTracks} / ${r.activeEffects}`} />
                      <MetricRow label={t('Passes / Draw Calls')} value={`${r.renderPassCount} / ${r.drawCalls}`} />
                    </CollapsibleSection>

                    {/* SECTION B — Memory */}
                    {settings.showMemory && (
                      <CollapsibleSection title={t('Memory')} badge={`${m.budgetUtilizationPct.toFixed(0)}%`} defaultOpen>
                        <MetricRow label={t('JS Heap Used')} value={fmtMb(m.jsHeapUsedBytes)} accuracy={m.jsHeapAccuracy} />
                        <MetricRow label={t('JS Heap Limit')} value={fmtMb(m.jsHeapLimitBytes)} accuracy={m.jsHeapAccuracy} />
                        <MetricRow
                          label={t('Est. GPU Memory')}
                          value={fmtMb(m.estimatedGpuBytes)}
                          accuracy="estimated"
                          tip={m.unifiedMemoryNote ? t('Estimated from live textures/buffers. Unified memory overlaps with system RAM; do not sum with JS Heap.') : t('Estimated from live WebGL textures and buffers.')}
                        />
                        <MetricRow label="VideoFrames" value={`${m.videoFrames.live} (+${m.videoFrames.created}/-${m.videoFrames.released})`} />
                        <MetricRow label="ImageBitmaps" value={`${m.imageBitmaps.live} (+${m.imageBitmaps.created}/-${m.imageBitmaps.released})`} />
                        <MetricRow label={t('Textures / FBO / Canvas')} value={`${m.textures.live} / ${m.framebuffers.live} / ${m.canvases.live}`} />
                        <MetricRow label={t('Frame / Thumb Cache')} value={`${fmtMb(m.frameCacheBytes)} / ${fmtMb(m.thumbnailCacheBytes)}`} accuracy="estimated" />
                        <MetricRow label={t('Audio / Wave Cache')} value={`${fmtMb(m.audioCacheBytes)} / ${fmtMb(m.waveformCacheBytes)}`} accuracy="estimated" />
                        <MetricRow label={t('WASM / AI Model Est.')} value={`${fmtMb(m.wasmMemoryBytes)} / ${fmtMb(m.aiModelMemoryEstimateBytes)}`} accuracy="estimated" />
                        <MetricRow label={t('Memory Budget')} value={`${fmtMb(m.trackedTotalBytes)} / ${fmtMb(m.memoryBudgetBytes)}`} accuracy="estimated" tone={snapshot.health.memory} />
                        <MetricRow label={t('Cache Evictions')} value={String(m.cacheEvictionCount)} />
                        {m.unifiedMemoryNote && (
                          <p className="mt-1 text-[9.5px] leading-snug text-[#7c8798]">
                            {t('Apple Silicon unified memory: GPU estimate and JS Heap are reported separately and not summed.')}
                          </p>
                        )}
                      </CollapsibleSection>
                    )}

                    {/* SECTION C — Workers & Tasks */}
                    <CollapsibleSection title={t('Workers & Tasks')} badge={`${w.activeWorkers}`} defaultOpen={false}>
                      <MetricRow label={t('Active Workers')} value={`${w.activeWorkers} (AI:${w.aiWorkers} Exp:${w.exportWorkers} An:${w.analysisWorkers})`} />
                      <MetricRow label={t('Pending / Queue Decode')} value={`${w.pendingDecodeRequests} / ${w.decoderQueueSize}`} />
                      <MetricRow label={t('Encoder Queue Size')} value={String(w.encoderQueueSize)} />
                      <MetricRow label={t('Pending / Cancelled Seek')} value={`${w.pendingSeekRequests} / ${w.cancelledRequests}`} />
                      <MetricRow label={t('Long Tasks (1m / total)')} value={`${w.mainThreadLongTasksLastMin} / ${w.mainThreadLongTasks}`} />
                      <MetricRow label={t('Main Thread Busy Est.')} value={`${w.mainThreadBusyPctEstimate.toFixed(1)}%`} accuracy="estimated" />
                      <MetricRow label={t('Event Loop Lag')} value={`${w.eventLoopLagMs.toFixed(1)} ms`} />
                      <MetricRow label={t('Scheduler Mode')} value={w.schedulerMode} />
                    </CollapsibleSection>

                    {/* SECTION D — AI Engine */}
                    {settings.showAi && (
                      <CollapsibleSection title={t('AI Engine')} badge={aiShort} defaultOpen={ai.state !== 'idle'} forceOpen={ai.state !== 'idle'}>
                        <MetricRow label={t('Whisper Model')} value={ai.whisperModel} />
                        <MetricRow label={t('Whisper Backend')} value={`${ai.whisperBackend} (${ai.whisperPrecision})`} />
                        <MetricRow label={t('Whisper Status')} value={ai.whisperLoadProgressPct !== null ? `${ai.whisperStatus} ${ai.whisperLoadProgressPct}%` : ai.whisperStatus} />
                        <MetricRow label={t('Whisper Inference / RTF')} value={ai.whisperInferenceMs !== null ? `${(ai.whisperInferenceMs / 1000).toFixed(2)}s (${ai.whisperRealtimeFactor?.toFixed(2) ?? '—'}×)` : 'N/A'} accuracy={ai.whisperInferenceMs !== null ? 'measured' : 'unavailable'} />
                        <MetricRow label={t('Audio Processed')} value={`${ai.audioProcessedSec.toFixed(1)} s`} />
                        <MetricRow label={t('SMaLL-100 Model')} value={ai.small100Model} />
                        <MetricRow label={t('Translation Backend')} value={`${ai.translationBackend} · SIMD:${ai.wasmSimd ? 'on' : 'off'} · T:${ai.wasmThreads}`} />
                        <MetricRow label={t('Translation Speed')} value={ai.translationSpeedMsPerCue !== null ? `${ai.translationSpeedMsPerCue.toFixed(0)} ms/cue (${ai.translationSentencesPerSec?.toFixed(1) ?? '—'}/s)` : 'N/A'} accuracy={ai.translationSpeedMsPerCue !== null ? 'measured' : 'unavailable'} />
                        <MetricRow label={t('Translation Tokens/s')} value={ai.translationTokensPerSec !== null ? `${ai.translationTokensPerSec.toFixed(1)} tok/s` : 'N/A'} accuracy={ai.translationTokensPerSec !== null ? 'estimated' : 'unavailable'} />
                        <MetricRow label={t('Pending / Cache Hits')} value={`${ai.pendingTranslationTasks} / ${ai.translationCacheHits}`} />
                        <MetricRow label={t('Model Cache / GPU Lost')} value={`${ai.modelCacheStatus} / ${ai.gpuDeviceLost ? t('yes') : t('no')}`} />
                      </CollapsibleSection>
                    )}

                    {/* SECTION E — Export (shown only when exporting) */}
                    {settings.showExport && ex.active && (
                      <CollapsibleSection title={t('Export')} badge={`${ex.encodeFps.toFixed(1)} fps`} defaultOpen forceOpen>
                        <MetricRow label={t('Encoder Type')} value={ex.encoderType} />
                        <MetricRow label={t('HW Preference')} value={ex.hardwareAcceleration} />
                        <MetricRow label={t('Codec / Output')} value={`${ex.codec} · ${ex.outputResolution} @ ${ex.outputFps}fps`} />
                        <MetricRow label={t('Encode FPS / Speed')} value={`${ex.encodeFps.toFixed(1)} fps (${ex.exportSpeedX.toFixed(2)}×)`} tone="good" />
                        <MetricRow label={t('Encode Queue')} value={String(ex.encodeQueueSize)} />
                        <MetricRow label={t('Frames Done / Left')} value={`${ex.framesProcessed} / ${ex.framesRemaining}`} />
                        <MetricRow label={t('Elapsed / ETA')} value={`${(ex.elapsedMs / 1000).toFixed(1)}s / ${ex.etaMs !== null ? `${(ex.etaMs / 1000).toFixed(1)}s` : '—'}`} />
                        <MetricRow label={t('Written / Est. Mem')} value={`${formatBytes(ex.bytesWritten)} / ${fmtMb(ex.exportMemoryEstimateBytes)}`} />
                      </CollapsibleSection>
                    )}

                    {/* SECTION F — Storage */}
                    <CollapsibleSection title={t('Storage')} badge={st.originUsageBytes !== null ? formatBytes(st.originUsageBytes) : 'N/A'} defaultOpen={false}>
                      <MetricRow label="IndexedDB" value={st.indexedDbBytes !== null ? formatBytes(st.indexedDbBytes) : 'N/A'} accuracy={st.indexedDbBytes !== null ? 'measured' : 'unavailable'} />
                      <MetricRow label="OPFS" value={st.opfsBytes !== null ? formatBytes(st.opfsBytes) : 'N/A'} accuracy={st.opfsBytes !== null ? 'measured' : 'unavailable'} />
                      <MetricRow label="Cache Storage" value={st.cacheStorageBytes !== null ? formatBytes(st.cacheStorageBytes) : 'N/A'} accuracy={st.cacheStorageBytes !== null ? 'measured' : 'unavailable'} />
                      <MetricRow label={t('Origin Usage / Quota')} value={st.originUsageBytes !== null && st.storageQuotaBytes !== null ? `${formatBytes(st.originUsageBytes)} / ${formatBytes(st.storageQuotaBytes)}` : 'N/A'} />
                      <MetricRow label={t('Model Cache')} value={st.modelCacheBytes !== null ? formatBytes(st.modelCacheBytes) : 'N/A'} accuracy={st.modelCacheBytes !== null ? 'measured' : 'unavailable'} />
                      <MetricRow label={t('Available Storage')} value={st.availableBytes !== null ? formatBytes(st.availableBytes) : 'N/A'} accuracy={st.availableBytes !== null ? 'estimated' : 'unavailable'} />
                      <MetricRow label={t('Offline Ready')} value={st.offlineAvailable ? t('yes') : t('no')} />
                    </CollapsibleSection>

                    {/* Leak Detection & Baseline */}
                    <CollapsibleSection
                      title={t('Leak Detection')}
                      badge={snapshot.leaks.status}
                      defaultOpen={snapshot.leaks.status === 'suspected'}
                    >
                      <div className="mb-1.5 flex items-center gap-1">
                        <button
                          type="button"
                          className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] hover:bg-white/18"
                          onClick={() => perfMonitor.captureBaseline()}
                        >
                          {t('Capture Baseline')}
                        </button>
                        {snapshot.leaks.baselineCapturedAt && (
                          <button
                            type="button"
                            className="rounded bg-white/8 px-1.5 py-0.5 text-[10px] text-[#9aa5b6] hover:bg-white/16 hover:text-white"
                            onClick={() => perfMonitor.clearBaseline()}
                          >
                            {t('Clear')}
                          </button>
                        )}
                      </div>
                      {snapshot.leaks.baselineDelta && (
                        <div className="rounded bg-white/5 px-1.5 py-1 text-[10px]">
                          <MetricRow label={t('Δ JS Heap')} value={fmtSignedMb(snapshot.leaks.baselineDelta.jsHeapBytes)} accuracy={m.jsHeapAccuracy} />
                          <MetricRow label={t('Δ Est. GPU')} value={fmtSignedMb(snapshot.leaks.baselineDelta.estimatedGpuBytes)} accuracy="estimated" />
                          <MetricRow label={t('Δ Frames / Tex / Bmp')} value={`${snapshot.leaks.baselineDelta.videoFrames} / ${snapshot.leaks.baselineDelta.textures} / ${snapshot.leaks.baselineDelta.imageBitmaps}`} />
                        </div>
                      )}
                      {snapshot.leaks.suspects.length > 0 && (
                        <div className="mt-1 rounded border border-[#f87171]/40 bg-[#f87171]/10 p-1.5 text-[10px] text-[#fca5a5]">
                          {snapshot.leaks.suspects.map((s) => (
                            <div key={s.resource} className="flex items-center gap-1">
                              <ShieldAlert size={11} />
                              <span>{s.resource}: {s.live} (↑{s.consecutiveGrowth}×)</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </CollapsibleSection>
                  </div>
                )}

                {/* GRAPH MODE */}
                {settings.mode === 'graph' && settings.showGraphs && (
                  <div className="flex flex-col gap-2" data-testid="perf-graph-body">
                    <div className="flex items-center justify-between text-[10px]">
                      <span className="text-[#9aa5b6]">{t('Time Window')}</span>
                      <div className="flex gap-1">
                        {([30, 60, 120, 300] as TimeWindowSec[]).map((sec) => (
                          <button
                            key={sec}
                            type="button"
                            data-testid={`perf-window-${sec}`}
                            onClick={() => perfStore.updateSettings({ timeWindowSec: sec })}
                            className={`rounded px-1.5 py-0.5 font-mono ${settings.timeWindowSec === sec ? 'bg-[#08776f] text-white' : 'bg-white/8 text-[#9aa5b6] hover:text-white'}`}
                          >
                            {sec}s
                          </button>
                        ))}
                      </div>
                    </div>
                    <PerformanceGraphs snapshot={snapshot} windowSec={settings.timeWindowSec} />
                  </div>
                )}

                {/* SMART PERFORMANCE INSIGHTS (Compact + Detailed) */}
                {settings.showWarnings && snapshot.insights.length > 0 && settings.mode !== 'graph' && (
                  <div className="mt-2 border-t border-white/10 pt-1.5" data-testid="perf-insights">
                    <div className="mb-1 text-[9.5px] font-semibold uppercase tracking-wider text-[#8e99ab]">
                      {t('Performance Insights')}
                    </div>
                    <div className="flex flex-col gap-1">
                      {snapshot.insights.slice(0, settings.mode === 'compact' ? 2 : 5).map((ins) => (
                        <div
                          key={ins.id}
                          className={`flex items-start gap-1.5 rounded px-1.5 py-1 text-[10px] leading-snug ${
                            ins.severity === 'confirmed'
                              ? 'bg-[#f87171]/15 text-[#fecaca]'
                              : ins.severity === 'potential'
                                ? 'bg-[#fbbf24]/12 text-[#fde68a]'
                                : 'bg-[#34d399]/10 text-[#a7f3d0]'
                          }`}
                        >
                          {ins.severity === 'ok' ? (
                            <CheckCircle2 size={11} className="mt-0.5 shrink-0" />
                          ) : (
                            <AlertTriangle size={11} className="mt-0.5 shrink-0" />
                          )}
                          <span className="flex-1">{t(ins.messageKey, ...(ins.args ?? []))}</span>
                          {ins.metricValue && <span className="shrink-0 font-mono tabular-nums opacity-85">{ins.metricValue}</span>}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Footer Action Strip */}
            {!settings.collapsed && (
              <div className="flex items-center gap-1 border-t border-white/10 px-2 py-1 text-[10px] text-[#9aa5b6]">
                <button
                  type="button"
                  title={snapshot.pausedMonitoring ? t('Resume monitoring') : t('Pause monitoring')}
                  className="flex items-center gap-0.5 rounded px-1 py-0.5 hover:bg-white/10 hover:text-white"
                  onClick={() => perfMonitor.setPausedMonitoring(!snapshot.pausedMonitoring)}
                >
                  {snapshot.pausedMonitoring ? <Play size={10} /> : <Pause size={10} />}
                </button>
                <button
                  type="button"
                  title={t('Reset statistics')}
                  className="flex items-center gap-0.5 rounded px-1 py-0.5 hover:bg-white/10 hover:text-white"
                  onClick={() => perfMonitor.resetStats()}
                >
                  <RotateCcw size={10} />
                </button>
                <button
                  type="button"
                  title={t('Copy summary')}
                  className="flex items-center gap-0.5 rounded px-1 py-0.5 hover:bg-white/10 hover:text-white"
                  onClick={() => void handleCopy()}
                >
                  <Copy size={10} />
                  <span>{copied ? t('Copied') : ''}</span>
                </button>
                <span className="flex-1" />
                <button
                  type="button"
                  title={t('Export JSON')}
                  data-testid="perf-export-json"
                  className="flex items-center gap-0.5 rounded bg-white/8 px-1.5 py-0.5 font-mono text-[9.5px] text-[#d6dfec] hover:bg-white/16"
                  onClick={() => exportPerformanceJson(capsRef.current)}
                >
                  <Download size={9} />JSON
                </button>
                <button
                  type="button"
                  title={t('Export CSV')}
                  data-testid="perf-export-csv"
                  className="flex items-center gap-0.5 rounded bg-white/8 px-1.5 py-0.5 font-mono text-[9.5px] text-[#d6dfec] hover:bg-white/16"
                  onClick={() => exportPerformanceCsv()}
                >
                  <BarChart2 size={9} />CSV
                </button>
                {/* Resize handle */}
                <span
                  role="separator"
                  title={t('Drag to resize width')}
                  onPointerDown={onResizeStart}
                  className="ml-0.5 inline-block h-3 w-2 cursor-ew-resize rounded-sm bg-white/15 hover:bg-[#53e3ce]"
                />
              </div>
            )}
          </>
        )}
      </div>

      {/* Reliable Click-Through Recovery Pill (always clickable when click-through is enabled) */}
      {settings.clickThrough && (
        <button
          type="button"
          data-testid="perf-unlock-clickthrough"
          style={{ left: clamped.x, top: Math.max(4, clamped.y - 26) }}
          onClick={() => perfStore.updateSettings({ clickThrough: false })}
          className="pointer-events-auto fixed z-[65] flex items-center gap-1 rounded-full border border-[#53e3ce]/60 bg-[#0d121a]/95 px-2.5 py-0.5 text-[10px] font-medium text-[#53e3ce] shadow-md hover:bg-[#14202b]"
        >
          <Eye size={11} />
          <span>{t('Unlock monitor')}</span>
        </button>
      )}
    </>
  );

  // Portal into fullscreen element when preview is fullscreen; otherwise render at body level.
  if (fullscreenEl) return createPortal(content, fullscreenEl);
  return content;
}

/** Small status-bar toggle button matching the editor's SVG icon language. */
export function PerformanceStatusButton() {
  const [settings, setSettings] = useState<PerfSettings>(() => perfStore.getSettings());
  const [overall, setOverall] = useState<HealthLevel>('idle');

  useEffect(() => perfStore.subscribeSettings(setSettings), []);
  useEffect(() => {
    if (!settings.enabled && !settings.visible) {
      setOverall('idle');
      return;
    }
    return perfStore.subscribeSnapshot((s) => setOverall(s.health.overall));
  }, [settings.enabled, settings.visible]);

  const active = settings.visible;
  return (
    <button
      type="button"
      data-testid="perf-toggle-btn"
      onClick={() => perfStore.toggleOverlay()}
      title={`${t('Performance Monitor')} (${settings.shortcut === 'Mod+Shift+P' ? (navigator.platform?.includes('Mac') ? '⌘⇧P' : 'Ctrl+Shift+P') : 'Alt+Shift+P'})`}
      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition-colors hover:bg-panel2 ${active ? 'text-accent' : 'text-muted hover:text-ink'}`}
    >
      <Activity size={12} />
      {active && <span className={`h-1.5 w-1.5 rounded-full ${HEALTH_DOT[overall]}`} />}
      <Gauge size={11} className="hidden" />
    </button>
  );
}

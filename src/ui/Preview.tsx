// Preview: the shared renderer on a canvas, subtitle boxes that can be moved and resized like in the native
// app, and the transport bar.
import { Pause, Play, SkipBack, SkipForward, Subtitles, Volume2, VolumeX, SplitSquareHorizontal, Maximize } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { resizedFontSize, resizedTextBox } from '../core/geometry';
import { applyStyleForCue, styleFor } from '../core/project';
import type { Project, SubtitleStyle, VideoClip } from '../core/types';
import { PreviewPlayer, type PreviewQuality } from '../engine/player';
import { projectSize } from '../engine/scene';
import { fontRequests, type CueBox } from '../engine/subtitleRenderer';
import { ensureFonts } from '../engine/fonts';
import { formatTime, t } from '../i18n';
import { resolverFor, useEditor, mediaForPath } from '../state/store';
import { currentPlayheadMs, emitPlayhead, playerRef, previewProject, step, subscribePlayhead, togglePlay } from './playerBridge';
import { IconButton, Select } from './primitives';
import { EditTools } from './Toolbar';

/** The project with every colour effect neutralized (for the before/after comparison). */
function withoutGrades(p: Project): Project {
  const strip = (c: VideoClip): VideoClip => ({ ...c, look: undefined, effects: { brightness: 0, contrast: 1, saturation: 1, fadeIn: c.effects.fadeIn, fadeOut: c.effects.fadeOut } });
  return { ...p, videoClips: p.videoClips?.map(strip), videoLayers: p.videoLayers?.map((l) => ({ ...l, clip: strip(l.clip) })) };
}

export function Preview() {
  const project = useEditor((s) => s.project);
  const projectId = useEditor((s) => s.projectId);
  const media = useEditor((s) => s.media);
  const luts = useEditor((s) => s.luts);
  const quality = useEditor((s) => s.prefs.previewQuality);
  const compositor = useEditor((s) => s.prefs.compositor);
  const playing = useEditor((s) => s.playing);
  const selection = useEditor((s) => s.selection);
  const setPrefs = useEditor((s) => s.setPrefs);
  const canvasRef = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLDivElement>(null);
  const timeTextRef = useRef<HTMLSpanElement>(null);
  const [area, setArea] = useState({ width: 640, height: 360 });
  const [frame, setFrame] = useState<{ cueBoxes: CueBox[]; width: number; height: number; missing: string[]; renderMs: number }>({ cueBoxes: [], width: 1, height: 1, missing: [], renderMs: 0 });
  const [muted, setMuted] = useState(false);
  const [showSubs, setShowSubs] = useState(true);
  const [compare, setCompare] = useState(false);
  const [backend, setBackend] = useState('');

  // Direct DOM timecode updates at 60 Hz without re-rendering React Preview component.
  useEffect(() => {
    if (timeTextRef.current) timeTextRef.current.textContent = formatTime(currentPlayheadMs());
    return subscribePlayhead((ms) => {
      if (timeTextRef.current) timeTextRef.current.textContent = formatTime(ms);
    });
  }, []);

  const output = useMemo(() => projectSize(project, (path) => {
    const m = mediaForPath(media, path);
    return m?.info?.width && m.info.height ? { width: m.info.width, height: m.info.height } : undefined;
  }), [project, media]);

  // Create the player once per canvas (and when the compositor preference changes).
  useEffect(() => {
    const host = canvasRef.current;
    if (!host) return;
    // A fresh canvas per player: a canvas keeps its first context type forever (and a disposed WebGL context
    // cannot be reused), so remounts and renderer switches always start from a new element.
    const canvas = document.createElement('canvas');
    canvas.className = 'h-full w-full bg-black';
    canvas.dataset.testid = 'preview-canvas';
    host.appendChild(canvas);
    const s = useEditor.getState();
    let lastMissingKey = '';
    const player = new PreviewPlayer(canvas, resolverFor(s.media, s.luts), {
      time: (ms) => useEditor.getState().setPlayhead(ms),
      playheadTick: (ms) => emitPlayhead(ms),
      playing: (v) => useEditor.getState().setPlaying(v),
      frame: (f) => {
        const missingKey = f.missing.join('|');
        // While playing, skip React setState unless missing-media warning changes (subtitle boxes are hidden while playing).
        if (player.isPlaying && missingKey === lastMissingKey) return;
        lastMissingKey = missingKey;
        setFrame(f);
      },
      audioErrors: (errors) => console.warn('audio', errors),
    }, compositor);
    playerRef.current = player;
    setBackend(player.backend.backend);
    player.setProject(s.project);
    player.seek(s.playhead);
    return () => { player.dispose(); canvas.remove(); if (playerRef.current === player) playerRef.current = null; };
  }, [compositor]);

  const prevProjectIdRef = useRef(projectId);
  useEffect(() => {
    if (prevProjectIdRef.current === projectId) return;
    prevProjectIdRef.current = projectId;
    playerRef.current?.pause();
    playerRef.current?.seek(0);
    if (!playerRef.current) emitPlayhead(0);
  }, [projectId]);

  useEffect(() => { playerRef.current?.setResolver(resolverFor(media, luts)); }, [media, luts]);
  useEffect(() => {
    const p = compare ? withoutGrades(project) : project;
    void ensureFonts(fontRequests(project)).then(() => playerRef.current?.invalidate());
    playerRef.current?.setProject(p);
  }, [project, compare]);
  useEffect(() => { playerRef.current?.setOutputSize(output.width, output.height); }, [output]);
  useEffect(() => { playerRef.current?.setQuality(quality); }, [quality]);
  useEffect(() => { playerRef.current?.setVolume(muted ? 0 : 1); }, [muted]);
  useEffect(() => { if (playerRef.current) { playerRef.current.showSubtitles = showSubs; playerRef.current.invalidate(); } }, [showSubs]);

  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setArea({ width: el.clientWidth, height: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Fit the picture in the area.
  const scale = Math.min(area.width / output.width, area.height / output.height);
  const cssW = Math.max(1, Math.floor(output.width * scale)), cssH = Math.max(1, Math.floor(output.height * scale));
  useEffect(() => { playerRef.current?.setDisplaySize(cssW, cssH); }, [cssW, cssH]);
  const k = cssW / frame.width; // render px → CSS px

  const missingNames = [...new Set(frame.missing)].map((p) => p.split(/[\\/]/).pop());

  return (
    <div className="flex h-full min-h-0 flex-col bg-window" data-testid="preview">
      <div ref={areaRef} className="relative min-h-0 flex-1 overflow-hidden">
        <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" style={{ width: cssW, height: cssH }}>
          <div ref={canvasRef} className="h-full w-full" onClick={() => useEditor.getState().select({ kind: 'none', ids: [] })} />
          {!playing && showSubs && frame.cueBoxes.map((box) => (
            <SubtitleBox key={box.id} box={box} k={k} renderW={frame.width} renderH={frame.height} selected={selection.kind === 'cue' && selection.ids.includes(box.id)} />
          ))}
          {compare && <div className="absolute left-2 top-2 rounded bg-black/70 px-2 py-0.5 text-[11px]">{t('Before (no color grading)')}</div>}
        </div>
        {project.duration === 0 && (
          <div className="absolute inset-0 flex items-center justify-center bg-panel2 text-center text-muted" data-testid="preview-empty">
            <div><p className="text-[15px] text-ink">{t('Import a video, audio or image to start')}</p><p className="mt-1">{t('Files stay on this device. Nothing is uploaded.')}</p></div>
          </div>
        )}
        {missingNames.length > 0 && (
          <div className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-md bg-danger/90 px-3 py-1 text-[12px] text-white" data-testid="missing-media">
            {t('Media offline: {0}', missingNames.join(', '))}
          </div>
        )}
      </div>
      <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-1 gap-y-0.5 border-t border-grid bg-panel px-2 py-1" data-testid="transport">
        <div className="flex shrink-0 items-center gap-1">
          <IconButton label={t('Previous frame')} shortcut="←" onClick={() => step(-1)}><SkipBack size={16} /></IconButton>
          <IconButton label={playing ? t('Pause') : t('Play')} shortcut="Space" onClick={togglePlay} testId="play"><span>{playing ? <Pause size={18} /> : <Play size={18} />}</span></IconButton>
          <IconButton label={t('Next frame')} shortcut="→" onClick={() => step(1)}><SkipForward size={16} /></IconButton>
          <span className="ml-2 shrink-0 whitespace-nowrap tabular-nums text-[12px]" data-testid="time"><span ref={timeTextRef} className="text-ink">{formatTime(currentPlayheadMs())}</span><span className="text-muted"> / {formatTime(project.duration)}</span></span>
          <div className="mx-1.5 h-5 w-px shrink-0 bg-grid" />
          <EditTools />
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <IconButton label={compare ? t('Show after') : t('Compare before/after color')} active={compare} onClick={() => setCompare(!compare)}><SplitSquareHorizontal size={16} /></IconButton>
          <IconButton label={showSubs ? t('Hide subtitles in preview') : t('Show subtitles in preview')} active={showSubs} onClick={() => setShowSubs(!showSubs)}><Subtitles size={16} /></IconButton>
          <IconButton label={muted ? t('Unmute preview') : t('Mute preview')} onClick={() => setMuted(!muted)}>{muted ? <VolumeX size={16} /> : <Volume2 size={16} />}</IconButton>
          <span className="w-28">
            <Select<PreviewQuality> value={quality} testId="preview-quality" onChange={(v) => setPrefs({ previewQuality: v })} options={[
              { value: 'auto', label: t('Auto quality') }, { value: 'full', label: t('Full') }, { value: 'half', label: '1/2' }, { value: 'quarter', label: '1/4' },
            ]} />
          </span>
          <IconButton label={t('Full screen preview')} onClick={() => void areaRef.current?.requestFullscreen?.()}><Maximize size={16} /></IconButton>
          <span className="ml-1 hidden truncate text-[11px] text-faint 2xl:inline" title={t('Compositor back end and output size')}>{backend} · {output.width}×{output.height}</span>
        </div>
      </div>
    </div>
  );
}

function SubtitleBox({ box, k, renderW, renderH, selected }: { box: CueBox; k: number; renderW: number; renderH: number; selected: boolean }) {
  const apply = useEditor((s) => s.apply);
  const [dragFont, setDragFont] = useState<number | null>(null);
  const r = box.rect;
  const style: React.CSSProperties = {
    left: r.x * k, top: r.y * k,
    width: Math.max(8, r.width * k), height: r.height * k,
  };

  const begin = (e: React.PointerEvent, kind: 'move' | 'left' | 'right' | 'corner') => {
    e.stopPropagation();
    e.preventDefault();
    const s = useEditor.getState();
    const cue = s.project.cues.find((c) => c.id === box.id);
    if (!cue) return;
    s.select({ kind: 'cue', ids: [cue.id] });
    const startX = e.clientX, startY = e.clientY;
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    const st = styleFor(s.project, cue);
    const baseRect = { ...r };
    const center = { x: (baseRect.x + baseRect.width / 2) * k, y: (baseRect.y + baseRect.height / 2) * k };
    const handle = { x: (baseRect.x + baseRect.width) * k, y: (baseRect.y + baseRect.height) * k };
    // Box in bottom-up coordinates for the native helper.
    const bottomUp = { x: baseRect.x, y: renderH - baseRect.y - baseRect.height, width: baseRect.width, height: baseRect.height };
    let last = { dx: 0, dy: 0 };
    let lastNext: SubtitleStyle | null = null;
    const computeNext = (dx: number, dy: number): SubtitleStyle => {
      const next = { ...st };
      if (kind === 'move') {
        next.x = Math.min(1, Math.max(0, st.x + dx / renderW));
        next.y = Math.min(1, Math.max(0, st.y - dy / renderH));
      } else if (kind === 'left' || kind === 'right') {
        const resized = resizedTextBox(bottomUp, dx, kind === 'left', renderW);
        next.width = Math.min(1, Math.max(0.1, resized.width / renderW));
        next.x = Math.min(1, Math.max(0, (resized.x + resized.width / 2) / renderW));
      } else {
        next.size = Math.round(resizedFontSize(st.size, center, handle, { x: handle.x + dx * k, y: handle.y + dy * k }));
      }
      return next;
    };
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / k, dy = (ev.clientY - startY) / k;
      last = { dx, dy };
      const next = computeNext(dx, dy);
      lastNext = next;
      previewProject(applyStyleForCue(useEditor.getState().project, next, cue));
      if (kind === 'corner') setDragFont(next.size);
    };
    const finish = (commit: boolean) => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onCancel);
      setDragFont(null);
      const { dx, dy } = last;
      if (!commit || !lastNext || (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5)) {
        previewProject(useEditor.getState().project);
        return;
      }
      const committed = lastNext;
      apply((p) => applyStyleForCue(p, committed, cue));
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onCancel);
  };

  return (
    <div className={`absolute cursor-move rounded-sm border ${selected ? 'border-accent' : 'border-transparent hover:border-white/50'}`} style={style}
      data-testid="subtitle-box" onPointerDown={(e) => begin(e, 'move')}
      onDoubleClick={() => document.getElementById('cue-text')?.focus()}>
      {selected && <>
        <span className="absolute -left-1 top-1/2 h-4 w-2 -translate-y-1/2 cursor-ew-resize rounded-sm bg-accent" onPointerDown={(e) => begin(e, 'left')} />
        <span className="absolute -right-1 top-1/2 h-4 w-2 -translate-y-1/2 cursor-ew-resize rounded-sm bg-accent" onPointerDown={(e) => begin(e, 'right')} />
        <span className="absolute -bottom-1.5 -right-1.5 h-3 w-3 cursor-nwse-resize rounded-full border border-black bg-accent" title={t('Drag to change the font size')} onPointerDown={(e) => begin(e, 'corner')} />
      </>}
      {dragFont !== null && <span className="absolute -top-6 right-0 rounded bg-black/80 px-1 text-[11px]">{dragFont} pt</span>}
    </div>
  );
}

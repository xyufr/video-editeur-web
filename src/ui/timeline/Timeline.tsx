// Multitrack timeline drawn on a canvas (only the visible time range is drawn), with DOM track headers.
// Thumbnails and waveforms are real decoded data from the analysis worker.
import * as ContextMenu from '@radix-ui/react-context-menu';
import { Eye, EyeOff, Lock, LockOpen, Volume2, VolumeX, Trash2, ChevronUp, ChevronDown } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { displaySourceTime } from '../../core/clipSpeed';
import { replacingClips } from '../../core/editing';
import { movingLayerTrack, removingLayerTrack, settingLayerTrackFlags } from '../../core/layers';
import { replacingMusic } from '../../core/music';
import { clips, layerTrackId, layers, music, removingSubtitleLanguage, setLanguageLocked, setLanguageVisible, tracks } from '../../core/project';
import { t, formatTime } from '../../i18n';
import { confirmDialog } from '../ConfirmDialog';
import { latestWaveform, thumbnails, unsubscribeWaveform, waveformFor, PEAKS, PEAKS_MED, PEAKS_LOW } from '../../media/analysis';
import { deleteSelection, duplicateSelection, dropMedia, splitAtPlayhead, addSubtitle, mergeCues } from '../../state/actions';
import { mediaForPath, useEditor, type MediaItem } from '../../state/store';
import { currentPlayheadMs, scrubEnd, scrubStart, scrubTo, seek, subscribePlayhead } from '../playerBridge';
import { IconButton } from '../primitives';
import type { TrackDestination } from '../../core/layers';
import { buildRows, dragPreview, rowItems, snapPoints, MEDIA_DRAG_TYPE, RULER_H, type DragMode, type Item, type Row } from './model';
import type { Project } from '../../core/types';

const HEADER_W = 196;
const COLORS = { track: '#5b6b88', clip: '#1d6f67', layer: '#5a4ba8', image: '#7a5b2a' };

/** Theme colours for the canvas, read from the CSS variables index.css sets for the current theme. */
function readPalette() {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(name).trim();
  return {
    bg: v('--color-tl'), row: v('--ve-tl-row'), rowAlt: v('--ve-tl-row-alt'), hatch: v('--ve-tl-hatch'),
    ruler: v('--ve-tl-ruler'), tick: v('--ve-tl-tick'), label: v('--ve-tl-label'), dim: v('--ve-tl-dim'),
    select: v('--ve-tl-select'), playhead: v('--ve-tl-playhead'), danger: v('--color-danger'),
    fr: v('--color-fr'), zh: v('--color-zh'), en: v('--color-en'), music: v('--color-music'),
  };
}

interface DragState {
  item: Item; mode: DragMode; startX: number; startY: number; startMs: number; preview?: Project; error?: boolean; lane?: number; moved: boolean;
}

/** Binary search for the first item whose `end >= startMs` in a start-sorted list (with max-duration safety). */
function visibleSlice(items: Item[], visibleStart: number, visibleEnd: number): Item[] {
  if (items.length <= 32) return items;
  // Find rightmost index with start <= visibleEnd via binary search
  let lo = 0, hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (items[mid].start <= visibleEnd) lo = mid + 1;
    else hi = mid;
  }
  const endIdx = lo;
  // Scan backwards from visibleStart region (cues/clips on one track rarely overlap much)
  let lo2 = 0, hi2 = endIdx;
  while (lo2 < hi2) {
    const mid = (lo2 + hi2) >>> 1;
    if (items[mid].end < visibleStart) lo2 = mid + 1;
    else hi2 = mid;
  }
  const startIdx = Math.max(0, lo2 - 2);
  return items.slice(startIdx, endIdx);
}

/** Quantized thumbnail interval (seconds) adapted to timeline zoom level. */
function thumbStepForZoom(pxPerSec: number): number {
  if (pxPerSec >= 160) return 0.25;
  if (pxPerSec >= 50) return 0.5;
  if (pxPerSec >= 20) return 1;
  if (pxPerSec >= 8) return 2;
  return 5;
}

export function Timeline() {
  const project = useEditor((s) => s.project);
  const media = useEditor((s) => s.media);
  const selection = useEditor((s) => s.selection);
  const playing = useEditor((s) => s.playing);
  const snapping = useEditor((s) => s.prefs.snapping);
  const inPoint = useEditor((s) => s.inPoint), outPoint = useEditor((s) => s.outPoint);
  const apply = useEditor((s) => s.apply);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const playheadElRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 800, height: 240 });
  const [pxPerSec, setPxPerSec] = useState(60);
  const [scroll, setScroll] = useState(0); // ms at left edge
  const [scrollY, setScrollY] = useState(0);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [tick, setTick] = useState(0);
  const [dropKey, setDropKey] = useState<string | null>(null); // row under media being dragged from the library
  const menuTarget = useRef<Item | null>(null);
  const fitted = useRef(false);
  const scrollRef = useRef(scroll);
  const pxPerMsRef = useRef(pxPerSec / 1000);
  const widthRef = useRef(size.width);
  const playingRef = useRef(playing);
  scrollRef.current = scroll;
  pxPerMsRef.current = pxPerSec / 1000;
  widthRef.current = size.width;
  playingRef.current = playing;

  const shown = drag?.preview ?? project;
  const lang = useEditor((s) => s.prefs.lang);
  const theme = useEditor((s) => s.prefs.theme);
  // Cache CSS theme palette per theme instead of calling getComputedStyle 16x per canvas draw
  // eslint-disable-next-line react-hooks/exhaustive-deps -- palette changes only when theme changes
  const palette = useMemo(() => readPalette(), [theme]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- labels depend on the interface language
  const rows = useMemo(() => buildRows(shown, { main: t('Main video'), music: t('Music'), layer: (n) => t('Video {0}', n) }), [shown, lang]);
  // Memoize sorted row items so 1000 cues / 200 clips are not re-filtered on every draw or pointermove
  const shownItemsByRow = useMemo(() => {
    const map = new Map<string, Item[]>();
    for (const row of rows) {
      const list = rowItems(shown, row);
      if (list.length > 1) list.sort((a, b) => a.start - b.start);
      map.set(row.key, list);
    }
    return map;
  }, [shown, rows]);
  const committedItemsByRow = useMemo(() => {
    if (shown === project) return shownItemsByRow;
    const map = new Map<string, Item[]>();
    for (const row of rows) {
      const list = rowItems(project, row);
      if (list.length > 1) list.sort((a, b) => a.start - b.start);
      map.set(row.key, list);
    }
    return map;
  }, [shown, project, rows, shownItemsByRow]);
  // Rows of the committed project (not the drag preview), for choosing the track a clip is dragged to.
  const baseRows = useMemo(() => { const r = buildRows(project, { main: '', music: '', layer: () => '' }); let y = RULER_H; return { rows: r, tops: r.map((row) => { const top = y; y += row.height + 2; return top; }) }; }, [project]);
  const rowTops = useMemo(() => { let y = RULER_H; return rows.map((r) => { const top = y; y += r.height + 2; return top; }); }, [rows]);
  const contentHeight = rowTops.length ? rowTops[rowTops.length - 1] + rows[rows.length - 1].height + 8 : RULER_H;
  const pxPerMs = pxPerSec / 1000;
  const xOf = useCallback((ms: number) => (ms - scroll) * pxPerMs, [scroll, pxPerMs]);
  const msOf = useCallback((x: number) => scroll + x / pxPerMs, [scroll, pxPerMs]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ width: el.clientWidth, height: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Fit the project on first load / when it grows from empty.
  useEffect(() => {
    if (project.duration > 0 && !fitted.current && size.width > 100) {
      setPxPerSec(Math.max(2, Math.min(400, ((size.width - 40) / project.duration) * 1000)));
      setScroll(0);
      fitted.current = true;
    }
    if (project.duration === 0) fitted.current = false;
  }, [project.duration, size.width]);

  // GPU-composited CSS transform playhead driven directly by playhead subscription (zero React re-renders & zero canvas redraws during playback!).
  useEffect(() => {
    const positionPlayhead = (ms: number) => {
      const el = playheadElRef.current;
      if (!el) return;
      const x = (ms - scrollRef.current) * pxPerMsRef.current;
      if (playingRef.current && (x > widthRef.current - 40 || x < 0)) {
        setScroll(Math.max(0, ms - 40 / pxPerMsRef.current));
      }
      el.style.transform = `translate3d(${Math.round(x)}px, 0, 0)`;
      el.style.opacity = x >= -10 && x <= widthRef.current + 10 ? '1' : '0';
    };
    positionPlayhead(currentPlayheadMs());
    return subscribePlayhead(positionPlayhead);
  }, [scroll, pxPerMs, size.width]);

  // Waveforms for every audio-bearing file on the timeline (with proper listener cleanup).
  useEffect(() => {
    const files = new Set<Blob>();
    for (const row of rows) for (const it of (committedItemsByRow.get(row.key) ?? [])) {
      const path = it.kind === 'clip' ? it.clip.path : it.kind === 'music' ? it.music.path : '';
      const m = path ? mediaForPath(media, path) : undefined;
      if (m?.file && m.info?.hasAudio && m.info.canDecodeAudio !== false) files.add(m.file);
    }
    const onWave = () => setTick((n) => n + 1);
    for (const f of files) void waveformFor(f, onWave).catch(() => undefined);
    return () => { for (const f of files) unsubscribeWaveform(f, onWave); };
  }, [committedItemsByRow, media, rows]);

  // ---------------------------------------------------------------- drawing
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = size.width, H = size.height;
    if (canvas.width !== Math.round(W * dpr)) canvas.width = Math.round(W * dpr);
    if (canvas.height !== Math.round(H * dpr)) canvas.height = Math.round(H * dpr);
    const g = canvas.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const pal = palette;
    g.fillStyle = pal.bg;
    g.fillRect(0, 0, W, H);
    const visibleStart = msOf(0), visibleEnd = msOf(W);
    const selected = new Set(selection.ids);
    const redraw = () => setTick((n) => n + 1);

    // rows
    rows.forEach((row, ri) => {
      const top = rowTops[ri] - scrollY;
      if (top > H || top + row.height < RULER_H) return;
      g.fillStyle = ri % 2 ? pal.rowAlt : pal.row;
      g.fillRect(0, top, W, row.height);
      if (row.kind === 'drop') {
        const hot = dropKey === row.key;
        const x = Math.max(4, xOf(0)), y = top + 4, w = W - 8 - x, h = row.height - 8;
        if (w > 20) {
          g.save();
          g.beginPath(); g.roundRect(x, y, w, h, 6);
          g.fillStyle = hot ? pal.select : pal.tick; g.globalAlpha = hot ? 0.16 : 0.12; g.fill(); g.globalAlpha = 1;
          g.setLineDash([5, 4]); g.lineWidth = 1; g.strokeStyle = hot ? pal.select : pal.tick; g.stroke();
          g.fillStyle = hot ? pal.select : pal.label; g.font = '12px "VE Noto Sans", "VE Noto Sans SC", sans-serif'; g.textBaseline = 'middle';
          g.fillText(t('Drop video here to create a video track'), x + 12, y + h / 2, Math.max(0, w - 24));
          g.restore();
        }
        return;
      }
      if (dropKey === row.key) { g.save(); g.strokeStyle = pal.select; g.lineWidth = 2; g.strokeRect(1, top + 1, W - 2, row.height - 2); g.restore(); }
      if (row.locked) {
        g.save(); g.strokeStyle = pal.hatch;
        for (let x = -row.height; x < W; x += 10) { g.beginPath(); g.moveTo(x, top + row.height); g.lineTo(x + row.height, top); g.stroke(); }
        g.restore();
      }
      for (const it of visibleSlice(shownItemsByRow.get(row.key) ?? [], visibleStart, visibleEnd)) {
        if (it.end < visibleStart || it.start > visibleEnd) continue;
        const x0 = xOf(it.start), x1 = xOf(it.end);
        const x = Math.max(-4, x0), w = Math.min(W + 4, x1) - x;
        if (w <= 0) continue;
        const y = top + 2, h = row.height - 4;
        const isSel = selected.has(it.id);
        g.save();
        g.beginPath(); g.roundRect(x, y, w, h, 5); g.clip();
        if (it.kind === 'cue') {
          const color = it.cue.trackID ? COLORS.track : pal[it.cue.language];
          g.fillStyle = color; g.globalAlpha = row.hidden ? 0.35 : 0.9; g.fillRect(x, y, w, h); g.globalAlpha = 1;
          g.fillStyle = '#fff'; g.font = '12px "VE Noto Sans", "VE Noto Sans SC", sans-serif'; g.textBaseline = 'middle';
          g.fillText(it.cue.text.replace(/\n/g, ' '), Math.max(x0, 0) + 5, y + h / 2, Math.max(0, w - 8));
        } else if (it.kind === 'clip') {
          const m = mediaForPath(media, it.clip.path);
          drawClip(g, it, m, x0, x1, y, h, W, xOf, row, redraw);
        } else {
          const m = mediaForPath(media, it.music.path);
          g.fillStyle = m?.file ? pal.music : '#5a2a2a'; g.fillRect(x, y, w, h);
          if (m?.file) drawWave(g, m.file, x0, x1, y + 14, h - 16, Math.max(0, -x0), W, (px) => (it.music.sourceStart + (px / pxPerMs)) / 1000, it.music.volume);
          g.fillStyle = '#fff'; g.font = '11px "VE Noto Sans", sans-serif'; g.textBaseline = 'top';
          g.fillText(`♪ ${m?.name ?? it.music.path} · ${Math.round(it.music.volume * 100)}%`, Math.max(x0, 0) + 6, y + 2, Math.max(0, w - 10));
        }
        g.restore();
        if (isSel || (drag && drag.item.id === it.id)) {
          g.strokeStyle = drag?.error && drag.item.id === it.id ? pal.danger : pal.select;
          g.lineWidth = 2; g.beginPath(); g.roundRect(x + 1, y + 1, w - 2, h - 2, 5); g.stroke();
          g.fillStyle = pal.select;
          if (x0 > -6) g.fillRect(x0, y + h / 2 - 8, 3, 16);
          if (x1 < W + 6) g.fillRect(x1 - 3, y + h / 2 - 8, 3, 16);
        }
      }
    });

    // ruler
    g.fillStyle = pal.ruler; g.fillRect(0, 0, W, RULER_H);
    const stepCandidates = [100, 200, 500, 1000, 2000, 5000, 10000, 15000, 30000, 60000, 120000, 300000, 600000];
    const major = stepCandidates.find((s) => s * pxPerMs >= 80) ?? 600000;
    const minor = major / 5;
    g.strokeStyle = pal.tick; g.fillStyle = pal.label; g.font = '10px "VE Noto Sans", sans-serif'; g.textBaseline = 'top';
    for (let ms = Math.floor(visibleStart / minor) * minor; ms <= visibleEnd; ms += minor) {
      const x = Math.round(xOf(ms)) + 0.5;
      const isMajor = Math.abs(ms / major - Math.round(ms / major)) < 1e-6;
      g.beginPath(); g.moveTo(x, isMajor ? 10 : 18); g.lineTo(x, RULER_H); g.stroke();
      if (isMajor) g.fillText(formatTime(ms, major < 1000), x + 3, 2);
    }
    if (inPoint !== undefined || outPoint !== undefined) {
      const a = xOf(inPoint ?? 0), b = xOf(outPoint ?? shown.duration);
      g.fillStyle = pal.select; g.globalAlpha = 0.18; g.fillRect(a, 0, b - a, RULER_H); g.globalAlpha = 1;
      if (inPoint !== undefined) g.fillRect(a, 0, 2, RULER_H);
      if (outPoint !== undefined) g.fillRect(b - 2, 0, 2, RULER_H);
    }
    // end of project
    const endX = xOf(shown.duration);
    if (endX < W) { g.fillStyle = pal.dim; g.fillRect(endX, RULER_H, W - endX, H); }
  // drawClip/drawWave are plain helpers recreated each render; they only read values listed here.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, rows, shownItemsByRow, rowTops, size, scroll, scrollY, pxPerMs, selection, media, drag, tick, inPoint, outPoint, xOf, msOf, palette, dropKey]);

  // ---------------------------------------------------------------- hit testing & dragging
  const hit = (x: number, y: number): { row?: Row; item?: Item; edge?: 'start' | 'end' } => {
    const yy = y + scrollY;
    const ri = rows.findIndex((r, i) => yy >= rowTops[i] && yy < rowTops[i] + r.height);
    if (ri < 0) return {};
    const row = rows[ri];
    const ms = msOf(x);
    const tolMs = 7 / pxPerMs;
    const items = visibleSlice(committedItemsByRow.get(row.key) ?? [], ms - tolMs, ms + tolMs);
    const item = items.find((it) => ms >= it.start && ms < it.end) ?? items.find((it) => Math.abs(xOf(it.end) - x) < 6 || Math.abs(xOf(it.start) - x) < 6);
    if (!item) return { row };
    const edge = Math.abs(xOf(item.start) - x) < 7 ? 'start' : Math.abs(xOf(item.end) - x) < 7 ? 'end' : undefined;
    return { row, item, edge };
  };

  const snap = (ms: number, exclude: string): number => {
    if (!snapping) return ms;
    const pts = snapPoints(project, currentPlayheadMs(), exclude, [inPoint, outPoint].filter((v): v is number => v !== undefined));
    let best = ms, dist = 8 / pxPerMs;
    for (const p of pts) if (Math.abs(p - ms) < dist) { dist = Math.abs(p - ms); best = p; }
    return best;
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    if (e.button === 2) { const h = hit(x, y); menuTarget.current = h.item ?? null; if (h.item && !selection.ids.includes(h.item.id)) useEditor.getState().select({ kind: h.item.kind, ids: [h.item.id] }); return; }
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    if (y < RULER_H) { scrubStart(); seek(msOf(x)); setDrag({ item: { kind: 'cue', id: '__ruler__' } as Item, mode: 'move', startX: x, startY: y, startMs: msOf(x), moved: false }); return; }
    const h = hit(x, y);
    if (!h.item) { useEditor.getState().select({ kind: 'none', ids: [] }); seek(msOf(x)); return; }
    const kind = h.item.kind;
    const multi = e.shiftKey || e.metaKey || e.ctrlKey;
    const sel = useEditor.getState().selection;
    if (multi && sel.kind === kind) useEditor.getState().select({ kind, ids: sel.ids.includes(h.item.id) ? sel.ids.filter((i) => i !== h.item!.id) : [...sel.ids, h.item.id] });
    else if (!sel.ids.includes(h.item.id) || sel.kind !== kind) useEditor.getState().select({ kind, ids: [h.item.id] });
    if (h.item.locked) return;
    const mode: DragMode = h.edge === 'start' ? 'trim-start' : h.edge === 'end' ? 'trim-end' : 'move';
    setDrag({ item: h.item, mode, startX: x, startY: y, startMs: msOf(x), moved: false });
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    if (!drag) {
      const h = y >= RULER_H ? hit(x, y) : {};
      e.currentTarget.style.cursor = h.edge ? 'ew-resize' : h.item ? (h.item.locked ? 'not-allowed' : 'grab') : 'default';
      return;
    }
    if (drag.item.id === '__ruler__') { scrubTo(msOf(x)); return; }
    if (!drag.moved && Math.abs(x - drag.startX) < 3 && Math.abs(y - drag.startY) < 3) return;
    let delta = msOf(x) - drag.startMs;
    const it = drag.item;
    if (drag.mode === 'move') {
      const s1 = snap(it.start + delta, it.id), s2 = snap(it.end + delta, it.id);
      if (s1 !== it.start + delta) delta = s1 - it.start; else if (s2 !== it.end + delta) delta = s2 - it.end;
    } else if (drag.mode === 'trim-start') delta = snap(it.start + delta, it.id) - it.start;
    else delta = snap(it.end + delta, it.id) - it.end;
    let lane: number | undefined;
    let destination: TrackDestination | undefined;
    if (it.kind === 'clip' && drag.mode === 'move') {
      // Target track from the rows before the drag: the preview can add a row and shift those under the pointer.
      const yy = y + scrollY;
      const target = baseRows.rows.find((r, i) => yy >= baseRows.tops[i] && yy < baseRows.tops[i] + r.height + 2);
      destination = target?.kind === 'drop' ? { kind: 'newTrack' } : target?.kind === 'layer' ? { kind: 'track', id: target.trackId } : target?.kind === 'main' ? { kind: 'main' } : undefined;
      const own = it.layer ? target?.kind === 'layer' && target.trackId === layerTrackId(it.layer) : target?.kind === 'main';
      const key = target && destination && !own ? target.key : null;
      if (key !== dropKey) setDropKey(key);
    }
    if (it.kind === 'music') {
      const yy = y + scrollY;
      const ri = rows.findIndex((r, i) => r.kind === 'music' && yy >= rowTops[i] && yy < rowTops[i] + r.height + 2);
      const row = rows[ri];
      lane = row?.kind === 'music' ? row.lane : (it.music.lane ?? 0);
    }
    try {
      const preview = dragPreview(project, it, drag.mode, delta, lane, it.kind === 'clip' && !it.layer ? msOf(x) : undefined, destination);
      setDrag({ ...drag, preview, error: false, lane, moved: true });
    } catch {
      setDrag({ ...drag, error: true, moved: true });
    }
  };

  const onPointerUp = () => {
    if (drag?.item.id === '__ruler__') scrubEnd();
    if (drag?.preview && drag.moved && !drag.error && drag.preview !== project) {
      const next = drag.preview;
      apply(() => next);
    }
    setDrag(null);
    setDropKey(null);
  };

  const onWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const anchor = msOf(e.clientX - rect.left);
      const next = Math.max(1, Math.min(2000, pxPerSec * Math.exp(-e.deltaY * 0.002)));
      setPxPerSec(next);
      setScroll(Math.max(0, anchor - (e.clientX - rect.left) / (next / 1000)));
    } else if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey) {
      setScroll((s) => Math.max(0, s + (e.shiftKey ? e.deltaY : e.deltaX) / pxPerMs));
    } else {
      setScrollY((s) => Math.max(0, Math.min(Math.max(0, contentHeight - size.height), s + e.deltaY)));
    }
  };

  // Media dragged from the library: highlight the row under the pointer, then add the media where it is dropped.
  const dropRow = (e: React.DragEvent) => {
    const y = e.clientY - e.currentTarget.getBoundingClientRect().top + scrollY;
    return rows.find((r, i) => y >= rowTops[i] && y < rowTops[i] + r.height + 2);
  };
  const onDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes(MEDIA_DRAG_TYPE)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    const key = dropRow(e)?.key ?? 'drop';
    if (key !== dropKey) setDropKey(key);
  };
  const onDrop = (e: React.DragEvent) => {
    const id = e.dataTransfer.getData(MEDIA_DRAG_TYPE);
    setDropKey(null);
    if (!id) return;
    e.preventDefault();
    const row = dropRow(e);
    const at = msOf(e.clientX - e.currentTarget.getBoundingClientRect().left);
    dropMedia(id, row?.kind === 'main' ? 'main' : row?.kind === 'music' ? 'music' : 'track', at);
  };

  const zoomFit = () => { setPxPerSec(Math.max(1, Math.min(400, ((size.width - 40) / Math.max(1000, project.duration)) * 1000))); setScroll(0); };

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="timeline">
      <div className="flex min-h-0 flex-1">
        <TrackHeaders rows={rows} tops={rowTops} scrollY={scrollY} height={size.height} />
        <ContextMenu.Root>
          <ContextMenu.Trigger asChild>
            <div ref={wrapRef} className="relative min-w-0 flex-1" onWheel={onWheel} data-testid="timeline-drop"
              onDragOver={onDragOver} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropKey(null); }} onDrop={onDrop}>
              <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" data-testid="timeline-canvas" data-px-per-ms={pxPerMs} data-scroll-ms={scroll} data-scroll-y={scrollY}
                onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={() => { if (drag?.item.id === '__ruler__') scrubEnd(); setDrag(null); setDropKey(null); }}
                onDoubleClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); const h = hit(e.clientX - r.left, e.clientY - r.top); if (h.item?.kind === 'cue') document.getElementById('cue-text')?.focus(); }} />
              {/* GPU-composited playhead overlay (CSS transform, zero canvas redraws during playback) */}
              <div ref={playheadElRef} className="pointer-events-none absolute bottom-0 left-0 top-0 z-10 will-change-transform" style={{ width: 0 }} data-testid="timeline-playhead">
                <div className="absolute -left-[6px] top-0 h-0 w-0 border-x-[6px] border-t-[9px] border-x-transparent" style={{ borderTopColor: 'var(--ve-tl-playhead)' }} />
                <div className="absolute bottom-0 left-[-0.75px] top-0 w-[1.5px]" style={{ backgroundColor: 'var(--ve-tl-playhead)' }} />
              </div>
            </div>
          </ContextMenu.Trigger>
          <ContextMenu.Portal>
            <ContextMenu.Content className="menu">
              <ContextMenu.Item className="menu-item" onSelect={splitAtPlayhead}>{t('Split at playhead')}<span className="kbd ml-auto">S</span></ContextMenu.Item>
              <ContextMenu.Item className="menu-item" onSelect={() => duplicateSelection()} disabled={selection.kind !== 'clip'}>{t('Duplicate')}</ContextMenu.Item>
              {selection.kind === 'cue' && selection.ids.length > 1 && <ContextMenu.Item className="menu-item" onSelect={() => mergeCues(selection.ids)}>{t('Merge subtitles')}</ContextMenu.Item>}
              <ContextMenu.Separator className="menu-sep" />
              <ContextMenu.Item className="menu-item" onSelect={() => deleteSelection(true)} disabled={!selection.ids.length}>{t('Delete')}<span className="kbd ml-auto">⌫</span></ContextMenu.Item>
              {selection.kind === 'clip' && <ContextMenu.Item className="menu-item" onSelect={() => deleteSelection(false)}>{t('Delete and leave gap')}</ContextMenu.Item>}
              <ContextMenu.Separator className="menu-sep" />
              <ContextMenu.Item className="menu-item" onSelect={() => addSubtitle('fr')}>{t('Add French subtitle here')}</ContextMenu.Item>
              <ContextMenu.Item className="menu-item" onSelect={() => addSubtitle('zh')}>{t('Add Chinese subtitle here')}</ContextMenu.Item>
              <ContextMenu.Item className="menu-item" onSelect={() => addSubtitle('en')}>{t('Add English subtitle here')}</ContextMenu.Item>
            </ContextMenu.Content>
          </ContextMenu.Portal>
        </ContextMenu.Root>
      </div>
      <div className="flex h-7 shrink-0 items-center gap-2 border-t border-grid bg-panel px-2 text-muted">
        <span className="tabular-nums" data-testid="timeline-duration">{formatTime(project.duration)}</span>
        <div className="flex-1" />
        {/* The slider zooms while held; releasing it goes back to the whole project (Fit). */}
        <input aria-label={t('Zoom')} type="range" className="!w-40" min={0} max={1} step={0.001} value={Math.log(pxPerSec) / Math.log(2000)}
          onPointerDown={() => window.addEventListener('pointerup', zoomFit, { once: true })}
          onChange={(e) => { const v = Math.pow(2000, Number(e.target.value)); const anchor = currentPlayheadMs(); setPxPerSec(Math.max(1, v)); setScroll(Math.max(0, anchor - (size.width / 2) / (Math.max(1, v) / 1000))); }} />
      </div>
    </div>
  );

  function drawClip(g: CanvasRenderingContext2D, it: Extract<Item, { kind: 'clip' }>, m: MediaItem | undefined, x0: number, x1: number, y: number, h: number, W: number, xOfFn: (ms: number) => number, row: Row, redraw: () => void) {
    const offline = !m?.file;
    const isImage = m?.kind === 'image';
    g.fillStyle = offline ? '#4a2020' : it.layer ? COLORS.layer : isImage ? COLORS.image : COLORS.clip;
    g.fillRect(Math.max(x0, -2), y, Math.min(x1, W + 2) - Math.max(x0, -2), h);
    const head = 16;
    const stripH = h - head - (m?.info?.hasAudio && !isImage ? 14 : 0);
    if (m?.file && stripH > 10 && m.info?.width && m.info.height) {
      const tileW = Math.max(16, Math.round((stripH * m.info.width) / m.info.height));
      const first = Math.max(x0, Math.floor((0 - x0) / tileW) * tileW + x0);
      const wanted: number[] = [];
      const plan: { x: number; time: number }[] = [];
      const stepSec = thumbStepForZoom(pxPerSec);
      for (let x = first; x < Math.min(x1, W); x += tileW) {
        const offset = (x + tileW / 2 - x0) / pxPerMs;
        const src = isImage ? 0 : displaySourceTime(it.clip, Math.min(offset, it.end - it.start - 1)) / 1000;
        const q = isImage ? 0 : Math.round(src / stepSec) * stepSec;
        wanted.push(q); plan.push({ x, time: q });
      }
      const cache = thumbnails(m.file, [...new Set(wanted)], 72, redraw);
      for (const { x, time } of plan) {
        const bmp = cache.get(time);
        if (bmp) g.drawImage(bmp, x, y + head, tileW, stripH);
        else { g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(x, y + head, tileW - 1, stripH); }
      }
    }
    if (m?.file && m.info?.hasAudio && !isImage && !('muted' in row && row.muted)) {
      drawWave(g, m.file, x0, x1, y + h - 14, 13, Math.max(0, -x0), W, (px) => displaySourceTime(it.clip, px / pxPerMs) / 1000, it.clip.volume ?? 1);
    }
    g.fillStyle = offline ? '#7a2b2b' : 'rgba(0,0,0,0.45)'; g.fillRect(Math.max(x0, -2), y, Math.min(x1, W) - Math.max(x0, -2), head);
    g.fillStyle = '#fff'; g.font = '11px "VE Noto Sans", sans-serif'; g.textBaseline = 'top';
    const speed = it.clip.speedRamp ? ' · ⤳' : it.clip.speed && it.clip.speed !== 1 ? ` · ${it.clip.speed}×` : '';
    const name = `${offline ? '⚠ ' : ''}${m?.name ?? it.clip.path.split(/[\\/]/).pop()}${speed}${it.clip.reverse ? ' · ⟲' : ''}`;
    g.fillText(name, Math.max(x0, 0) + 5, y + 2, Math.max(0, x1 - Math.max(x0, 0) - 10));
    if (it.clip.transition > 0) {
      const tx = xOfFn(it.start), tw = it.clip.transition * pxPerMs;
      g.fillStyle = 'rgba(255,255,255,0.18)';
      g.beginPath(); g.moveTo(tx, y + h); g.lineTo(tx + tw, y); g.lineTo(tx + tw, y + h); g.closePath(); g.fill();
    }
    const e = it.clip.effects;
    g.fillStyle = 'rgba(0,0,0,0.35)';
    if (e.fadeIn > 0) { g.beginPath(); g.moveTo(x0, y); g.lineTo(x0 + e.fadeIn * pxPerMs, y); g.lineTo(x0, y + h); g.fill(); }
    if (e.fadeOut > 0) { g.beginPath(); g.moveTo(x1, y); g.lineTo(x1 - e.fadeOut * pxPerMs, y); g.lineTo(x1, y + h); g.fill(); }
  }

  function drawWave(g: CanvasRenderingContext2D, file: Blob, x0: number, x1: number, y: number, h: number, skip: number, W: number, sourceAt: (px: number) => number, gain: number) {
    const wave = latestWaveform.get(file);
    if (!wave || !wave.peaks.length) return;
    // Choose decimated mipmap level based on zoom so zoomed-out waveforms render in O(width)
    const secsPer2Px = 2 / Math.max(0.0001, pxPerMs) / 1000;
    const useLow = secsPer2Px >= 0.25 && wave.peaks4.length > 0;
    const useMed = !useLow && secsPer2Px >= 0.05 && wave.peaks20.length > 0;
    const arr = useLow ? wave.peaks4 : useMed ? wave.peaks20 : wave.peaks;
    const rate = useLow ? PEAKS_LOW : useMed ? PEAKS_MED : PEAKS;
    g.fillStyle = 'rgba(255,255,255,0.55)';
    const mid = y + h / 2;
    for (let px = skip; px < Math.min(x1, W) - x0; px += 2) {
      const a = sourceAt(px), b = sourceAt(px + 2);
      let i0 = Math.floor(Math.min(a, b) * rate), i1 = Math.ceil(Math.max(a, b) * rate);
      i0 = Math.max(0, i0); i1 = Math.min(arr.length, Math.max(i1, i0 + 1));
      let peak = 0;
      for (let i = i0; i < i1; i++) if (arr[i] > peak) peak = arr[i];
      const v = Math.min(1, peak * gain) * h / 2;
      if (v > 0.3) g.fillRect(x0 + px, mid - v, 1.5, v * 2);
    }
  }
}

function TrackHeaders({ rows, tops, scrollY, height }: { rows: Row[]; tops: number[]; scrollY: number; height: number }) {
  const apply = useEditor((s) => s.apply);
  /** Every track deletion asks first and can be undone. */
  // The message lists everything the deletion removes, computed on a copy first (subtitles sit on the video's
  // time, so deleting the main track also removes the subtitles over it, as deleting its clips one by one does).
  const deleteTrack = (row: Row, fn: (p: Project) => Project) => {
    const p = useEditor.getState().project;
    let next: Project;
    try { next = fn(p); } catch (e) { useEditor.getState().toast((e as Error).message, 'error'); return; }
    const parts = [
      [clips(p).length - clips(next).length, '{0} video clips'],
      [layers(p).length - layers(next).length, '{0} overlay clips'],
      [p.cues.length - next.cues.length, '{0} subtitles'],
      [music(p).length - music(next).length, '{0} music clips'],
    ].filter(([n]) => (n as number) > 0).map(([n, key]) => t(key as string, n as number));
    void confirmDialog({
      title: t('Delete the track "{0}"?', row.label),
      items: parts,
      undoable: true,
      confirmLabel: t('Delete track'),
    }).then((ok) => { if (ok) apply(fn, { select: { kind: 'none', ids: [] } }); });
  };
  const deleteButton = (row: Row, fn: (p: Project) => Project) => (
    <IconButton label={row.locked ? t('Unlock the track to delete it') : t('Delete track')} disabled={row.locked} testId={`track-delete-${row.key}`}
      onClick={() => deleteTrack(row, fn)}><Trash2 size={14} /></IconButton>
  );
  return (
    <div className="relative shrink-0 overflow-hidden border-r border-grid bg-panel" style={{ width: HEADER_W, height: '100%' }}>
      <div className="absolute left-0 right-0 top-0 flex items-center border-b border-grid px-2 text-[11px] text-muted" style={{ height: RULER_H }}>{t('Tracks')}</div>
      {rows.map((row, i) => {
        const top = tops[i] - scrollY;
        if (top + row.height < RULER_H || top > height) return null;
        return (
          <div key={row.key} className="absolute left-0 right-0 flex items-center gap-0.5 pl-2 pr-1 text-[12px]" style={{ top, height: row.height }} data-testid={`track-${row.key}`}>
            <span className="min-w-0 flex-1 truncate" title={row.label}>{row.label}</span>
            {row.kind === 'sub' && !row.trackID && <>
              <IconButton label={row.hidden ? t('Show') : t('Hide')} onClick={() => apply((p) => setLanguageVisible(p, row.hidden, row.language))}>{row.hidden ? <EyeOff size={14} /> : <Eye size={14} />}</IconButton>
              <IconButton label={row.locked ? t('Unlock') : t('Lock')} onClick={() => apply((p) => setLanguageLocked(p, !row.locked, row.language))}>{row.locked ? <Lock size={14} /> : <LockOpen size={14} />}</IconButton>
              {deleteButton(row, (p) => removingSubtitleLanguage(p, row.language))}
            </>}
            {row.kind === 'sub' && row.trackID && <>
              <IconButton label={row.hidden ? t('Show') : t('Hide')} onClick={() => apply((p) => ({ ...p, textTracks: tracks(p).map((x) => (x.id === row.trackID ? { ...x, hidden: !row.hidden || undefined } : x)) }))}>{row.hidden ? <EyeOff size={14} /> : <Eye size={14} />}</IconButton>
              <IconButton label={row.locked ? t('Unlock') : t('Lock')} onClick={() => apply((p) => ({ ...p, textTracks: tracks(p).map((x) => (x.id === row.trackID ? { ...x, locked: !row.locked || undefined } : x)) }))}>{row.locked ? <Lock size={14} /> : <LockOpen size={14} />}</IconButton>
              {deleteButton(row, (p) => ({ ...p, textTracks: tracks(p).filter((x) => x.id !== row.trackID), cues: p.cues.filter((c) => c.trackID !== row.trackID) }))}
            </>}
            {row.kind === 'main' && <>
              <IconButton label={row.hidden ? t('Show') : t('Hide')} onClick={() => apply((p) => ({ ...p, hideVideoTrack: !row.hidden || undefined }))}>{row.hidden ? <EyeOff size={14} /> : <Eye size={14} />}</IconButton>
              <IconButton label={row.muted ? t('Unmute') : t('Mute')} onClick={() => apply((p) => ({ ...p, muteVideoAudio: !row.muted || undefined }))}>{row.muted ? <VolumeX size={14} /> : <Volume2 size={14} />}</IconButton>
              <IconButton label={row.locked ? t('Unlock') : t('Lock')} onClick={() => apply((p) => ({ ...p, lockVideoTrack: !row.locked || undefined }))}>{row.locked ? <Lock size={14} /> : <LockOpen size={14} />}</IconButton>
              {deleteButton(row, (p) => { const next = replacingClips(p, []); return { ...next, web: { ...next.web, hideEmptyMainTrack: true } }; })}
            </>}
            {row.kind === 'layer' && <>
              <IconButton label={t('Move track up')} onClick={() => apply((p) => movingLayerTrack(p, row.trackId, true))}><ChevronUp size={14} /></IconButton>
              <IconButton label={t('Move track down')} onClick={() => apply((p) => movingLayerTrack(p, row.trackId, false))}><ChevronDown size={14} /></IconButton>
              <IconButton label={row.hidden ? t('Show') : t('Hide')} onClick={() => apply((p) => settingLayerTrackFlags(p, row.trackId, { hidden: !row.hidden }))}>{row.hidden ? <EyeOff size={14} /> : <Eye size={14} />}</IconButton>
              <IconButton label={row.muted ? t('Unmute') : t('Mute')} onClick={() => apply((p) => settingLayerTrackFlags(p, row.trackId, { muted: !row.muted }))}>{row.muted ? <VolumeX size={14} /> : <Volume2 size={14} />}</IconButton>
              <IconButton label={row.locked ? t('Unlock') : t('Lock')} onClick={() => apply((p) => settingLayerTrackFlags(p, row.trackId, { locked: !row.locked }))}>{row.locked ? <Lock size={14} /> : <LockOpen size={14} />}</IconButton>
              {deleteButton(row, (p) => removingLayerTrack(p, row.trackId))}
            </>}
            {row.kind === 'music' && row.lane === 0 && <>
              <IconButton label={row.muted ? t('Unmute') : t('Mute')} onClick={() => apply((p) => ({ ...p, web: { ...p.web, mutedMusic: !row.muted || undefined } }))}>{row.muted ? <VolumeX size={14} /> : <Volume2 size={14} />}</IconButton>
              <IconButton label={row.locked ? t('Unlock') : t('Lock')} onClick={() => apply((p) => ({ ...p, web: { ...p.web, lockedMusic: !row.locked || undefined } }))}>{row.locked ? <Lock size={14} /> : <LockOpen size={14} />}</IconButton>
              {deleteButton(row, (p) => { const next = replacingMusic(p, []); return { ...next, web: { ...next.web, hideEmptyMusicTrack: true } }; })}
            </>}
          </div>
        );
      })}
    </div>
  );
}

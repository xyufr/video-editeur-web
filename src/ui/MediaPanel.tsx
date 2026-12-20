// Media library: import (picker or drag-and-drop), search, sort, metadata, codec support, usage, relink.
import * as ContextMenu from '@radix-ui/react-context-menu';
import { AlertTriangle, FileAudio, FileImage, FileVideo, Palette, Plus, Search, Link2, Upload } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { formatBytes, formatTime, t } from '../i18n';
import { thumbnails } from '../media/analysis';
import { addAsOverlay, addMusic, addToTimeline, importFiles, reconnectMedia, removeMedia, usageCount } from '../state/actions';
import { MEDIA_DRAG_TYPE } from './timeline/model';
import { currentPlayheadMs } from './playerBridge';
import { useEditor, type MediaItem } from '../state/store';
import { IconButton, Select } from './primitives';

const ACCEPT = 'video/*,audio/*,image/*,.srt,.vtt,.cube,.frzh,.mkv,.mov,.m4a,.flac,.opus';

type PickerWindow = Window & { showOpenFilePicker?: (o: object) => Promise<FileSystemFileHandle[]> };

/** Open files; prefers the File System Access picker so files can be reopened later without copying them. */
export async function pickAndImport() {
  const w = window as PickerWindow;
  if (w.showOpenFilePicker) {
    try {
      const handles = await w.showOpenFilePicker({ multiple: true, excludeAcceptAllOption: false });
      const files = await Promise.all(handles.map((h) => h.getFile()));
      await importFiles(files, handles);
    } catch (e) {
      if ((e as DOMException).name !== 'AbortError') useEditor.getState().toast(String(e), 'error');
    }
    return;
  }
  const input = document.createElement('input');
  input.type = 'file'; input.multiple = true; input.accept = ACCEPT;
  input.onchange = () => { if (input.files?.length) void importFiles([...input.files]); };
  input.click();
}

export function MediaPanel() {
  const media = useEditor((s) => s.media);
  const project = useEditor((s) => s.project);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<'added' | 'name' | 'duration' | 'size'>('added');
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = media.filter((m) => !q || m.name.toLowerCase().includes(q));
    const sorted = [...filtered];
    if (sort === 'name') sorted.sort((a, b) => a.name.localeCompare(b.name));
    if (sort === 'duration') sorted.sort((a, b) => (b.info?.duration ?? 0) - (a.info?.duration ?? 0));
    if (sort === 'size') sorted.sort((a, b) => b.size - a.size);
    return sorted;
  }, [media, query, sort]);
  const needsPermission = media.some((m) => m.status === 'permission');
  const offline = media.filter((m) => m.status === 'offline').length;
  const usageMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const m of media) map.set(m.id, usageCount(project, m));
    return map;
  }, [project, media]);

  return (
    <div className={`flex h-full min-h-0 flex-col ${dragOver ? 'ring-2 ring-inset ring-accent' : ''}`} data-testid="media-panel"
      onDragOver={(e) => { e.preventDefault(); setDragOver(true); }} onDragLeave={() => setDragOver(false)}
      onDrop={(e) => { e.preventDefault(); setDragOver(false); void importDropped(e.dataTransfer); }}>
      <div className="flex items-center gap-1 border-b border-grid p-2">
        <button className="btn btn-primary flex-1 justify-center" onClick={() => void pickAndImport()} data-testid="import-media"><Upload size={14} />{t('Import')}</button>
        <input ref={inputRef} type="file" multiple accept={ACCEPT} className="hidden" data-testid="file-input" onChange={(e) => { if (e.target.files?.length) void importFiles([...e.target.files]); e.target.value = ''; }} />
      </div>
      <div className="flex items-center gap-1 px-2 pt-2">
        <div className="relative flex-1"><Search size={13} className="absolute left-2 top-1/2 -translate-y-1/2 text-muted" />
          <input type="search" className="field w-full !pl-7" placeholder={t('Search media')} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.stopPropagation()} /></div>
        <span className="w-24"><Select value={sort} onChange={setSort} options={[{ value: 'added', label: t('Added') }, { value: 'name', label: t('Name') }, { value: 'duration', label: t('Duration') }, { value: 'size', label: t('Size') }]} /></span>
      </div>
      {needsPermission && (
        <div className="m-2 rounded-md border border-warn/40 bg-warn/10 p-2 text-[12px]">
          {t('The browser needs your permission to reopen the project files.')}
          <button className="btn mt-1 w-full justify-center" onClick={() => void reconnectMedia().then((n) => useEditor.getState().toast(t('{0} files reconnected', n), 'success'))}><Link2 size={14} />{t('Reconnect files')}</button>
        </div>
      )}
      {offline > 0 && <p className="mx-2 mt-2 text-[12px] text-warn">{t('{0} files are offline. Import them again (same name) to relink.', offline)}</p>}
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {list.length === 0 && (
          <div className="mt-8 flex flex-col items-center gap-2 text-center text-muted">
            <Upload size={28} />
            <p>{t('Drop videos, audio, images, SRT/VTT subtitles or .cube LUTs here')}</p>
            <p className="text-[11px]">{t('Files are opened from your disk and never uploaded.')}</p>
          </div>
        )}
        <div className="grid grid-cols-2 gap-2">
          {list.map((m) => <MediaCard key={m.id} item={m} uses={usageMap.get(m.id) ?? 0} />)}
        </div>
      </div>
    </div>
  );
}

async function importDropped(dt: DataTransfer) {
  const items = [...dt.items].filter((i) => i.kind === 'file');
  const handles: (FileSystemFileHandle | undefined)[] = [];
  const files: File[] = [];
  for (const item of items) {
    const getHandle = (item as DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> }).getAsFileSystemHandle;
    let handle: FileSystemFileHandle | undefined;
    if (getHandle) { try { const h = await getHandle.call(item); if (h?.kind === 'file') handle = h as FileSystemFileHandle; } catch { /* not available */ } }
    const file = item.getAsFile();
    if (file) { files.push(file); handles.push(handle); }
  }
  await importFiles(files, handles);
}

function MediaCard({ item, uses }: { item: MediaItem; uses: number }) {
  const [thumb, setThumb] = useState<ImageBitmap | undefined>();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!item.file || item.status !== 'ready' || !(item.kind === 'video' || item.kind === 'image')) return;
    let alive = true;
    let ownedBitmap: ImageBitmap | undefined;
    if (item.kind === 'image') {
      void createImageBitmap(item.file, { resizeHeight: 90, resizeQuality: 'medium' }).then((bmp) => {
        if (!alive) { bmp.close(); return; }
        ownedBitmap = bmp;
        setThumb(bmp);
      }).catch(() => undefined);
      return () => { alive = false; ownedBitmap?.close(); };
    }
    const time = Math.min(1, (item.info?.duration ?? 0) / 2000);
    const check = () => {
      if (!alive || !item.file) return;
      const b = thumbnails(item.file, [time], 90, check).get(time);
      if (b) setThumb(b);
    };
    check();
    return () => { alive = false; };
  }, [item.file, item.status, item.kind, item.info?.duration]);
  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !thumb || thumb.width === 0 || thumb.height === 0) return;
    try {
      c.width = thumb.width; c.height = thumb.height;
      c.getContext('2d')!.drawImage(thumb, 0, 0);
    } catch {
      // Bitmap was evicted and closed before paint; keep previous canvas contents
    }
  }, [thumb]);
  const Icon = item.kind === 'audio' ? FileAudio : item.kind === 'image' ? FileImage : item.kind === 'lut' ? Palette : FileVideo;
  const info = item.info;
  const usable = item.status === 'ready';
  const details = [
    info?.width ? `${info.width}×${info.height}` : '',
    info?.fps ? `${info.fps.toFixed(info.fps % 1 ? 2 : 0)} fps` : '',
    info?.videoCodec ?? '', info?.audioCodec ?? '', item.size ? formatBytes(item.size) : '',
  ].filter(Boolean).join(' · ');
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
        <div className={`group relative flex cursor-default flex-col overflow-hidden rounded-md border ${usable ? 'border-grid hover:border-accent/60' : 'border-danger/50'} bg-panel2`}
          title={`${item.name}\n${details}${item.error ? `\n${item.error}` : ''}`} data-testid="media-item" data-name={item.name} data-status={item.status}
          onDoubleClick={() => usable && (item.kind === 'audio' ? addMusic(item.id, currentPlayheadMs()) : addToTimeline([item.id]))}
          draggable={usable} onDragStart={(e) => { e.dataTransfer.setData(MEDIA_DRAG_TYPE, item.id); e.dataTransfer.effectAllowed = 'copy'; }}>
          {/* Fixed 16:9 frame for every file: portrait or square pictures are letterboxed, never stretch the tile. */}
          <div className={`relative flex aspect-video shrink-0 items-center justify-center overflow-hidden ${thumb ? 'bg-black' : 'bg-black/40'}`}>
            {thumb ? <canvas ref={canvasRef} className="absolute inset-0 h-full w-full object-contain" /> : <Icon size={22} className="text-muted" />}
            {info?.duration ? <span className="absolute bottom-1 right-1 rounded bg-black/70 px-1 text-[10px] tabular-nums">{formatTime(info.duration, false)}</span> : null}
            {uses > 0 && <span className="absolute left-1 top-1 rounded bg-accent-fill px-1 text-[10px]" title={t('Used {0} times on the timeline', uses)}>{uses}</span>}
            {!usable && <span className="absolute inset-0 flex items-center justify-center bg-black/60 text-[11px] text-warn"><AlertTriangle size={14} className="mr-1" />{item.status === 'probing' ? t('Reading…') : item.status === 'error' ? t('Unsupported') : t('Offline')}</span>}
            {usable && item.kind !== 'lut' && (
              <span className="absolute right-1 top-1 hidden group-hover:block">
                <IconButton label={item.kind === 'audio' ? t('Add as music') : t('Add to timeline')} className="!h-6 !min-w-6 bg-black/70" onClick={() => (item.kind === 'audio' ? addMusic(item.id, currentPlayheadMs()) : addToTimeline([item.id]))}><Plus size={14} /></IconButton>
              </span>
            )}
          </div>
          <div className="truncate px-1.5 py-1 text-[11px]">{item.name}</div>
          {item.error && <div className="px-1.5 pb-1 text-[10px] leading-tight text-danger">{item.error}</div>}
        </div>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className="menu">
          {(item.kind === 'video' || item.kind === 'image') && <>
            <ContextMenu.Item className="menu-item" disabled={!usable} onSelect={() => addToTimeline([item.id])}>{t('Add to main track')}</ContextMenu.Item>
            <ContextMenu.Item className="menu-item" disabled={!usable} onSelect={() => addAsOverlay([item.id])}>{t('Add as overlay track at playhead')}</ContextMenu.Item>
          </>}
          {(item.kind === 'video' || item.kind === 'audio') && <ContextMenu.Item className="menu-item" disabled={!usable || !item.info?.hasAudio} onSelect={() => addMusic(item.id, currentPlayheadMs())}>{t('Add audio as music at playhead')}</ContextMenu.Item>}
          {item.kind === 'image' && <ContextMenu.Item className="menu-item" disabled={!usable} onSelect={() => useEditor.getState().apply((p) => ({ ...p, cover: { imagePath: item.path } }))}>{t('Use as MP4 cover image')}</ContextMenu.Item>}
          <ContextMenu.Separator className="menu-sep" />
          <ContextMenu.Item className="menu-item" onSelect={() => void pickAndImport()}>{t('Relink / replace file…')}</ContextMenu.Item>
          <ContextMenu.Item className="menu-item btn-danger" onSelect={() => void removeMedia(item.id)}>{t('Remove from project')}</ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

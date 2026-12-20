// Export dialog. Every option is checked against what this browser can actually encode before starting.
import { AlertTriangle, CheckCircle2, FileDown, Loader2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AudioCodec, VideoCodec } from 'mediabunny';
import { peakSourceRate, targetBitRate, keyFrameInterval } from '../../core/exportBitRate';
import { replacementImagePath } from '../../core/cover';
import { clipDuration } from '../../core/clipSpeed';
import { renderPlacements, speed, subtitleFiles } from '../../core/project';
import { visibleEnd } from '../../core/splitScreen';
import { even } from '../../core/geometry';
import type { ExportProgress, ExportResult } from '../../engine/exporter';
import { startExport, type ExportJob } from '../../engine/exportClient';
import { projectSize } from '../../engine/scene';
import { formatBytes, formatTime, t } from '../../i18n';
import { subtitleExport } from '../../state/actions';
import { mediaForPath, resolverFor, useEditor } from '../../state/store';
import { downloadBlob, Modal, NumberField, Row, Select, Toggle } from '../primitives';
import { makeCoverJpeg } from './cover';
import type { ResolvedMedia } from '../../engine/render';

type Format = 'mp4-avc' | 'mp4-hevc' | 'mp4-av1' | 'webm-vp9' | 'webm-av1';
const FORMATS: { id: Format; label: string; container: 'mp4' | 'webm'; video: VideoCodec; audio: AudioCodec }[] = [
  { id: 'mp4-avc', label: 'MP4 · H.264 + AAC', container: 'mp4', video: 'avc', audio: 'aac' },
  { id: 'mp4-hevc', label: 'MP4 · HEVC (H.265) + AAC', container: 'mp4', video: 'hevc', audio: 'aac' },
  { id: 'mp4-av1', label: 'MP4 · AV1 + AAC', container: 'mp4', video: 'av1', audio: 'aac' },
  { id: 'webm-vp9', label: 'WebM · VP9 + Opus', container: 'webm', video: 'vp9', audio: 'opus' },
  { id: 'webm-av1', label: 'WebM · AV1 + Opus', container: 'webm', video: 'av1', audio: 'opus' },
];
const RESOLUTIONS = [
  { id: 'project', label: 'Project' }, { id: '720', label: '720p' }, { id: '1080', label: '1080p' }, { id: '1440', label: '1440p' }, { id: '2160', label: '4K (2160p)' }, { id: 'custom', label: 'Custom' },
];
const ASPECTS = [
  { id: 'project', ratio: 0 }, { id: '16:9', ratio: 16 / 9 }, { id: '9:16', ratio: 9 / 16 }, { id: '1:1', ratio: 1 }, { id: '4:3', ratio: 4 / 3 }, { id: '21:9', ratio: 21 / 9 },
];
const FPS = [['24/1', '24'], ['25/1', '25'], ['30000/1001', '29.97'], ['30/1', '30'], ['50/1', '50'], ['60000/1001', '59.94'], ['60/1', '60']];

export function ExportDialog() {
  const open = useEditor((s) => s.dialog === 'export');
  const close = () => useEditor.getState().setDialog(null);
  const project = useEditor((s) => s.project);
  const media = useEditor((s) => s.media);
  const luts = useEditor((s) => s.luts);
  const name = useEditor((s) => s.projectName);
  const inPoint = useEditor((s) => s.inPoint), outPoint = useEditor((s) => s.outPoint);
  const [format, setFormat] = useState<Format>('mp4-avc');
  const [res, setRes] = useState('project');
  const [aspect, setAspect] = useState('project');
  const [custom, setCustom] = useState({ width: 1920, height: 1080 });
  const [fps, setFps] = useState(() => { const f = project.web?.frameRate; return f ? `${f.num}/${f.den}` : '30/1'; });
  const [quality, setQuality] = useState<'auto' | 'high' | 'medium' | 'low' | 'custom'>('auto');
  const [mbps, setMbps] = useState(8);
  const [audioOn, setAudioOn] = useState(true);
  const [burn, setBurn] = useState(true);
  const [sidecar, setSidecar] = useState(false);
  const [useRange, setUseRange] = useState(false);
  const [support, setSupport] = useState<Record<string, { video: boolean; audio: boolean } | undefined>>({});
  const [job, setJob] = useState<ExportJob | null>(null);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [outcome, setOutcome] = useState<{ status: string; result?: ExportResult; error?: string; file?: Blob; fileName: string; where?: string } | null>(null);
  const startedAt = useRef(0);

  const base = useMemo(() => projectSize(project, (path) => { const m = mediaForPath(media, path); return m?.info?.width ? { width: m.info.width, height: m.info.height! } : undefined; }), [project, media]);
  const size = useMemo(() => {
    if (res === 'custom') return { width: even(custom.width), height: even(custom.height) };
    const ratio = aspect === 'project' ? base.width / base.height : ASPECTS.find((a) => a.id === aspect)!.ratio;
    if (res === 'project') {
      if (aspect === 'project') return { width: even(base.width), height: even(base.height) };
      const short = Math.min(base.width, base.height);
      return ratio >= 1 ? { width: even(short * ratio), height: even(short) } : { width: even(short), height: even(short / ratio) };
    }
    const short = Number(res);
    return ratio >= 1 ? { width: even(short * ratio), height: even(short) } : { width: even(short), height: even(short / ratio) };
  }, [res, aspect, custom, base]);
  const fmt = FORMATS.find((f) => f.id === format)!;
  const range = useRange && (inPoint !== undefined || outPoint !== undefined) ? { start: inPoint ?? 0, end: Math.min(project.duration, outPoint ?? project.duration) } : undefined;
  const durationMs = ((range ? range.end - range.start : project.duration) / speed(project));
  const still = !!replacementImagePath(project.cover);
  const autoBitrate = useMemo(() => {
    const spans = renderPlacements(project).map((pl) => ({ start: pl.start, end: visibleEnd(project, pl), rate: mediaForPath(media, pl.clip.path)?.info?.videoBitrate ?? 0 }));
    return targetBitRate(size.width, size.height, false, peakSourceRate(spans), still);
  }, [project, media, size, still]);
  const pixels = size.width * size.height;
  const videoBitrate = quality === 'auto' ? autoBitrate : quality === 'high' ? Math.round(pixels * 5) : quality === 'medium' ? Math.round(pixels * 2.5) : quality === 'low' ? Math.round(pixels * 1.2) : Math.round(mbps * 1e6);
  const audioBitrate = fmt.audio === 'aac' ? 192_000 : 160_000;
  const hasAudioSource = project.backgroundMusic?.length || renderPlacements(project).some((pl) => mediaForPath(media, pl.clip.path)?.info?.hasAudio);
  const estimate = ((videoBitrate + (audioOn ? audioBitrate : 0)) * durationMs) / 8000;
  const hasSubs = project.cues.length > 0;

  // Capability checks for every format at the chosen size.
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void import('../../engine/exporter').then(({ checkSupport }) =>
      Promise.all(FORMATS.map(async (f) => [f.id, await checkSupport({ width: size.width, height: size.height, videoCodec: f.video, audioCodec: f.audio, videoBitrate, audioBitrate })] as const))
    ).then((list) => { if (alive) setSupport(Object.fromEntries(list)); });
    return () => { alive = false; };
  }, [open, size.width, size.height, videoBitrate, audioBitrate]);

  // Pre-flight problems.
  const problems: string[] = [];
  const warnings: string[] = [];
  const used = renderPlacements(project).map((pl) => pl.clip.path).concat((project.backgroundMusic ?? []).map((m) => m.path));
  for (const path of new Set(used)) {
    const m = mediaForPath(media, path);
    if (!m?.file) problems.push(t('Missing media: {0}', path.split(/[\\/]/).pop() ?? path));
    else if (m.info?.hasAudio && m.info.canDecodeAudio === false && audioOn) warnings.push(t('{0}: its audio codec cannot be decoded here and will be silent.', m.name));
    else if (m.info?.hdr) warnings.push(t('{0} is HDR: exported as SDR.', m.name));
  }
  const s = support[format];
  if (s && !s.video) problems.push(t('This browser cannot encode {0} at {1}×{2}. Choose another format or a smaller size.', fmt.video.toUpperCase(), size.width, size.height));
  if (s && audioOn && !s.audio) problems.push(t('This browser cannot encode {0} audio.', fmt.audio.toUpperCase()));
  if (!audioOn && hasAudioSource) warnings.push(t('Audio is turned off: the exported file will be silent.'));
  if (durationMs <= 0) problems.push(t('Nothing to export'));
  const fileName = `${(name || 'video').replace(/[\\/:*?"<>|]+/g, '_')}.${fmt.container}`;

  const start = async (toFile: boolean) => {
    let destination: Parameters<typeof startExport>[0]['destination'];
    if (toFile) {
      try {
        const handle = await (window as unknown as { showSaveFilePicker: (o: object) => Promise<FileSystemFileHandle> }).showSaveFilePicker({
          suggestedName: fileName, types: [{ description: fmt.container.toUpperCase(), accept: { [fmt.container === 'mp4' ? 'video/mp4' : 'video/webm']: [`.${fmt.container}`] } }],
        });
        destination = { kind: 'handle', handle };
      } catch { return; }
    } else destination = 'getDirectory' in (navigator.storage ?? {}) ? { kind: 'opfs', name: `${Date.now()}-${fileName}` } : { kind: 'memory', name: fileName };
    const resolver = resolverFor(media, luts);
    const mediaMap = new Map<string, ResolvedMedia>();
    for (const path of new Set([...used, ...(project.cover?.imagePath ? [project.cover.imagePath] : [])])) { const r = resolver.media(path); if (r) mediaMap.set(path, r); }
    const lutMap = new Map(Object.entries(luts));
    for (const pl of renderPlacements(project)) if (pl.clip.look?.path) { const c = resolver.lut?.(pl.clip.look.path); if (c) lutMap.set(pl.clip.look.path, c); }
    const [num, den] = fps.split('/').map(Number);
    const cover = fmt.container === 'mp4' && project.cover ? await makeCoverJpeg(project, resolver, size).catch(() => undefined) : undefined;
    setOutcome(null); setProgress(null);
    startedAt.current = performance.now();
    const j = startExport({
      project, media: mediaMap, luts: lutMap, destination, onProgress: setProgress,
      preferMainThread: useEditor.getState().prefs.compositor === 'canvas2d',
      settings: {
        width: size.width, height: size.height, fps: { num, den }, container: fmt.container, videoCodec: fmt.video, audioCodec: audioOn ? fmt.audio : 'none',
        videoBitrate, audioBitrate, keyFrameSeconds: keyFrameInterval(still), burnSubtitles: burn && hasSubs, range, cover,
        compositor: useEditor.getState().prefs.compositor,
      },
    });
    setJob(j);
    const r = await j.done;
    setJob(null);
    setOutcome({ ...r, fileName });
    if (r.status === 'done') {
      if (sidecar) for (const f of subtitleFiles(project)) { const { name: n, text } = subtitleExport('srt', f.language); downloadBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }), n); }
      if (r.file) downloadBlob(r.file, fileName);
    }
  };

  const elapsed = progress ? progress.elapsedMs / 1000 : 0;
  const ratio = progress ? progress.frame / progress.frames : 0;
  const eta = ratio > 0.02 ? elapsed / ratio - elapsed : undefined;
  const realtime = progress && elapsed > 0 ? progress.outputMs / 1000 / elapsed : 0;

  return (
    <Modal open={open} onClose={() => { if (!job) close(); }} title={t('Export video')} width="w-[640px]" testId="export-dialog" footer={job ? (
      <button className="btn btn-danger" onClick={() => job.cancel()} data-testid="export-cancel">{t('Cancel export')}</button>
    ) : (<>
      <span className="mr-auto text-[12px] text-muted">{t('Estimated size ≈ {0}', formatBytes(estimate))}</span>
      {'showSaveFilePicker' in window && <button className="btn" disabled={problems.length > 0} onClick={() => void start(true)} data-testid="export-to-file"><FileDown size={15} />{t('Save to file…')}</button>}
      <button className="btn btn-primary" disabled={problems.length > 0} onClick={() => void start(false)} data-testid="export-start">{t('Export and download')}</button>
    </>)}>
      <fieldset disabled={!!job} className="grid grid-cols-2 gap-x-6 gap-y-1">
        <div>
          <Row label={t('Format')}><Select value={format} testId="export-format" onChange={setFormat} options={FORMATS.map((f) => ({ value: f.id, label: `${f.label}${support[f.id] && !support[f.id]!.video ? ` (${t('not supported')})` : ''}`, disabled: support[f.id] ? !support[f.id]!.video : false }))} /></Row>
          <Row label={t('Resolution')}><Select value={res} testId="export-resolution" onChange={setRes} options={RESOLUTIONS.map((r) => ({ value: r.id, label: r.id === 'project' ? t('Project ({0}×{1})', base.width, base.height) : r.id === 'custom' ? t('Custom') : r.label }))} /></Row>
          {res === 'custom' && <Row label={t('Size')}><NumberField value={custom.width} min={64} max={7680} step={2} onChange={(v) => setCustom({ ...custom, width: v })} />×<NumberField value={custom.height} min={64} max={4320} step={2} onChange={(v) => setCustom({ ...custom, height: v })} /></Row>}
          {res !== 'custom' && <Row label={t('Aspect')}><Select value={aspect} testId="export-aspect" onChange={setAspect} options={ASPECTS.map((a) => ({ value: a.id, label: a.id === 'project' ? t('Project') : a.id }))} /></Row>}
          <Row label={t('Frame rate')}><Select value={fps} testId="export-fps" onChange={setFps} options={FPS.map(([v, l]) => ({ value: v, label: `${l} fps` }))} /></Row>
          <Row label={t('Quality')}><Select value={quality} onChange={setQuality} options={[{ value: 'auto', label: t('Match sources (recommended)') }, { value: 'high', label: t('High') }, { value: 'medium', label: t('Medium') }, { value: 'low', label: t('Small file') }, { value: 'custom', label: t('Custom bitrate') }]} /></Row>
          {quality === 'custom' && <Row label={t('Bitrate')}><NumberField value={mbps} min={0.2} max={200} step={0.5} suffix="Mbit/s" onChange={setMbps} /></Row>}
        </div>
        <div className="flex flex-col gap-1.5 pt-1">
          <Toggle label={t('Include audio')} checked={audioOn} onChange={setAudioOn} testId="export-audio" />
          <Toggle label={t('Burn in subtitles')} checked={burn && hasSubs} onChange={setBurn} testId="export-burn" />
          <Toggle label={t('Also download SRT files')} checked={sidecar} onChange={setSidecar} />
          <Toggle label={t('Only the in/out range')} checked={useRange} onChange={setUseRange} />
          <p className="text-[12px] text-muted">{size.width}×{size.height} · {(videoBitrate / 1e6).toFixed(1)} Mbit/s · {formatTime(durationMs, false)}</p>
          <p className="text-[11px] text-faint">{t('SDR 8-bit output (BT.709). HDR and 10-bit export are not offered.')}</p>
        </div>
      </fieldset>
      {(problems.length > 0 || warnings.length > 0) && !job && (
        <div className="mt-3 flex flex-col gap-1" data-testid="export-problems">
          {problems.map((p) => <p key={p} className="flex items-start gap-1 text-[12px] text-danger"><AlertTriangle size={14} className="mt-0.5 shrink-0" />{p}</p>)}
          {warnings.map((p) => <p key={p} className="flex items-start gap-1 text-[12px] text-warn"><AlertTriangle size={14} className="mt-0.5 shrink-0" />{p}</p>)}
        </div>
      )}
      {job && (
        <div className="mt-4" data-testid="export-progress">
          <div className="h-2 overflow-hidden rounded bg-input"><div className="h-full bg-accent transition-[width]" style={{ width: `${(ratio * 100).toFixed(1)}%` }} /></div>
          <p className="mt-2 flex items-center gap-2 text-[12px] text-muted">
            <Loader2 size={14} className="animate-spin" />
            {progress ? t('Frame {0} / {1} · {2}× real time · {3} written', progress.frame, progress.frames, realtime.toFixed(2), formatBytes(progress.bytes)) : t('Preparing…')}
            {eta !== undefined && <span className="ml-auto">{t('About {0} left', formatTime(eta * 1000, false))}</span>}
          </p>
        </div>
      )}
      {outcome && (
        <div className="mt-4 rounded-md border border-grid p-3 text-[12px]" data-testid="export-outcome" data-status={outcome.status}>
          {outcome.status === 'done' && outcome.result && <>
            <p className="flex items-center gap-1 text-accent"><CheckCircle2 size={15} />{t('Export finished: {0}', outcome.fileName)}</p>
            <p className="mt-1 text-muted">{t('{0} frames · {1} · {2} in {3} ({4}, {5} compositor)', outcome.result.frames, formatTime(outcome.result.durationMs, false), formatBytes(outcome.result.bytes), formatTime(outcome.result.elapsedMs, false), outcome.where === 'worker' ? t('worker') : t('main thread'), outcome.result.compositor)}</p>
            {outcome.result.audioWarnings.length > 0 && <p className="mt-1 text-warn">{t('Some audio could not be decoded: {0}', outcome.result.audioWarnings.join('; '))}</p>}
            {outcome.file && <button className="btn mt-2" onClick={() => downloadBlob(outcome.file!, outcome.fileName)}><FileDown size={14} />{t('Download again')}</button>}
          </>}
          {outcome.status === 'cancelled' && <p className="text-muted">{t('Export cancelled. The partial file was removed.')}</p>}
          {outcome.status === 'error' && <p className="text-danger">{t('Export failed: {0}', describeError(outcome.error ?? ''))}</p>}
        </div>
      )}
      <p className="mt-3 text-[11px] text-faint">{t('Rendering and encoding run in this browser. The video is written directly to your disk; nothing is uploaded.')}</p>
      <p className="sr-only">{clipDuration.name}</p>
    </Modal>
  );
}

function describeError(e: string): string {
  if (e.startsWith('media-missing:')) return t('missing media ({0})', e.slice(14).split('|').map((p) => p.split(/[\\/]/).pop()).join(', '));
  if (e.startsWith('video-codec-unsupported:')) return t('the {0} encoder is not available', e.split(':')[1]);
  if (e.startsWith('audio-codec-unsupported:')) return t('the {0} audio encoder is not available', e.split(':')[1]);
  return e;
}

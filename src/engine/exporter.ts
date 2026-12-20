// Offline export: renders every frame with the shared FrameRenderer, mixes audio with the shared mixer and
// encodes with WebCodecs through Mediabunny (never MediaRecorder). Runs in a worker (OffscreenCanvas) when the
// browser allows it, otherwise on the main thread. Output is streamed to a file (File System Access or OPFS)
// with positioned writes, so long exports never sit in memory.
import {
  AudioSample, AudioSampleSource, CanvasSource, Mp4OutputFormat, Output, StreamTarget, WebMOutputFormat,
  canEncodeAudio, canEncodeVideo, type AudioCodec, type StreamTargetChunk, type VideoCodec,
} from 'mediabunny';
import type { Project } from '../core/types';
import { speed } from '../core/project';
import { validate } from '../core/validate';
import { AudioReaders, mixOutput, OUTPUT_RATE } from './audio';
import { createCompositor } from './compositor';
import { ensureFonts } from './fonts';
import { MediaInputs } from './frames';
import { FrameRenderer, type MediaResolver } from './render';
import { fontRequests } from './subtitleRenderer';

export type ContainerKind = 'mp4' | 'webm';

export interface ExportSettings {
  width: number;
  height: number;
  fps: { num: number; den: number };
  container: ContainerKind;
  videoCodec: VideoCodec;
  /** 'none' exports a silent file (only when the project has no audio or the user chose so explicitly). */
  audioCodec: AudioCodec | 'none';
  videoBitrate: number;
  audioBitrate: number;
  keyFrameSeconds: number;
  burnSubtitles: boolean;
  /** Timeline range to export (ms); defaults to the whole project. */
  range?: { start: number; end: number };
  /** JPEG cover art embedded in MP4. */
  cover?: Uint8Array;
  /** Force the Canvas 2D compositor (diagnostics / no WebGL2). */
  compositor?: 'auto' | 'canvas2d';
}

export interface ExportProgress { frame: number; frames: number; outputMs: number; durationMs: number; bytes: number; elapsedMs: number }

export interface ExportResult { frames: number; durationMs: number; bytes: number; elapsedMs: number; videoCodec: string; audioCodec: string; compositor: string; audioWarnings: string[] }

export class ExportCancelled extends Error { constructor() { super('cancelled'); } }

export interface ByteSink {
  write(position: number, data: Uint8Array): Promise<void> | void;
  close(): Promise<void> | void;
  abort(): Promise<void> | void;
}

let aacRegistered: Promise<void> | undefined;
/** Make AAC encodable everywhere: native WebCodecs AAC when available, else the lazily loaded WASM encoder. */
export function ensureAac(): Promise<void> {
  aacRegistered ??= (async () => {
    if (await canEncodeAudio('aac')) return;
    const { registerAacEncoder } = await import('@mediabunny/aac-encoder');
    registerAacEncoder();
  })();
  return aacRegistered;
}

export async function checkSupport(s: Pick<ExportSettings, 'width' | 'height' | 'videoCodec' | 'audioCodec' | 'videoBitrate' | 'audioBitrate'>): Promise<{ video: boolean; audio: boolean }> {
  const video = await canEncodeVideo(s.videoCodec, { width: s.width, height: s.height, bitrate: s.videoBitrate }).catch(() => false);
  let audio = true;
  if (s.audioCodec !== 'none') {
    if (s.audioCodec === 'aac') await ensureAac().catch(() => undefined);
    audio = await canEncodeAudio(s.audioCodec, { numberOfChannels: 2, sampleRate: OUTPUT_RATE, bitrate: s.audioBitrate }).catch(() => false);
  }
  return { video, audio };
}

export async function runExport(project: Project, resolver: MediaResolver, settings: ExportSettings, sink: ByteSink,
  onProgress: (p: ExportProgress) => void, isCancelled: () => boolean): Promise<ExportResult> {
  validate(project);
  const started = performance.now();
  const { width: W, height: H, fps } = settings;
  if (W % 2 || H % 2 || W < 2 || H < 2) throw new Error('Output dimensions must be even');
  const s = speed(project);
  const range = settings.range ?? { start: 0, end: project.duration };
  const outStart = range.start / s;
  const durationMs = (range.end - range.start) / s;
  const frameSeconds = fps.den / fps.num;
  const frames = Math.max(1, Math.ceil((durationMs / 1000) / frameSeconds - 1e-6));

  const support = await checkSupport(settings);
  if (!support.video) throw new Error(`video-codec-unsupported:${settings.videoCodec}`);
  if (!support.audio) throw new Error(`audio-codec-unsupported:${settings.audioCodec}`);

  if (settings.burnSubtitles) await ensureFonts(fontRequests(project));

  const canvas = new OffscreenCanvas(W, H);
  const sharedInputs = new MediaInputs();
  const compositor = createCompositor(canvas, settings.compositor ?? 'auto', false);
  const renderer = new FrameRenderer(compositor, resolver, false, sharedInputs, false);
  const readers = new AudioReaders(resolver, sharedInputs, false);
  let bytes = 0;
  let planarScratch = new Float32Array(0);
  let lastProgressTs = 0;
  const writable = new WritableStream<StreamTargetChunk>({
    async write(chunk) { await sink.write(chunk.position, chunk.data); bytes = Math.max(bytes, chunk.position + chunk.data.byteLength); },
  });
  const output = new Output({
    format: settings.container === 'mp4' ? new Mp4OutputFormat({ fastStart: false }) : new WebMOutputFormat(),
    target: new StreamTarget(writable, { chunked: true, chunkSize: 8 * 1024 * 1024 }),
  });
  const video = new CanvasSource(canvas, {
    codec: settings.videoCodec, bitrate: settings.videoBitrate, keyFrameInterval: settings.keyFrameSeconds, latencyMode: 'quality',
  });
  output.addVideoTrack(video);
  let audio: AudioSampleSource | undefined;
  if (settings.audioCodec !== 'none') {
    audio = new AudioSampleSource({ codec: settings.audioCodec, bitrate: settings.audioBitrate });
    output.addAudioTrack(audio);
  }
  if (settings.cover && settings.container === 'mp4') output.setMetadataTags({ images: [{ data: settings.cover, mimeType: 'image/jpeg', kind: 'coverFront' }] });
  const audioWarnings = new Set<string>();
  let finished = false;
  try {
    await output.start();
    let audioDone = 0; // output ms (relative to export start) already encoded
    const AUDIO_CHUNK = 1000;
    const pumpAudio = async (untilMs: number) => {
      if (!audio) return;
      while (audioDone < Math.min(untilMs, durationMs)) {
        const to = Math.min(durationMs, audioDone + AUDIO_CHUNK);
        const { data, errors } = await mixOutput(project, readers, outStart + audioDone, outStart + to, true);
        errors.forEach((e) => audioWarnings.add(e));
        const n = data[0].length;
        if (n > 0) {
          const needed = n * 2;
          if (planarScratch.length < needed) planarScratch = new Float32Array(needed);
          planarScratch.set(data[0], 0);
          planarScratch.set(data[1], n);
          const sample = new AudioSample({ data: planarScratch.subarray(0, needed), format: 'f32-planar', numberOfChannels: 2, sampleRate: OUTPUT_RATE, timestamp: audioDone / 1000 });
          await audio.add(sample);
          sample.close();
        }
        audioDone = to;
      }
    };
    for (let i = 0; i < frames; i++) {
      if (isCancelled()) throw new ExportCancelled();
      const t = i * frameSeconds; // output seconds from export start (exact rational step)
      const timelineMs = (outStart + t * 1000) * s;
      await pumpAudio((t + 1) * 1000);
      const result = await renderer.render(project, Math.min(timelineMs, range.end - 0.001), W, H, { subtitles: settings.burnSubtitles, frameMs: frameSeconds * 1000 });
      if (result.missing.length) throw new Error(`media-missing:${[...new Set(result.missing)].join('|')}`);
      const duration = Math.min(frameSeconds, durationMs / 1000 - t);
      await video.add(t, Math.max(duration, 1e-4));
      const now = performance.now();
      if (i === 0 || i === frames - 1 || now - lastProgressTs >= 120) {
        lastProgressTs = now;
        onProgress({ frame: i + 1, frames, outputMs: t * 1000, durationMs, bytes, elapsedMs: now - started });
      }
    }
    await pumpAudio(durationMs);
    if (isCancelled()) throw new ExportCancelled();
    await output.finalize();
    await sink.close();
    finished = true;
    return {
      frames, durationMs, bytes, elapsedMs: performance.now() - started, videoCodec: settings.videoCodec, audioCodec: settings.audioCodec,
      compositor: compositor.capabilities.backend, audioWarnings: [...audioWarnings],
    };
  } finally {
    if (!finished) {
      await output.cancel().catch(() => undefined);
      await sink.abort();
    }
    renderer.dispose();
    readers.dispose();
    sharedInputs.dispose();
  }
}

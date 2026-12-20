/// <reference lib="webworker" />
// Media analysis off the main thread: timeline thumbnails, waveform peaks and beat detection.
// Audio is streamed through the decoder; only the reduced results are kept (peaks: 100 per second).
import { AudioSampleSink, CanvasSink } from 'mediabunny';
import { analyzeBeats } from '../core/beat';
import { openInput } from '../media/probe';

export type AnalysisRequest =
  | { id: number; type: 'thumbs'; file: Blob; times: number[]; height: number }
  | { id: number; type: 'waveform'; file: Blob }
  | { id: number; type: 'beats'; file: Blob; start: number; end: number };

export const PEAKS_PER_SECOND = 100;

async function thumbs(file: Blob, times: number[], height: number) {
  const input = openInput(file);
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return [];
    const w = await track.getDisplayWidth(), h = await track.getDisplayHeight();
    const width = Math.max(2, Math.round((height * w) / h));
    const sink = new CanvasSink(track, { width, height, fit: 'cover', poolSize: 0 });
    const out: { time: number; bitmap: ImageBitmap }[] = [];
    let i = 0;
    for await (const wrapped of sink.canvasesAtTimestamps(times)) {
      const time = times[i++];
      if (!wrapped) continue;
      out.push({ time, bitmap: await createImageBitmap(wrapped.canvas as OffscreenCanvas) });
    }
    return out;
  } finally {
    input.dispose();
  }
}

/** Streams the whole audio track: max |sample| per 10 ms bucket, mono. */
async function waveform(file: Blob, post: (partial: { peaks: Float32Array; duration: number }) => void) {
  const input = openInput(file);
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track || !(await track.canDecode())) return { peaks: new Float32Array(0), duration: 0 };
    const duration = await input.computeDuration();
    const peaks = new Float32Array(Math.max(1, Math.ceil(duration * PEAKS_PER_SECOND)));
    const sink = new AudioSampleSink(track);
    let lastPost = performance.now();
    let tmp = new Float32Array(0);
    for await (const sample of sink.samples()) {
      const n = sample.numberOfFrames, rate = sample.sampleRate;
      if (tmp.length < n) tmp = new Float32Array(n);
      for (let c = 0; c < Math.min(2, sample.numberOfChannels); c++) {
        sample.copyTo(tmp, { planeIndex: c, format: 'f32-planar' });
        for (let i = 0; i < n; i++) {
          const bucket = Math.floor((sample.timestamp + i / rate) * PEAKS_PER_SECOND);
          if (bucket >= 0 && bucket < peaks.length) { const v = Math.abs(tmp[i]); if (v > peaks[bucket]) peaks[bucket] = v; }
        }
      }
      sample.close();
      if (performance.now() - lastPost > 400) { post({ peaks: peaks.slice(), duration }); lastPost = performance.now(); }
    }
    return { peaks, duration };
  } finally {
    input.dispose();
  }
}

/** Mono 22.05 kHz signal of [start, end) seconds for the beat detector. */
async function beats(file: Blob, start: number, end: number) {
  const input = openInput(file);
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) return undefined;
    const rate = 22050;
    const mono = new Float32Array(Math.max(1, Math.ceil((end - start) * rate)));
    const sink = new AudioSampleSink(track);
    let tmp = new Float32Array(0);
    for await (const sample of sink.samples(start, end)) {
      const n = sample.numberOfFrames, sr = sample.sampleRate, ch = Math.min(2, sample.numberOfChannels);
      if (tmp.length < n) tmp = new Float32Array(n);
      for (let c = 0; c < ch; c++) {
        sample.copyTo(tmp, { planeIndex: c, format: 'f32-planar' });
        for (let i = 0; i < n; i++) {
          const j = Math.floor((sample.timestamp - start + i / sr) * rate);
          if (j >= 0 && j < mono.length) mono[j] += tmp[i] / ch;
        }
      }
      sample.close();
    }
    return analyzeBeats(mono, rate);
  } finally {
    input.dispose();
  }
}

self.onmessage = async (e: MessageEvent<AnalysisRequest>) => {
  const m = e.data;
  try {
    if (m.type === 'thumbs') {
      const result = await thumbs(m.file, m.times, m.height);
      self.postMessage({ id: m.id, result }, { transfer: result.map((r) => r.bitmap) });
    } else if (m.type === 'waveform') {
      const result = await waveform(m.file, (partial) => self.postMessage({ id: m.id, partial }));
      self.postMessage({ id: m.id, result });
    } else if (m.type === 'beats') {
      self.postMessage({ id: m.id, result: await beats(m.file, m.start, m.end) ?? null });
    }
  } catch (error) {
    self.postMessage({ id: m.id, error: error instanceof Error ? error.message : String(error) });
  }
};

// Unified MediaResourceManager & Decoded Picture Sources for the compositor.
// - Shared demuxer + cached track handles per Blob (shared between FrameRenderer and AudioReaders)
// - Latest-Request-Wins coalescing & generation cancellation for rapid timeline scrubbing
// - Strict VideoSample / ImageBitmap lifecycle tracking and guaranteed .close() on every path
// - Stable frameId on FrameImage so WebGL2 skips redundant texImage2D uploads on repeated frames
import { Input, VideoSampleSink, type InputAudioTrack, type InputVideoTrack, type VideoSample } from 'mediabunny';
import { openInput } from '../media/probe';
import { perfMonitor } from '../perf/monitor';
import type { FrameImage, Rotation } from './compositor';
import { memoryBudget } from './memoryBudget';

export interface PictureSource {
  /** Picture at a source time in seconds (holds the first/last frame outside the media). */
  frameAt(seconds: number): Promise<FrameImage | null>;
  /** Estimated RGBA byte footprint of frames currently held by this source. */
  residentBytes?(): number;
  close(): void;
}

/** Live resource counts (no content), used by diagnostics and the memory-cleanup test. */
export const resourceStats = { openInputs: 0, pictureSources: 0, liveVideoFrames: 0 };
(globalThis as { __vewStats?: typeof resourceStats }).__vewStats = resourceStats;

interface SharedInputEntry {
  input: Input;
  refs: number;
  videoTrack?: Promise<InputVideoTrack | null>;
  audioTrack?: Promise<InputAudioTrack | null>;
}

/** Shared demuxer & track registry per file (reused across multiple clips AND across video + audio). */
export class MediaInputs {
  private inputs = new Map<Blob, SharedInputEntry>();

  acquire(file: Blob): Input {
    let entry = this.inputs.get(file);
    if (!entry) {
      entry = { input: openInput(file), refs: 0 };
      this.inputs.set(file, entry);
      resourceStats.openInputs++;
    }
    entry.refs++;
    return entry.input;
  }

  getPrimaryVideoTrack(file: Blob): Promise<InputVideoTrack | null> {
    let entry = this.inputs.get(file);
    if (!entry) {
      this.acquire(file);
      entry = this.inputs.get(file)!;
    }
    entry.videoTrack ??= entry.input.getPrimaryVideoTrack();
    return entry.videoTrack;
  }

  getPrimaryAudioTrack(file: Blob): Promise<InputAudioTrack | null> {
    let entry = this.inputs.get(file);
    if (!entry) {
      this.acquire(file);
      entry = this.inputs.get(file)!;
    }
    entry.audioTrack ??= entry.input.getPrimaryAudioTrack();
    return entry.audioTrack;
  }

  release(file: Blob): void {
    const entry = this.inputs.get(file);
    if (!entry) return;
    if (--entry.refs <= 0) {
      entry.input.dispose();
      this.inputs.delete(file);
      resourceStats.openInputs = Math.max(0, resourceStats.openInputs - 1);
    }
  }

  dispose(): void {
    for (const { input } of this.inputs.values()) {
      input.dispose();
      resourceStats.openInputs = Math.max(0, resourceStats.openInputs - 1);
    }
    this.inputs.clear();
  }
}

let sourceSeq = 0;
let globalPendingDecodes = 0;

function updatePendingDecodes(delta: 1 | -1) {
  globalPendingDecodes = Math.max(0, globalPendingDecodes + delta);
  perfMonitor.setTaskCounters({ pendingDecodeRequests: globalPendingDecodes, decoderQueueSize: globalPendingDecodes });
}

export class VideoPictureSource implements PictureSource {
  private readonly sourceId = `v${++sourceSeq}`;
  private acquired = false;
  private track?: Promise<InputVideoTrack | null>;
  private sink?: VideoSampleSink;
  private iterator?: AsyncGenerator<VideoSample, void, unknown>;
  private current?: VideoSample;
  private next?: VideoSample | null;
  private queue: Promise<unknown> = Promise.resolve();
  private latestReqSeq = 0;
  private closed = false;

  constructor(private inputs: MediaInputs, private file: Blob, private optimizeForLatency = true, private trackTelemetry = true) {
    resourceStats.pictureSources++;
    if (trackTelemetry) perfMonitor.trackResource('decoders', 1);
  }

  private holdSample(sample: VideoSample | undefined): VideoSample | undefined {
    if (sample) {
      resourceStats.liveVideoFrames++;
      if (this.trackTelemetry) perfMonitor.trackResource('videoFrames', 1);
    }
    return sample;
  }

  private releaseSample(sample: VideoSample | null | undefined): void {
    if (!sample) return;
    try { sample.close(); } catch { /* already closed */ }
    resourceStats.liveVideoFrames = Math.max(0, resourceStats.liveVideoFrames - 1);
    if (this.trackTelemetry) perfMonitor.trackResource('videoFrames', -1);
  }

  residentBytes(): number {
    let bytes = 0;
    if (this.current) bytes += this.current.displayWidth * this.current.displayHeight * 4;
    if (this.next) bytes += this.next.displayWidth * this.next.displayHeight * 4;
    return bytes;
  }

  private async ensure(): Promise<VideoSampleSink | null> {
    if (this.sink) return this.sink;
    if (!this.acquired) {
      this.inputs.acquire(this.file);
      this.acquired = true;
    }
    this.track ??= this.inputs.getPrimaryVideoTrack(this.file);
    const track = await this.track;
    if (!track || this.closed) return null;
    this.sink = new VideoSampleSink(track, { optimizeForLatency: this.optimizeForLatency });
    return this.sink;
  }

  private image(sample: VideoSample): FrameImage {
    const rotation = (((sample.rotation % 360) + 360) % 360) as Rotation;
    const frameId = `${this.sourceId}@${sample.timestamp.toFixed(6)}`;
    return {
      get source() { return sample.toCanvasImageSource(); },
      width: sample.displayWidth,
      height: sample.displayHeight,
      rotation,
      frameId,
    } as FrameImage;
  }

  private async restart(seconds: number, reqSeq: number) {
    const prevIter = this.iterator;
    this.iterator = undefined;
    await prevIter?.return().catch(() => undefined);
    this.releaseSample(this.current);
    this.releaseSample(this.next);
    this.current = undefined;
    this.next = undefined;
    if (this.closed || reqSeq !== this.latestReqSeq) return;

    const sink = await this.ensure();
    if (!sink || this.closed || reqSeq !== this.latestReqSeq) return;

    const iter = sink.samples(Math.max(0, seconds));
    this.iterator = iter;
    const first = await iter.next();
    if (this.closed || reqSeq !== this.latestReqSeq) {
      if (!first.done && first.value) try { first.value.close(); } catch { /* ignore */ }
      await iter.return().catch(() => undefined);
      if (this.iterator === iter) this.iterator = undefined;
      return;
    }
    this.current = first.done ? undefined : this.holdSample(first.value);
    if (!this.current) {
      // Past the end of the media: hold the last frame.
      const last = await sink.getSample(Math.max(0, seconds));
      if (this.closed || reqSeq !== this.latestReqSeq) {
        if (last) try { last.close(); } catch { /* ignore */ }
        return;
      }
      this.current = last ? this.holdSample(last) : undefined;
      this.next = null;
      return;
    }
    const second = await iter.next();
    if (this.closed || reqSeq !== this.latestReqSeq) {
      if (!second.done && second.value) try { second.value.close(); } catch { /* ignore */ }
      return;
    }
    this.next = second.done ? null : (this.holdSample(second.value) ?? null);
  }

  frameAt(seconds: number): Promise<FrameImage | null> {
    if (this.closed) return Promise.resolve(null);
    const reqSeq = ++this.latestReqSeq;
    if (this.trackTelemetry) updatePendingDecodes(1);

    const run = this.queue.then(async () => {
      try {
        if (this.closed) return null;
        // Latest-Request-Wins: skip superseded queued requests immediately without decoding!
        if (reqSeq !== this.latestReqSeq) {
          if (this.trackTelemetry) perfMonitor.recordCancelledRequest(1);
          return null;
        }
        const cur = this.current;
        const end = (s: VideoSample) => s.timestamp + Math.max(s.duration, 1e-3);
        if (cur && seconds >= cur.timestamp - 1e-4 && (this.next ? seconds < this.next.timestamp : seconds < end(cur) || this.next === null)) {
          return this.image(cur);
        }
        if (cur && this.next && seconds >= this.next.timestamp && seconds - cur.timestamp < 2.5) {
          while (this.next && seconds >= this.next.timestamp) {
            if (this.closed || reqSeq !== this.latestReqSeq) {
              if (this.trackTelemetry) perfMonitor.recordCancelledRequest(1);
              return null;
            }
            this.releaseSample(this.current);
            this.current = this.next;
            this.next = undefined;
            const step = await this.iterator!.next();
            if (this.closed || reqSeq !== this.latestReqSeq) {
              if (!step.done && step.value) try { step.value.close(); } catch { /* ignore */ }
              if (this.trackTelemetry) perfMonitor.recordCancelledRequest(1);
              return null;
            }
            this.next = step.done ? null : (this.holdSample(step.value) ?? null);
          }
          return this.current ? this.image(this.current) : null;
        }
        if (cur && this.next === null && seconds >= cur.timestamp) return this.image(cur);
        await this.restart(seconds, reqSeq);
        if (this.closed || reqSeq !== this.latestReqSeq) return null;
        return this.current ? this.image(this.current) : null;
      } finally {
        if (this.trackTelemetry) updatePendingDecodes(-1);
      }
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.latestReqSeq++;
    resourceStats.pictureSources = Math.max(0, resourceStats.pictureSources - 1);
    if (this.trackTelemetry) perfMonitor.trackResource('decoders', -1);
    void this.queue.then(async () => {
      await this.iterator?.return().catch(() => undefined);
      this.iterator = undefined;
      this.releaseSample(this.current);
      this.releaseSample(this.next);
      this.current = undefined;
      this.next = undefined;
      if (this.acquired) {
        this.acquired = false;
        this.inputs.release(this.file);
      }
    });
  }
}

export class ImagePictureSource implements PictureSource {
  private readonly sourceId = `i${++sourceSeq}`;
  private bitmap?: Promise<ImageBitmap>;
  private bytes = 0;
  private closed = false;

  constructor(private file: Blob, private trackTelemetry = true) {}

  residentBytes(): number {
    return this.bytes;
  }

  async frameAt(): Promise<FrameImage | null> {
    if (this.closed) return null;
    if (!this.bitmap) {
      this.bitmap = createImageBitmap(this.file, { imageOrientation: 'from-image' }).then((b) => {
        if (this.closed) { b.close(); throw new Error('closed'); }
        this.bytes = b.width * b.height * 4;
        if (this.trackTelemetry) perfMonitor.trackResource('imageBitmaps', 1);
        return b;
      });
    }
    const b = await this.bitmap;
    return { source: b, width: b.width, height: b.height, rotation: 0, frameId: this.sourceId };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const p = this.bitmap;
    this.bitmap = undefined;
    this.bytes = 0;
    if (p) {
      void p.then((b) => {
        b.close();
        if (this.trackTelemetry) perfMonitor.trackResource('imageBitmaps', -1);
      }).catch(() => undefined);
    }
  }
}

/** Update MemoryBudgetManager with total resident decoded frame bytes across active sources. */
export function reportFrameCacheBytes(bytes: number): void {
  memoryBudget.setBucket('frame', bytes);
}

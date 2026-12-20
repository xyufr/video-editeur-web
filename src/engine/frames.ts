// Decoded pictures for the compositor. Each timeline clip gets its own decoder (a Mediabunny VideoSampleSink),
// read sequentially while playing or exporting and by seeking while scrubbing. Only a couple of frames per
// clip are kept alive; every VideoSample is closed as soon as it is replaced, which keeps GPU memory bounded.
import { Input, VideoSampleSink, type InputVideoTrack, type VideoSample } from 'mediabunny';
import { openInput } from '../media/probe';
import type { FrameImage, Rotation } from './compositor';

export interface PictureSource {
  /** Picture at a source time in seconds (holds the first/last frame outside the media). */
  frameAt(seconds: number): Promise<FrameImage | null>;
  close(): void;
}

/** Shared demuxer per file (sinks for several clips of the same file reuse it). */
/** Live resource counts (no content), used by diagnostics and the memory-cleanup test. */
export const resourceStats = { openInputs: 0, pictureSources: 0 };
(globalThis as { __vewStats?: typeof resourceStats }).__vewStats = resourceStats;

export class MediaInputs {
  private inputs = new Map<Blob, { input: Input; refs: number }>();
  acquire(file: Blob): Input {
    let entry = this.inputs.get(file);
    if (!entry) { entry = { input: openInput(file), refs: 0 }; this.inputs.set(file, entry); resourceStats.openInputs++; }
    entry.refs++;
    return entry.input;
  }
  release(file: Blob): void {
    const entry = this.inputs.get(file);
    if (!entry) return;
    if (--entry.refs <= 0) { entry.input.dispose(); this.inputs.delete(file); resourceStats.openInputs--; }
  }
  dispose(): void {
    for (const { input } of this.inputs.values()) { input.dispose(); resourceStats.openInputs--; }
    this.inputs.clear();
  }
}

export class VideoPictureSource implements PictureSource {
  private track?: Promise<InputVideoTrack | null>;
  private sink?: VideoSampleSink;
  private iterator?: AsyncGenerator<VideoSample, void, unknown>;
  private current?: VideoSample;
  private next?: VideoSample | null;
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(private inputs: MediaInputs, private file: Blob, private optimizeForLatency = true) { resourceStats.pictureSources++; }

  private async ensure(): Promise<VideoSampleSink | null> {
    if (this.sink) return this.sink;
    this.track ??= this.inputs.acquire(this.file).getPrimaryVideoTrack();
    const track = await this.track;
    if (!track || this.closed) return null;
    this.sink = new VideoSampleSink(track, { optimizeForLatency: this.optimizeForLatency });
    return this.sink;
  }

  private image(sample: VideoSample): FrameImage {
    const rotation = (((sample.rotation % 360) + 360) % 360) as Rotation;
    return {
      get source() { return sample.toCanvasImageSource(); },
      width: sample.displayWidth, height: sample.displayHeight, rotation,
    } as FrameImage;
  }

  private async restart(seconds: number) {
    await this.iterator?.return();
    this.current?.close(); this.next?.close();
    this.current = undefined; this.next = undefined;
    const sink = await this.ensure();
    if (!sink) return;
    this.iterator = sink.samples(Math.max(0, seconds));
    const first = await this.iterator.next();
    this.current = first.done ? undefined : first.value;
    if (!this.current) {
      // Past the end of the media: hold the last frame.
      this.current = (await sink.getSample(Math.max(0, seconds))) ?? undefined;
      this.next = null;
      return;
    }
    const second = await this.iterator.next();
    this.next = second.done ? null : second.value;
  }

  frameAt(seconds: number): Promise<FrameImage | null> {
    const run = this.queue.then(async () => {
      if (this.closed) return null;
      const cur = this.current;
      const end = (s: VideoSample) => s.timestamp + Math.max(s.duration, 1e-3);
      if (cur && seconds >= cur.timestamp - 1e-4 && (this.next ? seconds < this.next.timestamp : seconds < end(cur) || this.next === null)) return this.image(cur);
      if (cur && this.next && seconds >= this.next.timestamp && seconds - cur.timestamp < 2.5) {
        while (this.next && seconds >= this.next.timestamp) {
          this.current?.close();
          this.current = this.next;
          const step = await this.iterator!.next();
          this.next = step.done ? null : step.value;
        }
        return this.current ? this.image(this.current) : null;
      }
      if (cur && this.next === null && seconds >= cur.timestamp) return this.image(cur);
      await this.restart(seconds);
      return this.current ? this.image(this.current) : null;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    resourceStats.pictureSources--;
    void this.queue.then(async () => {
      await this.iterator?.return();
      this.current?.close(); this.next?.close();
      this.current = undefined; this.next = undefined;
      if (this.track) this.inputs.release(this.file);
    });
  }
}

export class ImagePictureSource implements PictureSource {
  private bitmap?: Promise<ImageBitmap>;
  constructor(private file: Blob) {}
  async frameAt(): Promise<FrameImage | null> {
    this.bitmap ??= createImageBitmap(this.file, { imageOrientation: 'from-image' });
    const b = await this.bitmap;
    return { source: b, width: b.width, height: b.height, rotation: 0 };
  }
  close(): void { void this.bitmap?.then((b) => b.close()).catch(() => undefined); }
}

// Typed main-thread adapter around the Whisper small WebGPU worker. One worker (one GPU session) serves a whole
// transcription job; requests carry unique ids, a timeout and an optional AbortSignal and run one at a time.
// A timeout, a cancel, a crash or a lost GPU device terminates the worker; the next request starts a fresh one
// (the model is reloaded from local storage). release() frees the GPU memory before translation starts, and an
// idle worker is unloaded after a few minutes. The stored model is never deleted here.
import { managerFor } from '../models/manager';
import { modelBase, WHISPER_SMALL } from '../models/registry';
import { memoryBudget } from '../../engine/memoryBudget';
import { taskScheduler } from '../../engine/scheduler';
import { perfMonitor } from '../../perf/monitor';
import type { WhisperDevice, WhisperLang, WhisperMode, WhisperRequest, WhisperResponse, WhisperSegment } from '../../workers/whisper.worker';

export type { WhisperDevice, WhisperMode } from '../../workers/whisper.worker';
/** Human description of where each graph runs (never claims the GPU for CPU work). */
export const deviceLabel = (d: WhisperDevice) => (d === 'webgpu+wasm' ? 'GPU encoder (WebGPU FP16) + CPU decoder (WASM)' : 'CPU (WebAssembly)');

export class AsrError extends Error {
  constructor(message: string, readonly code: 'unsupported' | 'not-installed' | 'corrupted' | 'device-lost' | 'timeout' | 'cancelled' | 'crashed' | 'failed', readonly parts: string[] = []) { super(message); }
}

type Payload = WhisperRequest extends infer R ? R extends unknown ? Omit<R, 'id'> : never : never;

interface Pending { resolve: (r: WhisperResponse) => void; reject: (e: Error) => void; progress?: (loaded: number, total: number) => void; timer: ReturnType<typeof setTimeout> }

export interface WhisperOptions { loadTimeoutMs?: number; timeoutMs?: number; idleMs?: number; base?: string; createWorker?: () => Worker }

export class WhisperProvider {
  readonly id = WHISPER_SMALL.id;
  private worker?: Worker;
  private pending = new Map<string, Pending>();
  private seq = 0;
  private loaded = false;
  private mode?: WhisperMode;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private readonly opts: Required<Omit<WhisperOptions, 'createWorker'>> & Pick<WhisperOptions, 'createWorker'>;
  onCorrupted?: (parts: string[]) => void;
  /** Model load time of the current session (ms), for diagnostics. */
  loadMs?: number;
  private audioProcessedSec = 0;

  constructor(options: WhisperOptions = {}) {
    this.opts = { loadTimeoutMs: 300_000, timeoutMs: 300_000, idleMs: 3 * 60_000, base: modelBase(WHISPER_SMALL), ...options };
  }

  isLoaded(mode: WhisperMode = 'gpu') { return this.loaded && this.mode === mode; }

  private spawn(): Worker {
    if (this.worker) return this.worker;
    const w = this.opts.createWorker?.() ?? new Worker(new URL('../../workers/whisper.worker.ts', import.meta.url), { type: 'module', name: 'whisper' });
    w.onmessage = (e: MessageEvent<WhisperResponse>) => {
      const p = this.pending.get(e.data.id);
      if (!p) return;
      if (e.data.type === 'loading') { p.progress?.(e.data.loaded, e.data.total); return; }
      this.pending.delete(e.data.id);
      clearTimeout(p.timer);
      if (e.data.type === 'error') {
        const err = new AsrError(e.data.error, e.data.code ?? 'failed', e.data.parts);
        if (err.code === 'corrupted') this.onCorrupted?.(err.parts);
        if (err.code === 'device-lost') perfMonitor.updateAi({ gpuDeviceLost: true, state: 'error', whisperStatus: 'Device Lost' });
        if (err.code === 'device-lost' || err.code === 'corrupted') this.terminate(new AsrError(err.message, err.code));
        p.reject(err);
      } else p.resolve(e.data);
    };
    w.onerror = (e) => { e.preventDefault?.(); this.terminate(new AsrError(e.message || 'The speech recognition worker failed to start', 'crashed')); };
    this.worker = w;
    perfMonitor.trackWorker('ai', 1);
    return w;
  }

  private call(payload: Payload, timeoutMs: number, signal?: AbortSignal, progress?: (loaded: number, total: number) => void, transfer: Transferable[] = []): Promise<WhisperResponse> {
    if (signal?.aborted) return Promise.reject(new AsrError('cancelled', 'cancelled'));
    clearTimeout(this.idleTimer);
    const w = this.spawn();
    const id = `w${++this.seq}`;
    return new Promise<WhisperResponse>((resolve, reject) => {
      const timer = setTimeout(() => this.terminate(new AsrError('Speech recognition timed out', 'timeout')), timeoutMs);
      const onAbort = () => this.terminate(new AsrError('cancelled', 'cancelled'));
      signal?.addEventListener('abort', onAbort, { once: true });
      this.pending.set(id, {
        resolve: (r) => { signal?.removeEventListener('abort', onAbort); resolve(r); },
        reject: (e) => { signal?.removeEventListener('abort', onAbort); reject(e); },
        progress, timer,
      });
      w.postMessage({ ...payload, id }, transfer);
    }).finally(() => this.scheduleIdle());
  }

  private scheduleIdle() {
    clearTimeout(this.idleTimer);
    if (this.opts.idleMs > 0 && this.worker && !this.pending.size) this.idleTimer = setTimeout(() => void this.release(), this.opts.idleMs);
  }

  /** Real capability check inside a worker (WebGPU adapter and shader-f16). */
  async probe(): Promise<{ webgpu: boolean; fp16: boolean; adapter?: string }> {
    const r = await this.call({ type: 'probe' }, 20_000);
    if (r.type !== 'capabilities') throw new AsrError('Unexpected answer', 'failed');
    return { webgpu: r.webgpu, fp16: r.fp16, adapter: r.adapter };
  }

  /** Loads the model from local storage onto the GPU. */
  async initialize(mode: WhisperMode = 'gpu', onProgress?: (loaded: number, total: number) => void, signal?: AbortSignal): Promise<number> {
    perfMonitor.updateAi({
      state: 'loading',
      whisperBackend: mode === 'gpu' ? 'WebGPU + WASM' : 'WASM CPU',
      whisperStatus: 'Loading',
      whisperLoadProgressPct: 0,
      modelCacheStatus: 'cached',
    });
    const r = await this.call({ type: 'load', base: this.opts.base, mode }, this.opts.loadTimeoutMs, signal, (loaded, total) => {
      onProgress?.(loaded, total);
      perfMonitor.updateAi({ whisperLoadProgressPct: total > 0 ? Math.round((loaded / total) * 100) : 0 });
    });
    if (r.type !== 'ready') throw new AsrError('Unexpected answer', 'failed');
    if (!this.loaded) void managerFor(WHISPER_SMALL).touch();
    this.loaded = true;
    this.mode = mode;
    this.loadMs = r.ms;
    memoryBudget.setBucket('ai', WHISPER_SMALL.bytesHint);
    perfMonitor.updateAi({
      state: 'idle',
      whisperStatus: 'Ready',
      whisperLoadProgressPct: 100,
      whisperLoadMs: r.ms,
      gpuDeviceLost: false,
    });
    return r.ms;
  }

  /** Transcribes one window of 16 kHz mono audio. The buffer is transferred (pass a copy to keep the original). */
  async transcribe(audio: Float32Array, offset: number, language: WhisperLang | 'auto', mode: WhisperMode = 'gpu', signal?: AbortSignal, onProgress?: (loaded: number, total: number) => void): Promise<{ segments: WhisperSegment[]; language?: WhisperLang; ms: number; device: WhisperDevice }> {
    const audioDurationSec = audio.length / 16000;
    if (!this.loaded || this.mode !== mode) await this.initialize(mode, onProgress, signal);
    taskScheduler.setAiRunning(true);
    perfMonitor.updateAi({ state: 'transcribing', whisperStatus: 'Transcribing' });
    try {
      const r = await this.call({ type: 'transcribe', base: this.opts.base, mode, audio, offset, language }, this.opts.timeoutMs, signal, undefined, [audio.buffer]);
      if (r.type !== 'result') throw new AsrError('Unexpected answer', 'failed');
      this.audioProcessedSec += audioDurationSec;
      const rtf = r.ms > 0 ? audioDurationSec / (r.ms / 1000) : null;
      perfMonitor.updateAi({
        state: 'idle',
        whisperStatus: 'Ready',
        whisperInferenceMs: r.ms,
        whisperRealtimeFactor: rtf,
        audioProcessedSec: this.audioProcessedSec,
      });
      return { segments: r.segments, language: r.language, ms: r.ms, device: r.device };
    } finally {
      taskScheduler.setAiRunning(false);
    }
  }

  /** Frees the GPU session and the worker (the next request reloads from local storage). */
  async release(): Promise<void> {
    clearTimeout(this.idleTimer);
    if (!this.worker) return;
    if (this.loaded && !this.pending.size) await this.call({ type: 'dispose' }, 10_000).catch(() => {});
    this.terminate(new AsrError('cancelled', 'cancelled'));
  }

  /** Stops everything at once. */
  terminate(reason = new AsrError('cancelled', 'cancelled')) {
    clearTimeout(this.idleTimer);
    if (this.worker) {
      this.worker.terminate();
      perfMonitor.trackWorker('ai', -1);
    }
    this.worker = undefined;
    this.loaded = false;
    memoryBudget.setBucket('ai', 0);
    taskScheduler.setAiRunning(false);
    perfMonitor.updateAi({ state: 'idle', whisperStatus: 'Idle', whisperLoadProgressPct: null });
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(reason); }
    this.pending.clear();
  }
}

let shared: WhisperProvider | undefined;
export function whisperProvider(): WhisperProvider {
  if (!shared) {
    shared = new WhisperProvider();
    shared.onCorrupted = (parts) => void managerFor(WHISPER_SMALL).markCorrupted(parts);
  }
  return shared;
}

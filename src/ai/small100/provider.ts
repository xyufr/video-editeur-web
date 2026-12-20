// Typed main-thread adapter around the SMaLL-100 worker. One worker (one model instance) serves every
// subtitle; requests are queued and sent one at a time, each with a unique id, a timeout and an optional
// AbortSignal. A timeout, a cancel or a crash terminates the worker; the next request starts a fresh one
// (the model is then reloaded from local storage). The worker is unloaded after a period without requests;
// that frees memory and never deletes the stored model.
import type { Small100Request, Small100Response } from '../../workers/small100.worker';
import { memoryBudget } from '../../engine/memoryBudget';
import { taskScheduler } from '../../engine/scheduler';
import { perfMonitor } from '../../perf/monitor';
import { small100Manager } from './download';
import { isSmall100Lang, small100Base, SMALL100_BYTES_HINT, SMALL100_ID } from './meta';

export interface TranslationResult { id: string; text: string; unknown: number; truncated: boolean; ms: number; /** the model looped and its output was dropped or repaired */ repeated?: boolean }

export interface TranslationProvider {
  readonly id: string;
  initialize(onProgress?: (loaded: number, total: number) => void, signal?: AbortSignal): Promise<void>;
  translate(text: string, source: string, target: string, signal?: AbortSignal): Promise<TranslationResult>;
  dispose(): Promise<void>;
}

export class ProviderError extends Error {
  constructor(message: string, readonly code: 'not-installed' | 'corrupted' | 'timeout' | 'cancelled' | 'crashed' | 'failed' | 'busy', readonly parts: string[] = []) { super(message); }
}

interface Job {
  req: Small100Request;
  resolve: (r: Small100Response) => void;
  reject: (e: Error) => void;
  progress?: (loaded: number, total: number) => void;
  signal?: AbortSignal;
  timeoutMs: number;
}

type ActiveJob = Job & { timer?: ReturnType<typeof setTimeout>; onAbort?: () => void };

export interface Small100Options {
  /** Most queued requests (bounded memory). */
  maxQueue?: number;
  /** Per-request timeout once sent (translation only). */
  timeoutMs?: number;
  /** Timeout for loading the model into memory. */
  loadTimeoutMs?: number;
  /** Unload the worker after this long without requests (0 = never). */
  idleMs?: number;
  base?: string;
  createWorker?: () => Worker;
}

export class Small100Provider implements TranslationProvider {
  readonly id = SMALL100_ID;
  private worker?: Worker;
  private loaded = false;
  private queue: Job[] = [];
  private active?: ActiveJob;
  private seq = 0;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private readonly opts: Required<Omit<Small100Options, 'createWorker'>> & Pick<Small100Options, 'createWorker'>;
  /** Bounded LRU cache for identical translation requests (zero accuracy loss, skips duplicate WASM runs). */
  private cache = new Map<string, Omit<TranslationResult, 'id'>>();
  private cacheHits = 0;
  private static readonly MAX_CACHE = 2000;
  /** Called when the worker reports corrupted chunks (the download manager repairs only those). */
  onCorrupted?: (parts: string[]) => void;
  /** Called whenever the in-memory state changes (loaded / unloaded). */
  onState?: (loaded: boolean) => void;

  constructor(options: Small100Options = {}) {
    this.opts = { maxQueue: 2000, timeoutMs: 60_000, loadTimeoutMs: 300_000, idleMs: 5 * 60_000, base: small100Base(), ...options };
  }

  get isLoaded() { return this.loaded; }

  private spawn(): Worker {
    if (this.worker) return this.worker;
    const w = this.opts.createWorker?.() ?? new Worker(new URL('../../workers/small100.worker.ts', import.meta.url), { type: 'module', name: 'small100' });
    w.onmessage = (e: MessageEvent<Small100Response>) => this.onMessage(e.data);
    w.onerror = (e) => { e.preventDefault?.(); this.crash(new ProviderError(e.message || 'The translation worker failed to start', 'crashed')); };
    w.onmessageerror = () => this.crash(new ProviderError('The translation worker sent an unreadable message', 'crashed'));
    this.worker = w;
    perfMonitor.trackWorker('ai', 1);
    return w;
  }

  private onMessage(m: Small100Response) {
    const job = this.active;
    if (!job || m.id !== job.req.id) return; // late answer for a request that timed out or was cancelled
    if (m.type === 'loading') { job.progress?.(m.loaded, m.total); return; }
    this.finish();
    if (m.type === 'error') {
      if (m.code === 'corrupted') { this.onCorrupted?.(m.parts ?? []); this.terminate(); }
      job.reject(new ProviderError(m.error, m.code ?? 'failed', m.parts));
    } else {
      if (!this.loaded) { this.loaded = true; this.onState?.(true); }
      job.resolve(m);
    }
    this.pump();
  }

  private finish() {
    const job = this.active;
    if (!job) return;
    clearTimeout(job.timer);
    if (job.onAbort) job.signal?.removeEventListener('abort', job.onAbort);
    this.active = undefined;
  }

  private crash(err: ProviderError) {
    const job = this.active;
    this.finish();
    this.terminate();
    job?.reject(err);
    this.pump();
  }

  private terminate() {
    if (this.worker) {
      this.worker.terminate();
      perfMonitor.trackWorker('ai', -1);
    }
    this.worker = undefined;
    memoryBudget.setBucket('ai', 0);
    taskScheduler.setAiRunning(false);
    perfMonitor.updateAi({ state: 'idle', pendingTranslationTasks: 0 });
    if (this.loaded) { this.loaded = false; this.onState?.(false); }
  }

  private pump() {
    if (this.active) return;
    let job = this.queue.shift();
    while (job?.signal?.aborted) { job.reject(new ProviderError('cancelled', 'cancelled')); job = this.queue.shift(); }
    if (!job) {
      taskScheduler.setAiRunning(false);
      perfMonitor.updateAi({ state: 'idle', pendingTranslationTasks: 0 });
      this.armIdle();
      return;
    }
    clearTimeout(this.idleTimer);
    taskScheduler.setAiRunning(true);
    perfMonitor.updateAi({ state: job.req.type === 'init' ? 'loading' : 'translating', pendingTranslationTasks: this.queue.length + 1 });
    const w = this.spawn();
    const active: ActiveJob = { ...job };
    // Loading the model takes longer than translating one subtitle.
    const timeout = this.loaded ? job.timeoutMs : Math.max(job.timeoutMs, this.opts.loadTimeoutMs);
    active.timer = setTimeout(() => this.crash(new ProviderError(`Translation timed out after ${Math.round(timeout / 1000)} s`, 'timeout')), timeout);
    if (job.signal) {
      // A running inference cannot be interrupted inside WASM: cancel terminates the worker.
      active.onAbort = () => this.crash(new ProviderError('cancelled', 'cancelled'));
      job.signal.addEventListener('abort', active.onAbort, { once: true });
    }
    this.active = active;
    w.postMessage(job.req);
  }

  private armIdle() {
    clearTimeout(this.idleTimer);
    if (this.opts.idleMs > 0 && this.worker) this.idleTimer = setTimeout(() => { if (!this.active && !this.queue.length) this.terminate(); }, this.opts.idleMs);
  }

  private enqueue(req: Small100Request, signal: AbortSignal | undefined, progress?: (l: number, t: number) => void): Promise<Small100Response> {
    if (signal?.aborted) return Promise.reject(new ProviderError('cancelled', 'cancelled'));
    if (this.queue.length >= this.opts.maxQueue) return Promise.reject(new ProviderError('Too many translation requests queued', 'busy'));
    return new Promise((resolve, reject) => {
      this.queue.push({ req, resolve, reject, progress, signal, timeoutMs: this.opts.timeoutMs });
      this.pump();
    });
  }

  /** Loads the model from local storage into the worker (no network for model data). */
  async initialize(onProgress?: (loaded: number, total: number) => void, signal?: AbortSignal): Promise<void> {
    if (this.loaded && this.worker) return;
    perfMonitor.updateAi({ state: 'loading', modelCacheStatus: 'cached', wasmThreads: 1 });
    await this.enqueue({ type: 'init', id: `init-${++this.seq}`, base: this.opts.base }, signal, onProgress);
    memoryBudget.setBucket('ai', SMALL100_BYTES_HINT);
  }

  /** Direct translation of one short text; `target` selects the output language (no pivot language). */
  async translate(text: string, source: string, target: string, signal?: AbortSignal): Promise<TranslationResult> {
    if (signal?.aborted) throw new ProviderError('cancelled', 'cancelled');
    if (!isSmall100Lang(source) || !isSmall100Lang(target)) throw new ProviderError(`SMaLL-100 does not support ${source}→${target}`, 'failed');
    const id = `t-${++this.seq}`;
    const cacheKey = `${source}|${target}|${text}`;
    const hit = this.cache.get(cacheKey);
    if (hit) {
      // LRU touch
      this.cache.delete(cacheKey);
      this.cache.set(cacheKey, hit);
      this.cacheHits++;
      perfMonitor.updateAi({ translationCacheHits: this.cacheHits });
      return { id, ...hit, ms: 0 };
    }
    const r = await this.enqueue({ type: 'translate', id, base: this.opts.base, text, lang: target }, signal);
    if (r.type !== 'result') throw new ProviderError('Unexpected worker response', 'failed');
    const result: TranslationResult = { id, text: r.text, unknown: r.unknown, truncated: r.truncated, repeated: r.repeated, ms: r.ms };
    if (!r.repeated && !r.truncated && r.text.trim()) {
      if (this.cache.size >= Small100Provider.MAX_CACHE) {
        const oldest = this.cache.keys().next().value;
        if (oldest !== undefined) this.cache.delete(oldest);
      }
      this.cache.set(cacheKey, { text: r.text, unknown: r.unknown, truncated: r.truncated, repeated: r.repeated, ms: r.ms });
    }
    const sentencesPerSec = r.ms > 0 ? 1000 / r.ms : null;
    // Rough token count estimate: CJK chars ~1 token each, Latin words ~1.3 tokens each
    const estTokens = Math.max(1, target === 'zh' ? r.text.length : Math.round(r.text.split(/\s+/).length * 1.3));
    const tokensPerSec = r.ms > 0 ? (estTokens / r.ms) * 1000 : null;
    perfMonitor.updateAi({
      translationSpeedMsPerCue: r.ms,
      translationSentencesPerSec: sentencesPerSec,
      translationTokensPerSec: tokensPerSec,
      translationCacheHits: this.cacheHits,
      pendingTranslationTasks: this.queue.length,
    });
    return result;
  }

  /** Cancels everything queued, terminates the worker and frees its memory (the stored model stays). */
  async dispose(): Promise<void> {
    clearTimeout(this.idleTimer);
    this.cache.clear();
    this.cacheHits = 0;
    const pending = [...this.queue];
    this.queue = [];
    for (const j of pending) j.reject(new ProviderError('cancelled', 'cancelled'));
    if (this.active) this.crash(new ProviderError('cancelled', 'cancelled'));
    this.terminate();
  }
}

let shared: Small100Provider | undefined;
/** The app-wide provider (a single model instance by default). */
export function small100Provider(): Small100Provider {
  if (!shared) {
    shared = new Small100Provider();
    // Corrupted chunks found while loading are marked so Repair downloads only them.
    shared.onCorrupted = (parts) => void small100Manager().markCorrupted(parts);
  }
  return shared;
}

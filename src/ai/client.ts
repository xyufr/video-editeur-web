// Main-thread side of local AI. Audio is mixed from the timeline in bounded chunks (30 s with 5 s overlap),
// sent to the worker one at a time, and the overlapping results are reconciled with the native rules.
import { reconcileChunks, timedTextToCues, type TimedText } from '../core/subtitles';
import type { Cue, Language, Project } from '../core/types';
import { AudioReaders, mixTimeline } from '../engine/audio';
import { taskScheduler } from '../engine/scheduler';
import { t } from '../i18n';
import type { MediaResolver } from '../engine/render';
import { perfMonitor } from '../perf/monitor';
import type { AiRequest, AiResponse } from '../workers/ai.worker';
import { translationRoute, type LangCode, type Variant } from './catalog';
import { WHISPER_SMALL } from './models/registry';
import { deviceLabel, whisperProvider } from './whisper/provider';

const CHUNK_S = 30;
const OVERLAP_S = 5;
const RATE = 16000;

type Req = AiRequest extends infer R ? R extends unknown ? Omit<R, 'id'> : never : never;

class AiWorker {
  private worker: Worker;
  private nextId = 1;
  private pending = new Map<number, { resolve: (r: AiResponse) => void; reject: (e: Error) => void; progress?: (r: Extract<AiResponse, { type: 'progress' }>) => void }>();
  constructor(readonly variant: Variant) {
    this.worker = new Worker(new URL('../workers/ai.worker.ts', import.meta.url), { type: 'module' });
    perfMonitor.trackWorker('ai', 1);
    this.worker.onmessage = (e: MessageEvent<AiResponse>) => {
      const p = this.pending.get(e.data.id);
      if (!p) return;
      if (e.data.type === 'progress') { p.progress?.(e.data); return; }
      this.pending.delete(e.data.id);
      if (e.data.type === 'error') p.reject(new Error(e.data.message)); else p.resolve(e.data);
    };
    this.worker.onerror = (e) => { for (const p of this.pending.values()) p.reject(new Error(e.message || 'AI worker crashed')); this.pending.clear(); };
  }
  call(req: Req, progress?: (r: Extract<AiResponse, { type: 'progress' }>) => void, transfer: Transferable[] = []): Promise<Extract<AiResponse, { type: 'result' }>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (r: AiResponse) => void, reject, progress });
      this.worker.postMessage({ ...req, id }, transfer);
    });
  }
  terminate() {
    this.worker.terminate();
    perfMonitor.trackWorker('ai', -1);
    for (const p of this.pending.values()) p.reject(new Error('cancelled'));
    this.pending.clear();
  }
}

let shared: AiWorker | undefined;
function worker(variant: Variant): AiWorker {
  // The ONNX Runtime build is chosen per worker (WebGPU needs the asyncify build), so switch workers if needed.
  if (shared && shared.variant !== variant) { shared.terminate(); shared = undefined; }
  shared ??= new AiWorker(variant);
  return shared;
}
/** Stops any running AI job immediately; the next job starts a fresh worker (and reloads the model). */
export function cancelAi() { shared?.terminate(); shared = undefined; whisperProvider().terminate(); }
/** Frees the self-hosted Whisper GPU session (before loading the translation model). */
export const releaseWhisper = () => whisperProvider().release();

export interface AiProgress { stage: 'audio' | 'loading' | 'transcribing' | 'translating'; done: number; total: number; detail?: string }

/** Language label from the text itself (used when Whisper detects the language automatically). */
export function guessTextLanguage(text: string): LangCode {
  const han = (text.match(/[\u3400-\u9fff]/g) ?? []).length;
  if (han > text.replace(/\s/g, '').length * 0.3) return 'zh';
  const words = text.toLowerCase().match(/[\p{L}']+/gu) ?? [];
  const fr = new Set(['le', 'la', 'les', 'de', 'des', 'du', 'et', 'est', 'un', 'une', 'je', 'vous', 'nous', 'que', 'qui', 'pas', 'pour', 'dans', 'ce', 'c\'est', 'il', 'elle', 'on', 'avec', 'mais', 'sur', 'à']);
  const en = new Set(['the', 'and', 'is', 'of', 'to', 'a', 'in', 'that', 'it', 'you', 'i', 'we', 'this', 'for', 'with', 'are', 'was', 'not', 'on', 'but', 'have', 'be']);
  let f = 0, e = 0;
  for (const w of words) { if (fr.has(w)) f++; if (en.has(w)) e++; }
  return f >= e ? 'fr' : 'en';
}

export interface TranscribeOptions {
  model: string;
  variant: Variant;
  language: LangCode | 'auto';
  /** Part of the timeline to transcribe (ms); the whole timeline when absent. */
  range?: { start: number; end: number };
}

/** Transcribes the main video audio of the project (music excluded) to cues in timeline time. */
export async function transcribeProject(p: Project, resolver: MediaResolver, options: TranscribeOptions, onProgress: (p: AiProgress) => void): Promise<{ cues: Cue[]; language: Language; backend: string; audioErrors: string[] }> {
  const speechOnly: Project = { ...p, backgroundMusic: [] };
  const sources = [...(p.videoClips ?? []).map((c) => c.path), ...(p.videoLayers ?? []).map((l) => l.clip.path)];
  if (!sources.length) throw new Error(t('There is no video or audio on the timeline'));
  const offline = [...new Set(sources.filter((path) => !resolver.media(path)).map((path) => path.split('/').pop()))];
  if (offline.length === new Set(sources).size) throw new Error(t('The media is offline: {0}. Import the files again to relink them.', offline.join(', ')));
  const readers = new AudioReaders(resolver);
  // The self-hosted Whisper small runs in its own WebGPU worker; the other models in the Transformers.js worker.
  const selfHosted = options.model === WHISPER_SMALL.id;
  const w = selfHosted ? undefined : worker(options.variant);
  const asr = selfHosted ? whisperProvider() : undefined;
  const duration = p.duration;
  const from = Math.max(0, Math.min(duration, options.range?.start ?? 0));
  const until = Math.max(from, Math.min(duration, options.range?.end ?? duration));
  const chunks: TimedText[][] = [];
  const step = (CHUNK_S - OVERLAP_S) * 1000;
  const total = Math.max(1, Math.ceil(Math.max(1, until - from - OVERLAP_S * 1000) / step));
  const errors = new Set<string>();
  let backend = '';
  // 'auto': Whisper identifies the language on the first chunk with sound; later chunks reuse it.
  let detected: LangCode | undefined = options.language === 'auto' ? undefined : options.language;
  try {
    for (let i = 0, start = from; start < until; i++, start += step) {
      await taskScheduler.yieldIfBusy(3);
      onProgress({ stage: 'audio', done: i, total });
      const end = Math.min(until, start + CHUNK_S * 1000);
      const { data, errors: e } = await mixTimeline(speechOnly, readers, start, end, RATE);
      e.forEach((x) => errors.add(x));
      const mono = new Float32Array(data[0].length);
      for (let k = 0; k < mono.length; k++) mono[k] = (data[0][k] + data[1][k]) * 0.5;
      onProgress({ stage: 'transcribing', done: i, total });
      if (asr) {
        const mode = options.variant === 'webgpu' ? 'gpu' : 'cpu';
        if (!asr.isLoaded(mode)) onProgress({ stage: 'loading', done: i, total });
        const r = await asr.transcribe(mono, start / 1000, detected ?? 'auto', mode, undefined, (loaded, all) => onProgress({ stage: 'loading', done: i, total, detail: `${Math.round((loaded / all) * 100)}%` }));
        backend = `Whisper small FP16 · ${deviceLabel(r.device)}`;
        detected ??= r.language;
        chunks.push(r.segments);
      } else {
        const r = await w!.call({ type: 'transcribe', model: options.model, variant: options.variant, audio: mono, offset: start / 1000, language: detected ?? 'auto' }, (pr) => onProgress({ stage: pr.stage === 'loading' ? 'loading' : 'transcribing', done: i, total }), [mono.buffer]);
        backend = r.backend;
        detected ??= r.language;
        chunks.push(r.segments?.[0] ?? []);
      }
      if (end >= until) break;
    }
  } finally {
    readers.dispose();
  }
  onProgress({ stage: 'transcribing', done: total, total });
  const segments = reconcileChunks(chunks);
  const language: Language = detected ?? (options.language === 'auto' ? guessTextLanguage(segments.map((s) => s.text).join(' ')) : options.language);
  return { cues: timedTextToCues(segments, language, until).filter((c) => c.end > from), language, backend, audioErrors: [...errors] };
}

/** Translates cue texts in order. The result has exactly one entry per input (empty when the model returned nothing). */
export async function translateTexts(texts: string[], from: LangCode, to: LangCode, onProgress: (p: AiProgress) => void): Promise<{ texts: string[]; route: string[]; backend: string }> {
  const route = translationRoute(from, to);
  const w = worker('wasm');
  const r = await w.call({ type: 'translate', models: route.map((m) => m.id), texts: texts.map((t) => t.replace(/\s*\n\s*/g, ' ')) },
    (pr) => onProgress({ stage: pr.stage === 'loading' ? 'loading' : 'translating', done: pr.done, total: pr.total, detail: pr.stage }));
  return { texts: r.texts ?? [], route: route.map((m) => m.id), backend: r.backend };
}

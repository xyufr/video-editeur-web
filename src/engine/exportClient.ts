// Main-thread side of export: picks the worker when it has everything export needs (WebCodecs, an
// OffscreenCanvas context and fonts), otherwise runs the same exporter on the main thread.
import type { CubeLUT } from '../core/lut';
import type { Project } from '../core/types';
import { ExportCancelled, runExport, type ExportProgress, type ExportResult, type ExportSettings } from './exporter';
import type { ResolvedMedia } from './render';
import { fileHandleSink, memorySink, opfsDir, opfsSink } from './sinks';
import type { ExportRequest } from '../workers/export.worker';

export type ExportDestination = { kind: 'handle'; handle: FileSystemFileHandle } | { kind: 'opfs'; name: string } | { kind: 'memory'; name: string };

export interface ExportOutcome {
  status: 'done' | 'cancelled' | 'error';
  result?: ExportResult;
  error?: string;
  /** File for download when the destination was not a user-chosen file. */
  file?: Blob;
  where: 'worker' | 'main';
}

export interface ExportJob { cancel(): void; done: Promise<ExportOutcome> }

interface WorkerCaps { webgl2: boolean; fonts: boolean; encoder: boolean; ctx2d: boolean }

let cachedCaps: Promise<WorkerCaps | null> | undefined;
function newWorker() { return new Worker(new URL('../workers/export.worker.ts', import.meta.url), { type: 'module', name: 'export' }); }

export function workerCapabilities(): Promise<WorkerCaps | null> {
  cachedCaps ??= new Promise((resolve) => {
    try {
      const w = newWorker();
      const timer = setTimeout(() => { w.terminate(); resolve(null); }, 5000);
      w.onmessage = (e) => { clearTimeout(timer); w.terminate(); resolve(e.data as WorkerCaps); };
      w.onerror = () => { clearTimeout(timer); w.terminate(); resolve(null); };
      w.postMessage({ type: 'probe' } satisfies ExportRequest);
    } catch { resolve(null); }
  });
  return cachedCaps;
}

export function startExport(args: {
  project: Project; media: Map<string, ResolvedMedia>; luts: Map<string, CubeLUT>; settings: ExportSettings; destination: ExportDestination;
  onProgress: (p: ExportProgress) => void; preferMainThread?: boolean;
}): ExportJob {
  let cancelled = false;
  let worker: Worker | undefined;
  const mime = args.settings.container === 'mp4' ? 'video/mp4' : 'video/webm';
  const done = (async (): Promise<ExportOutcome> => {
    const caps = args.preferMainThread ? null : await workerCapabilities();
    const workerOk = !!caps && caps.encoder && (caps.webgl2 || caps.ctx2d) && (caps.fonts || !args.settings.burnSubtitles) && args.destination.kind !== 'memory';
    if (workerOk) {
      worker = newWorker();
      const w = worker;
      const outcome = await new Promise<ExportOutcome>((resolve) => {
        w.onmessage = (e: MessageEvent<{ type: string; progress?: ExportProgress; result?: ExportResult; message?: string }>) => {
          const m = e.data;
          if (m.type === 'progress' && m.progress) args.onProgress(m.progress);
          else if (m.type === 'done') resolve({ status: 'done', result: m.result, where: 'worker' });
          else if (m.type === 'cancelled') resolve({ status: 'cancelled', where: 'worker' });
          else if (m.type === 'error') resolve({ status: 'error', error: m.message, where: 'worker' });
        };
        w.onerror = (e) => resolve({ status: 'error', error: e.message || 'worker-error', where: 'worker' });
        const target = args.destination.kind === 'handle' ? { kind: 'handle' as const, handle: args.destination.handle } : { kind: 'opfs' as const, name: args.destination.name };
        w.postMessage({ type: 'start', project: args.project, media: [...args.media], luts: [...args.luts], settings: args.settings, target } satisfies ExportRequest);
        if (cancelled) w.postMessage({ type: 'cancel' } satisfies ExportRequest);
      });
      w.terminate();
      if (outcome.status === 'done' && args.destination.kind === 'opfs') {
        outcome.file = await (await (await opfsDir()).getFileHandle(args.destination.name)).getFile();
      }
      return outcome;
    }
    // Main-thread fallback.
    let memoryBlob: Blob | undefined;
    const dest = args.destination;
    try {
      const sink = dest.kind === 'handle' ? await fileHandleSink(dest.handle)
        : dest.kind === 'opfs' ? await opfsSink(dest.name).catch(() => memorySink((b) => { memoryBlob = b; }, mime))
        : memorySink((b) => { memoryBlob = b; }, mime);
      const result = await runExport(args.project, { media: (p) => args.media.get(p), lut: (p) => args.luts.get(p) }, args.settings, sink, args.onProgress, () => cancelled);
      let file: Blob | undefined = memoryBlob;
      if (!file && dest.kind === 'opfs') file = await (await (await opfsDir()).getFileHandle(dest.name)).getFile().catch(() => undefined);
      return { status: 'done', result, file, where: 'main' };
    } catch (error) {
      if (error instanceof ExportCancelled) return { status: 'cancelled', where: 'main' };
      return { status: 'error', error: error instanceof Error ? error.message : String(error), where: 'main' };
    }
  })();
  return {
    cancel() { cancelled = true; worker?.postMessage({ type: 'cancel' } satisfies ExportRequest); },
    done,
  };
}

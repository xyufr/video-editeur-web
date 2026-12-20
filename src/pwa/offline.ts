// Offline readiness: what the editor needs to work without a network, and an explicit action that fetches the
// pieces the service worker only caches on first use (subtitle fonts, the self-hosted models' runtime files).
// The app shell (HTML, every JS/CSS chunk including the workers, icons) is precached by the service worker at
// install. Model weights are not part of this: they are stored by the model manager (OPFS / IndexedDB).
import { managerFor } from '../ai/models/manager';
import { modelBase, SELF_HOSTED } from '../ai/models/registry';

export interface OfflineStatus {
  serviceWorker: boolean;
  shell: boolean;
  fonts: { cached: number; total: number };
  runtimes: { cached: number; total: number };
  models: Record<string, boolean>;
  webcodecs: boolean;
  ready: boolean;
}

const RUNTIME_CACHE = 'vew-runtime-v1';

async function fontFiles(): Promise<string[]> {
  try {
    const m = (await (await fetch('/fonts/manifest.json')).json()) as { families: { faces: { subsets: { file: string }[] }[] }[] };
    return ['/fonts/manifest.json', ...new Set(m.families.flatMap((f) => f.faces.flatMap((x) => x.subsets.map((s) => `/fonts/${s.file}`))))];
  } catch { return []; }
}

const runtimeFiles = () => SELF_HOSTED.flatMap((d) => d.runtimeFiles.map((f) => new URL(f, modelBase(d)).pathname));

async function cachedCount(paths: string[]): Promise<number> {
  if (typeof caches === 'undefined' || !(await caches.has(RUNTIME_CACHE))) return 0;
  const cache = await caches.open(RUNTIME_CACHE);
  let n = 0;
  for (const p of paths) if (await cache.match(p, { ignoreVary: true })) n++;
  return n;
}

export async function offlineStatus(): Promise<OfflineStatus> {
  const reg = await navigator.serviceWorker?.getRegistration?.().catch(() => undefined);
  const serviceWorker = !!reg?.active;
  let shell = false;
  if (typeof caches !== 'undefined') for (const k of await caches.keys()) if (k.startsWith('vew-shell-') && (await (await caches.open(k)).match('/'))) shell = true;
  const fonts = await fontFiles();
  const runtimes = runtimeFiles();
  const models: Record<string, boolean> = {};
  for (const d of SELF_HOSTED) models[d.id] = (await managerFor(d).refresh()).status === 'installed';
  const fontsCached = await cachedCount(fonts);
  const runtimesCached = await cachedCount(runtimes);
  const webcodecs = typeof VideoEncoder !== 'undefined';
  return {
    serviceWorker, shell, webcodecs, models,
    fonts: { cached: fontsCached, total: fonts.length },
    runtimes: { cached: runtimesCached, total: runtimes.length },
    ready: serviceWorker && shell && fonts.length > 0 && fontsCached === fonts.length,
  };
}

/** Fetches every font subset and model runtime file once, so the service worker stores them. */
export async function downloadOfflineComponents(onProgress: (done: number, total: number) => void, signal?: AbortSignal): Promise<void> {
  const reg = await navigator.serviceWorker?.ready;
  if (!reg?.active) throw new Error('The service worker is not active yet; reload the page and try again');
  const files = [...(await fontFiles()), ...runtimeFiles()];
  let done = 0;
  const queue = [...files];
  const worker = async () => {
    for (let f = queue.shift(); f; f = queue.shift()) {
      if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');
      const r = await fetch(f, { credentials: 'same-origin', signal });
      await r.arrayBuffer();
      onProgress(++done, files.length);
    }
  };
  await Promise.all(Array.from({ length: 3 }, worker));
}

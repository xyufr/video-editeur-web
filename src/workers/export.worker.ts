/// <reference lib="webworker" />
// Export worker: owns its own decoders, OffscreenCanvas compositor and encoder so the editor stays responsive.
// It receives File objects (structured clone, no copy of the bytes) and writes to a file handle or OPFS.
import type { CubeLUT } from '../core/lut';
import type { Project } from '../core/types';
import { runExport, ExportCancelled, type ExportSettings } from '../engine/exporter';
import type { ResolvedMedia } from '../engine/render';
import { fileHandleSink, opfsSink } from '../engine/sinks';

export type ExportTarget = { kind: 'handle'; handle: FileSystemFileHandle } | { kind: 'opfs'; name: string };

export type ExportRequest =
  | { type: 'probe' }
  | { type: 'start'; project: Project; media: [string, ResolvedMedia][]; luts: [string, CubeLUT][]; settings: ExportSettings; target: ExportTarget }
  | { type: 'cancel' };

let cancelled = false;

function capabilities() {
  let webgl2 = false;
  try { webgl2 = !!new OffscreenCanvas(2, 2).getContext('webgl2'); } catch { webgl2 = false; }
  const fonts = typeof (self as unknown as { fonts?: unknown }).fonts !== 'undefined' && typeof FontFace !== 'undefined';
  const encoder = typeof VideoEncoder !== 'undefined';
  const ctx2d = (() => { try { return !!new OffscreenCanvas(2, 2).getContext('2d'); } catch { return false; } })();
  return { webgl2, fonts, encoder, ctx2d };
}

self.onmessage = async (event: MessageEvent<ExportRequest>) => {
  const msg = event.data;
  if (msg.type === 'probe') { self.postMessage({ type: 'capabilities', ...capabilities() }); return; }
  if (msg.type === 'cancel') { cancelled = true; return; }
  cancelled = false;
  const media = new Map(msg.media);
  const luts = new Map(msg.luts);
  try {
    const sink = msg.target.kind === 'handle' ? await fileHandleSink(msg.target.handle) : await opfsSink(msg.target.name);
    const result = await runExport(msg.project, { media: (p) => media.get(p), lut: (p) => luts.get(p) }, msg.settings, sink,
      (progress) => self.postMessage({ type: 'progress', progress }), () => cancelled);
    self.postMessage({ type: 'done', result });
  } catch (error) {
    if (error instanceof ExportCancelled) self.postMessage({ type: 'cancelled' });
    else self.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};

// Feature detection. Every value is measured in this browser; nothing is assumed from the user agent.
import { canEncodeAudio, canEncodeVideo, type AudioCodec, type VideoCodec } from 'mediabunny';

export interface Capabilities {
  webCodecs: boolean;
  videoEncoder: boolean;
  audioEncoder: boolean;
  webgl2: boolean;
  webgpu: boolean;
  webgpuAdapter?: string;
  offscreenCanvas: boolean;
  workers: boolean;
  fileSystemAccess: boolean;
  opfs: boolean;
  crossOriginIsolated: boolean;
  sharedArrayBuffer: boolean;
  serviceWorker: boolean;
  wasmSimd: boolean;
  hardwareConcurrency: number;
  deviceMemory?: number;
  encode: { codec: string; ok: boolean }[];
  decode: { codec: string; ok: boolean }[];
}

const SIMD_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);

let cached: Promise<Capabilities> | undefined;

export function capabilities(): Promise<Capabilities> {
  cached ??= detect();
  return cached;
}

async function detect(): Promise<Capabilities> {
  const g = globalThis as typeof globalThis & { showSaveFilePicker?: unknown; navigator: Navigator & { gpu?: { requestAdapter(): Promise<{ info?: { vendor?: string; architecture?: string } } | null> }; deviceMemory?: number } };
  let webgl2 = false;
  try { webgl2 = !!new OffscreenCanvas(1, 1).getContext('webgl2'); } catch { /* none */ }
  let webgpu = false, webgpuAdapter: string | undefined;
  try {
    const adapter = await g.navigator.gpu?.requestAdapter();
    if (adapter) { webgpu = true; webgpuAdapter = [adapter.info?.vendor, adapter.info?.architecture].filter(Boolean).join(' ') || undefined; }
  } catch { /* none */ }
  const video: [string, VideoCodec][] = [['H.264', 'avc'], ['HEVC', 'hevc'], ['VP9', 'vp9'], ['AV1', 'av1']];
  const audio: [string, AudioCodec][] = [['AAC', 'aac'], ['Opus', 'opus']];
  const encode = [
    ...(await Promise.all(video.map(async ([label, c]) => ({ codec: `${label} 1080p`, ok: await canEncodeVideo(c, { width: 1920, height: 1080, bitrate: 8e6 }).catch(() => false) })))),
    ...(await Promise.all(video.map(async ([label, c]) => ({ codec: `${label} 4K`, ok: await canEncodeVideo(c, { width: 3840, height: 2160, bitrate: 30e6 }).catch(() => false) })))),
    ...(await Promise.all(audio.map(async ([label, c]) => ({ codec: label, ok: await canEncodeAudio(c, { numberOfChannels: 2, sampleRate: 48000, bitrate: 192000 }).catch(() => false) })))),
  ];
  const decodeConfigs: [string, string][] = [['H.264', 'avc1.640028'], ['HEVC', 'hvc1.1.6.L123.B0'], ['VP9', 'vp09.00.40.08'], ['AV1', 'av01.0.08M.08']];
  const decode = await Promise.all(decodeConfigs.map(async ([codec, string]) => {
    try { return { codec, ok: typeof VideoDecoder !== 'undefined' && !!(await VideoDecoder.isConfigSupported({ codec: string, codedWidth: 1920, codedHeight: 1080 })).supported }; } catch { return { codec, ok: false }; }
  }));
  let opfs = false;
  try { opfs = !!(await navigator.storage?.getDirectory?.()); } catch { /* private mode etc. */ }
  return {
    webCodecs: typeof VideoDecoder !== 'undefined' && typeof VideoEncoder !== 'undefined',
    videoEncoder: typeof VideoEncoder !== 'undefined',
    audioEncoder: typeof AudioEncoder !== 'undefined',
    webgl2, webgpu, webgpuAdapter,
    offscreenCanvas: typeof OffscreenCanvas !== 'undefined',
    workers: typeof Worker !== 'undefined',
    fileSystemAccess: typeof g.showSaveFilePicker === 'function',
    opfs,
    crossOriginIsolated: globalThis.crossOriginIsolated === true,
    sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
    serviceWorker: 'serviceWorker' in navigator,
    wasmSimd: WebAssembly.validate(SIMD_PROBE),
    hardwareConcurrency: navigator.hardwareConcurrency ?? 1,
    deviceMemory: g.navigator.deviceMemory,
    encode, decode,
  };
}

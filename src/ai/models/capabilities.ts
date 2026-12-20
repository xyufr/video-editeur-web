// Real runtime capability checks (no guess from the browser or OS name): secure context, WebGPU adapter,
// shader-f16 and the buffer limits Whisper small FP16 needs, WebAssembly (+SIMD), OPFS, IndexedDB, storage
// quota and persistence, cross-origin isolation and WebCodecs (video export).

export interface Capabilities {
  secure: boolean;
  webgpu: boolean;
  fp16: boolean;
  /** Adapter limits large enough for Whisper small FP16 (128 MiB storage buffers). */
  gpuLimitsOk: boolean;
  adapter?: string;
  wasm: boolean;
  wasmSimd: boolean;
  opfs: boolean;
  indexedDb: boolean;
  isolated: boolean;
  webcodecs: boolean;
  quota?: number;
  usage?: number;
  persisted?: boolean;
  /** Whisper small WebGPU FP16 can run here. */
  whisperGpu: boolean;
}

// The smallest valid module that uses a SIMD instruction (v128.const + drop): WebAssembly.validate tells.
const SIMD_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 10, 23, 1, 21, 0, 253, 12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 26, 11]);

type GpuAdapter = { features: Set<string>; limits: Record<string, number>; info?: { vendor?: string; architecture?: string; description?: string } };

let cached: Promise<Capabilities> | undefined;

export function detectCapabilities(refresh = false): Promise<Capabilities> {
  if (cached && !refresh) return cached;
  cached = (async () => {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(o?: object): Promise<GpuAdapter | null> } }).gpu;
    const adapter = await gpu?.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null) ?? null;
    const fp16 = !!adapter?.features.has('shader-f16');
    const gpuLimitsOk = !!adapter && (adapter.limits.maxStorageBufferBindingSize ?? 0) >= 128 * 1024 * 1024 && (adapter.limits.maxBufferSize ?? 0) >= 256 * 1024 * 1024;
    const wasm = typeof WebAssembly === 'object';
    let wasmSimd = false;
    try { wasmSimd = wasm && WebAssembly.validate(SIMD_PROBE); } catch { /* no SIMD */ }
    let opfs = false;
    try { opfs = !!(await navigator.storage?.getDirectory?.()); } catch { /* unavailable (private mode, old browser) */ }
    const est = await navigator.storage?.estimate?.().catch(() => undefined);
    const persisted = await navigator.storage?.persisted?.().catch(() => undefined);
    const info = adapter?.info;
    return {
      secure: globalThis.isSecureContext === true,
      webgpu: !!adapter, fp16, gpuLimitsOk,
      adapter: info ? [info.vendor, info.architecture || info.description].filter(Boolean).join(' · ') || undefined : undefined,
      wasm, wasmSimd, opfs, indexedDb: typeof indexedDB !== 'undefined',
      isolated: globalThis.crossOriginIsolated === true,
      webcodecs: typeof VideoEncoder !== 'undefined' && typeof AudioEncoder !== 'undefined',
      quota: est?.quota, usage: est?.usage, persisted,
      whisperGpu: globalThis.isSecureContext === true && fp16 && gpuLimitsOk,
    };
  })();
  return cached;
}

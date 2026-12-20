// Frame compositor shared by preview and export. WebGL2 is the primary path (all effects, LUTs, erase
// regions); a Canvas 2D fallback keeps editing and export usable without WebGL2, with the reduced feature set
// reported by `capabilities`. WebGPU is not used for compositing: WebGL2 is available in every target browser
// and inside workers via OffscreenCanvas, which keeps preview and export on one code path.
//
// Performance optimizations (V2):
// - Reusable GPU texture pool with frameId upload deduplication (skips redundant texImage2D on repeated frames)
// - Shader identity-grade fast path (`uHasGrade == 0`)
// - Pre-allocated uniform typed arrays (zero per-frame garbage)
// - Asynchronous WebGL2 GPU timer queries (`EXT_disjoint_timer_query_webgl2`, never `gl.finish()`)
// - Resilient `webglcontextlost` / `webglcontextrestored` recovery without project loss
// - Exact live GPU texture count and format-aware VRAM estimation reported to MemoryBudgetManager & PerformanceMonitor
import type { CubeLUT } from '../core/lut';
import type { ClipEffects, ClipTransform, EraseFill, RGBA, VideoCrop } from '../core/types';
import { perfMonitor } from '../perf/monitor';
import { memoryBudget } from './memoryBudget';
import { LAYER_FRAGMENT, MAX_ERASE, OVERLAY_FRAGMENT, VERTEX } from './shaders';

export type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
export type Rotation = 0 | 90 | 180 | 270;

export interface FrameImage {
  source: TexImageSource;
  /** Displayed size (rotation already applied). */
  width: number;
  height: number;
  rotation: Rotation;
  /** Stable identifier for upload deduplication (e.g. clipId + timestamp). */
  frameId?: string;
}

export interface EraseDraw { rect: { x: number; y: number; width: number; height: number }; fill: EraseFill; color?: RGBA }

export interface LayerDraw {
  frame: FrameImage;
  /** Cell rectangle in canvas pixels (top-left origin). */
  cell: { x: number; y: number; width: number; height: number };
  /** contain = black bars (full canvas); cover = fill the split-screen cell. */
  fit: 'contain' | 'cover';
  crop?: VideoCrop;
  transform?: ClipTransform;
  effects: ClipEffects;
  lut?: { key: string; cube: CubeLUT; intensity: number };
  erase: EraseDraw[];
  alpha: number;
  transition?: { kind: 'dissolve' | 'fadeBlack' | 'fadeWhite' | 'slide' | 'zoom'; progress: number };
}

export interface CompositorCapabilities {
  backend: 'webgl2' | 'canvas2d';
  luts: boolean;
  erase: boolean;
  detailEffects: boolean;
  gpuAdapter?: string;
  gpuTimerQuery?: boolean;
}

export interface CompositorFrameStats {
  drawCalls: number;
  renderPasses: number;
  textureUploads: number;
  gpuTimeMs: number | null;
}

export interface Compositor {
  readonly canvas: AnyCanvas;
  readonly capabilities: CompositorCapabilities;
  onContextRestored?: () => void;
  begin(width: number, height: number): void;
  layer(d: LayerDraw): void;
  /** Composite a premultiplied overlay (subtitles) drawn on a 2D canvas the size of the output. */
  overlay(source: TexImageSource, width: number, height: number, overlayKey?: string): void;
  endFrame?(): CompositorFrameStats;
  dispose(): void;
}

const ERASE_MODES: Record<EraseFill, number> = { smart: 0, patch: 1, solid: 2, blur: 3, pixelate: 4 };
const TRANSITIONS = { dissolve: 1, fadeBlack: 2, fadeWhite: 3, slide: 4, zoom: 5 } as const;

/** Picture rectangle and free-transform parameters for a layer (shared by both back ends). */
export function layerGeometry(d: LayerDraw, canvasW: number, canvasH: number) {
  const crop = d.crop ?? { top: 0, bottom: 0, left: 0, right: 0 };
  const cw = d.frame.width * (1 - crop.left - crop.right), ch = d.frame.height * (1 - crop.top - crop.bottom);
  const scale = d.fit === 'contain' ? Math.min(d.cell.width / cw, d.cell.height / ch) : Math.max(d.cell.width / cw, d.cell.height / ch);
  const w = cw * scale, h = ch * scale;
  const picture = { x: d.cell.x + (d.cell.width - w) / 2, y: d.cell.y + (d.cell.height - h) / 2, width: w, height: h };
  const t = d.transform;
  let offsetX = t ? t.x * canvasW : 0, s = t ? t.scale : 1;
  const offsetY = t ? -t.y * canvasH : 0;
  if (d.transition?.kind === 'slide') offsetX += (1 - d.transition.progress) * d.cell.width;
  if (d.transition?.kind === 'zoom') s *= 1 + 0.25 * (1 - d.transition.progress);
  return { crop, picture, offsetX, offsetY, scale: s, angle: ((t?.rotation ?? 0) * Math.PI) / 180, flipX: t?.flipH ? -1 : 1, flipY: t?.flipV ? -1 : 1, outsideAlpha: t ? 0 : 1 };
}

function hasActiveGrade(e: ClipEffects, lutMix: number): boolean {
  return (
    e.brightness !== 0 ||
    e.contrast !== 1 ||
    e.saturation !== 1 ||
    (e.exposure ?? 0) !== 0 ||
    (e.gamma ?? 1) !== 1 ||
    (e.temperature ?? 0) !== 0 ||
    (e.tint ?? 0) !== 0 ||
    (e.highlights ?? 0) !== 0 ||
    (e.shadows ?? 0) !== 0 ||
    (e.grayscale ?? 0) !== 0 ||
    (e.sepia ?? 0) !== 0 ||
    (e.vignette ?? 0) !== 0 ||
    lutMix > 0
  );
}

function compile(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const program = gl.createProgram()!;
  const shaders: WebGLShader[] = [];
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`Shader compile failed: ${gl.getShaderInfoLog(shader)}`);
    gl.attachShader(program, shader);
    shaders.push(shader);
  }
  gl.bindAttribLocation(program, 0, 'aPos');
  gl.linkProgram(program);
  for (const sh of shaders) { gl.detachShader(program, sh); gl.deleteShader(sh); }
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`Shader link failed: ${gl.getProgramInfoLog(program)}`);
  return program;
}

interface TimerExt {
  TIME_ELAPSED_EXT: number;
  GPU_DISJOINT_EXT: number;
}

interface TextureSlot {
  tex: WebGLTexture;
  frameId: string;
  bytes: number;
}

const MAX_LAYER_SLOTS = 6;
const MAX_LUTS = 8;

export class GLCompositor implements Compositor {
  readonly capabilities: CompositorCapabilities;
  onContextRestored?: () => void;
  private gl: WebGL2RenderingContext;
  private layerProgram!: WebGLProgram;
  private overlayProgram!: WebGLProgram;
  private quadBuffer: WebGLBuffer | null = null;
  private uniforms = new Map<string, WebGLUniformLocation | null>();
  private layerSlots: TextureSlot[] = [];
  private slotCursor = 0;
  private overlayTexture!: WebGLTexture;
  private overlayKey = '';
  private overlayBytes = 0;
  private emptyLut!: WebGLTexture;
  private luts = new Map<string, { tex: WebGLTexture; bytes: number }>();
  private width = 0;
  private height = 0;
  private contextLost = false;
  private isMainThreadPreview: boolean;

  // Pre-allocated uniform scratch buffers (zero per-frame allocations)
  private eraseRectBuf = new Float32Array(MAX_ERASE * 4);
  private eraseColorBuf = new Float32Array(MAX_ERASE * 4);
  private eraseModeBuf = new Int32Array(MAX_ERASE);

  // Per-frame telemetry
  private frameDrawCalls = 0;
  private frameUploads = 0;
  private timerExt: TimerExt | null = null;
  private pendingQueries: WebGLQuery[] = [];
  private activeQuery: WebGLQuery | null = null;
  private lastGpuMs: number | null = null;
  private trackedTextureCount = 0;

  // Bound event listeners for clean disposal
  private onLost?: (e: Event) => void;
  private onRestored?: () => void;

  constructor(readonly canvas: AnyCanvas, trackGlobalTelemetry = true) {
    this.isMainThreadPreview = trackGlobalTelemetry && typeof HTMLCanvasElement !== 'undefined' && canvas instanceof HTMLCanvasElement;
    const gl = canvas.getContext('webgl2', {
      premultipliedAlpha: true,
      alpha: false,
      antialias: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('WebGL2 unavailable');
    this.gl = gl;

    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    const gpuAdapter = debugInfo ? String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) || '') || undefined : undefined;
    this.timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null;

    this.capabilities = {
      backend: 'webgl2',
      luts: true,
      erase: true,
      detailEffects: true,
      gpuAdapter,
      gpuTimerQuery: !!this.timerExt,
    };

    this.initResources();

    if (typeof HTMLCanvasElement !== 'undefined' && canvas instanceof HTMLCanvasElement) {
      this.onLost = (e: Event) => {
        e.preventDefault();
        this.contextLost = true;
        this.activeQuery = null;
        this.pendingQueries.length = 0;
        if (this.isMainThreadPreview) perfMonitor.recordContextLost();
      };
      this.onRestored = () => {
        this.contextLost = false;
        this.uniforms.clear();
        this.layerSlots = [];
        this.luts.clear();
        this.overlayKey = '';
        this.timerExt = this.gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null;
        this.initResources();
        this.onContextRestored?.();
      };
      canvas.addEventListener('webglcontextlost', this.onLost);
      canvas.addEventListener('webglcontextrestored', this.onRestored);
    }
    if (this.isMainThreadPreview) {
      perfMonitor.trackResource('canvases', 1);
    }
  }

  private initResources(): void {
    const gl = this.gl;
    this.layerProgram = compile(gl, VERTEX, LAYER_FRAGMENT);
    this.overlayProgram = compile(gl, VERTEX, OVERLAY_FRAGMENT);
    this.quadBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.layerSlots = [];
    this.overlayTexture = this.texture2d();
    this.emptyLut = this.texture3d(new Float32Array([
      0, 0, 0, 1, 1, 1, 1, 1, 0, 0, 0, 1, 1, 1, 1, 1,
      0, 0, 0, 1, 1, 1, 1, 1, 0, 0, 0, 1, 1, 1, 1, 1,
    ]), 2);
    this.syncGpuAccounting();
  }

  private texture2d(): WebGLTexture {
    const gl = this.gl, t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  private texture3d(data: Float32Array, size: number): WebGLTexture {
    const gl = this.gl, t = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, t);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, p, gl.CLAMP_TO_EDGE);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, size, size, size, 0, gl.RGBA, gl.FLOAT, data);
    gl.activeTexture(gl.TEXTURE0);
    return t;
  }

  private syncGpuAccounting(): void {
    if (!this.isMainThreadPreview) return;
    let bytes = this.width * this.height * 4; // drawing buffer RGBA8
    bytes += this.overlayBytes;
    bytes += 2 * 2 * 2 * 8; // emptyLut RGBA16F
    for (const s of this.layerSlots) bytes += s.bytes;
    for (const l of this.luts.values()) bytes += l.bytes;
    const texCount = this.layerSlots.length + this.luts.size + 2; // + overlayTexture + emptyLut
    if (texCount !== this.trackedTextureCount) {
      perfMonitor.setResourceLive('textures', texCount);
      this.trackedTextureCount = texCount;
    }
    memoryBudget.setBucket('gpu', bytes);
  }

  private u(program: WebGLProgram, name: string): WebGLUniformLocation | null {
    const key = `${program === this.layerProgram ? 'L' : 'O'}:${name}`;
    if (!this.uniforms.has(key)) this.uniforms.set(key, this.gl.getUniformLocation(program, name));
    return this.uniforms.get(key)!;
  }

  private pollTimerQueries(): void {
    if (!this.timerExt || !this.pendingQueries.length || this.contextLost) return;
    const gl = this.gl;
    const disjoint = gl.getParameter(this.timerExt.GPU_DISJOINT_EXT) as boolean;
    while (this.pendingQueries.length > 0) {
      const q = this.pendingQueries[0];
      const available = gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE) as boolean;
      if (!available) break;
      this.pendingQueries.shift();
      if (!disjoint) {
        const ns = gl.getQueryParameter(q, gl.QUERY_RESULT) as number;
        if (Number.isFinite(ns) && ns >= 0) {
          this.lastGpuMs = ns / 1e6;
          if (this.isMainThreadPreview) perfMonitor.recordGpuTime(this.lastGpuMs);
        }
      }
      gl.deleteQuery(q);
    }
  }

  begin(width: number, height: number): void {
    if (this.contextLost) return;
    const gl = this.gl;
    this.pollTimerQueries();
    this.frameDrawCalls = 0;
    this.frameUploads = 0;
    this.slotCursor = 0;

    if (this.timerExt && this.isMainThreadPreview && perfMonitor.isActive && this.pendingQueries.length < 4 && !this.activeQuery) {
      const q = gl.createQuery();
      if (q) {
        gl.beginQuery(this.timerExt.TIME_ELAPSED_EXT, q);
        this.activeQuery = q;
      }
    }

    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.width = width;
    this.height = height;
    gl.viewport(0, 0, width, height);
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  private lutTexture(lut: NonNullable<LayerDraw['lut']>): WebGLTexture {
    const existing = this.luts.get(lut.key);
    if (existing) {
      // LRU touch
      this.luts.delete(lut.key);
      this.luts.set(lut.key, existing);
      return existing.tex;
    }
    if (this.luts.size >= MAX_LUTS) {
      const oldestKey = this.luts.keys().next().value;
      if (oldestKey !== undefined) {
        const old = this.luts.get(oldestKey)!;
        this.gl.deleteTexture(old.tex);
        this.luts.delete(oldestKey);
        if (this.isMainThreadPreview) perfMonitor.recordCacheEviction(1);
      }
    }
    const tex = this.texture3d(lut.cube.data, lut.cube.size);
    const bytes = lut.cube.size * lut.cube.size * lut.cube.size * 8; // RGBA16F
    this.luts.set(lut.key, { tex, bytes });
    this.syncGpuAccounting();
    return tex;
  }

  private bindFrameTexture(frame: FrameImage): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);

    // 1. Check if this exact frameId is already uploaded in one of the reusable slots
    if (frame.frameId) {
      for (let i = 0; i < this.layerSlots.length; i++) {
        const slot = this.layerSlots[i];
        if (slot.frameId === frame.frameId) {
          gl.bindTexture(gl.TEXTURE_2D, slot.tex);
          return;
        }
      }
    }

    // 2. Acquire or reuse a slot
    let slot: TextureSlot;
    if (this.layerSlots.length < MAX_LAYER_SLOTS) {
      slot = { tex: this.texture2d(), frameId: '', bytes: 0 };
      this.layerSlots.push(slot);
    } else {
      slot = this.layerSlots[this.slotCursor % MAX_LAYER_SLOTS];
      this.slotCursor++;
    }

    gl.bindTexture(gl.TEXTURE_2D, slot.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame.source);
    slot.frameId = frame.frameId ?? '';
    const bytes = Math.max(0, frame.width * frame.height * 4);
    if (slot.bytes !== bytes) {
      slot.bytes = bytes;
      this.syncGpuAccounting();
    }
    this.frameUploads++;
  }

  layer(d: LayerDraw): void {
    if (this.contextLost) return;
    const gl = this.gl, P = this.layerProgram, W = this.width, H = this.height;
    const g = layerGeometry(d, W, H);
    gl.useProgram(P);
    this.bindFrameTexture(d.frame);

    const lutMix = d.lut ? Math.max(0, Math.min(1, d.lut.intensity)) : 0;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, d.lut && lutMix > 0 ? this.lutTexture(d.lut) : this.emptyLut);
    gl.activeTexture(gl.TEXTURE0);

    const e = d.effects;
    gl.uniform1i(this.u(P, 'uTex'), 0);
    gl.uniform1i(this.u(P, 'uLut'), 1);
    gl.uniform2f(this.u(P, 'uCanvas'), W, H);
    gl.uniform4f(this.u(P, 'uRect'), d.cell.x, d.cell.y, d.cell.width, d.cell.height);
    gl.uniform4f(this.u(P, 'uCell'), d.cell.x, d.cell.y, d.cell.width, d.cell.height);
    gl.uniform4f(this.u(P, 'uPicture'), g.picture.x, g.picture.y, g.picture.width, g.picture.height);
    gl.uniform4f(this.u(P, 'uCrop'), g.crop.left, g.crop.top, g.crop.right, g.crop.bottom);
    gl.uniform1i(this.u(P, 'uRotation'), d.frame.rotation);
    gl.uniform2f(this.u(P, 'uOffset'), g.offsetX, g.offsetY);
    gl.uniform1f(this.u(P, 'uScale'), g.scale);
    gl.uniform1f(this.u(P, 'uAngle'), g.angle);
    gl.uniform2f(this.u(P, 'uFlip'), g.flipX, g.flipY);
    gl.uniform1f(this.u(P, 'uOutsideAlpha'), g.outsideAlpha);
    gl.uniform3f(this.u(P, 'uBCS'), e.brightness, e.contrast, e.saturation);
    gl.uniform4f(this.u(P, 'uExposure'), e.exposure ?? 0, e.gamma ?? 1, e.temperature ?? 0, e.tint ?? 0);
    gl.uniform4f(this.u(P, 'uTone'), e.highlights ?? 0, e.shadows ?? 0, e.grayscale ?? 0, e.sepia ?? 0);
    gl.uniform3f(this.u(P, 'uDetail'), (e.blur ?? 0) * 0.02, e.sharpen ?? 0, e.vignette ?? 0);
    gl.uniform1f(this.u(P, 'uLutMix'), lutMix);
    gl.uniform1f(this.u(P, 'uLutSize'), d.lut?.cube.size ?? 2);
    gl.uniform1i(this.u(P, 'uHasGrade'), hasActiveGrade(e, lutMix) ? 1 : 0);
    gl.uniform1f(this.u(P, 'uAlpha'), d.alpha);
    gl.uniform1i(this.u(P, 'uTransition'), d.transition ? TRANSITIONS[d.transition.kind] : 0);
    gl.uniform1f(this.u(P, 'uProgress'), d.transition?.progress ?? 1);

    const eraseCount = Math.min(d.erase.length, MAX_ERASE);
    gl.uniform1i(this.u(P, 'uEraseCount'), eraseCount);
    if (eraseCount > 0) {
      for (let i = 0; i < eraseCount; i++) {
        const r = d.erase[i];
        const o = i * 4;
        this.eraseRectBuf[o] = r.rect.x;
        this.eraseRectBuf[o + 1] = r.rect.y;
        this.eraseRectBuf[o + 2] = r.rect.width;
        this.eraseRectBuf[o + 3] = r.rect.height;
        if (r.color) {
          this.eraseColorBuf[o] = r.color.r;
          this.eraseColorBuf[o + 1] = r.color.g;
          this.eraseColorBuf[o + 2] = r.color.b;
          this.eraseColorBuf[o + 3] = 1;
        } else {
          this.eraseColorBuf[o] = 0;
          this.eraseColorBuf[o + 1] = 0;
          this.eraseColorBuf[o + 2] = 0;
          this.eraseColorBuf[o + 3] = 0;
        }
        this.eraseModeBuf[i] = ERASE_MODES[r.fill];
      }
      gl.uniform4fv(this.u(P, 'uErase'), this.eraseRectBuf);
      gl.uniform4fv(this.u(P, 'uEraseColor'), this.eraseColorBuf);
      gl.uniform1iv(this.u(P, 'uEraseMode'), this.eraseModeBuf);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    this.frameDrawCalls++;
  }

  overlay(source: TexImageSource, width: number, height: number, overlayKey?: string): void {
    if (this.contextLost) return;
    const gl = this.gl, P = this.overlayProgram;
    gl.useProgram(P);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.overlayTexture);
    if (!overlayKey || overlayKey !== this.overlayKey) {
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      this.overlayKey = overlayKey ?? '';
      const bytes = width * height * 4;
      if (this.overlayBytes !== bytes) {
        this.overlayBytes = bytes;
        this.syncGpuAccounting();
      }
      this.frameUploads++;
    }
    gl.uniform1i(this.u(P, 'uTex'), 0);
    gl.uniform2f(this.u(P, 'uCanvas'), this.width, this.height);
    gl.uniform4f(this.u(P, 'uRect'), 0, 0, width, height);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    this.frameDrawCalls++;
  }

  endFrame(): CompositorFrameStats {
    if (this.activeQuery && this.timerExt && !this.contextLost) {
      this.gl.endQuery(this.timerExt.TIME_ELAPSED_EXT);
      this.pendingQueries.push(this.activeQuery);
      this.activeQuery = null;
    }
    return {
      drawCalls: this.frameDrawCalls,
      renderPasses: 1,
      textureUploads: this.frameUploads,
      gpuTimeMs: this.lastGpuMs,
    };
  }

  dispose(): void {
    const gl = this.gl;
    if (typeof HTMLCanvasElement !== 'undefined' && this.canvas instanceof HTMLCanvasElement) {
      if (this.onLost) this.canvas.removeEventListener('webglcontextlost', this.onLost);
      if (this.onRestored) this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    }
    if (this.activeQuery && this.timerExt && !this.contextLost) {
      try { gl.endQuery(this.timerExt.TIME_ELAPSED_EXT); } catch { /* ignore */ }
      gl.deleteQuery(this.activeQuery);
      this.activeQuery = null;
    }
    for (const q of this.pendingQueries) gl.deleteQuery(q);
    this.pendingQueries.length = 0;

    for (const t of this.luts.values()) gl.deleteTexture(t.tex);
    this.luts.clear();
    for (const s of this.layerSlots) gl.deleteTexture(s.tex);
    this.layerSlots = [];
    if (this.overlayTexture) gl.deleteTexture(this.overlayTexture);
    if (this.emptyLut) gl.deleteTexture(this.emptyLut);
    if (this.quadBuffer) gl.deleteBuffer(this.quadBuffer);
    if (this.layerProgram) gl.deleteProgram(this.layerProgram);
    if (this.overlayProgram) gl.deleteProgram(this.overlayProgram);
    if (this.isMainThreadPreview) {
      perfMonitor.setResourceLive('textures', 0);
      perfMonitor.trackResource('canvases', -1);
      memoryBudget.setBucket('gpu', 0);
    }
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

/** Reduced compositor: geometry, crop, transforms, opacity and the basic colour controls (via ctx.filter). */
export class Canvas2DCompositor implements Compositor {
  readonly capabilities: CompositorCapabilities = { backend: 'canvas2d', luts: false, erase: false, detailEffects: false };
  private ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  private frameDrawCalls = 0;
  private isMainThreadPreview: boolean;

  constructor(readonly canvas: AnyCanvas, trackGlobalTelemetry = true) {
    this.isMainThreadPreview = trackGlobalTelemetry && typeof HTMLCanvasElement !== 'undefined' && canvas instanceof HTMLCanvasElement;
    const ctx = canvas.getContext('2d', { alpha: false }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!ctx) throw new Error('Canvas 2D unavailable');
    this.ctx = ctx;
    if (this.isMainThreadPreview) perfMonitor.trackResource('canvases', 1);
  }

  begin(width: number, height: number): void {
    this.frameDrawCalls = 0;
    if (this.canvas.width !== width || this.canvas.height !== height) { this.canvas.width = width; this.canvas.height = height; }
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.globalAlpha = 1;
    this.ctx.fillStyle = '#000';
    this.ctx.fillRect(0, 0, width, height);
  }

  layer(d: LayerDraw): void {
    const ctx = this.ctx, g = layerGeometry(d, this.canvas.width, this.canvas.height);
    ctx.save();
    ctx.beginPath(); ctx.rect(d.cell.x, d.cell.y, d.cell.width, d.cell.height); ctx.clip();
    let alpha = d.alpha;
    if (d.transition && (d.transition.kind === 'fadeBlack' || d.transition.kind === 'fadeWhite') && d.transition.progress < 0.5) {
      ctx.globalAlpha = d.alpha * d.transition.progress * 2;
      ctx.fillStyle = d.transition.kind === 'fadeBlack' ? '#000' : '#fff';
      ctx.fillRect(d.cell.x, d.cell.y, d.cell.width, d.cell.height);
      ctx.restore();
      this.frameDrawCalls++;
      return;
    }
    if (g.outsideAlpha > 0 && alpha > 0) { ctx.globalAlpha = alpha; ctx.fillStyle = '#000'; ctx.fillRect(d.cell.x, d.cell.y, d.cell.width, d.cell.height); }
    const e = d.effects;
    if ('filter' in ctx) ctx.filter = `saturate(${e.saturation}) contrast(${e.contrast}) brightness(${1 + e.brightness})${e.grayscale ? ` grayscale(${e.grayscale})` : ''}${e.sepia ? ` sepia(${e.sepia})` : ''}${e.blur ? ` blur(${(e.blur * 0.02 * this.canvas.height).toFixed(1)}px)` : ''}`;
    alpha = Math.max(0, Math.min(1, alpha));
    ctx.globalAlpha = alpha;
    const cx = g.picture.x + g.picture.width / 2 + g.offsetX, cy = g.picture.y + g.picture.height / 2 + g.offsetY;
    ctx.translate(cx, cy);
    ctx.rotate(g.angle);
    ctx.scale(g.scale * g.flipX, g.scale * g.flipY);
    const rot = d.frame.rotation;
    ctx.rotate((rot * Math.PI) / 180);
    const swap = rot === 90 || rot === 270;
    const pw = swap ? g.picture.height : g.picture.width, ph = swap ? g.picture.width : g.picture.height;
    const fw = swap ? d.frame.height : d.frame.width, fh = swap ? d.frame.width : d.frame.height;
    const c = g.crop;
    const stored = rot === 90 ? { l: c.top, t: c.right, r: c.bottom, b: c.left } : rot === 180 ? { l: c.right, t: c.bottom, r: c.left, b: c.top } : rot === 270 ? { l: c.bottom, t: c.left, r: c.top, b: c.right } : { l: c.left, t: c.top, r: c.right, b: c.bottom };
    const sx = stored.l * fw, sy = stored.t * fh, sw = fw * (1 - stored.l - stored.r), sh = fh * (1 - stored.t - stored.b);
    ctx.drawImage(d.frame.source as CanvasImageSource, sx, sy, sw, sh, -pw / 2, -ph / 2, pw, ph);
    ctx.restore();
    this.frameDrawCalls++;
  }

  overlay(source: TexImageSource, width: number, height: number): void {
    this.ctx.drawImage(source as CanvasImageSource, 0, 0, width, height);
    this.frameDrawCalls++;
  }

  endFrame(): CompositorFrameStats {
    return { drawCalls: this.frameDrawCalls, renderPasses: 1, textureUploads: 0, gpuTimeMs: null };
  }

  dispose(): void {
    if (this.isMainThreadPreview) perfMonitor.trackResource('canvases', -1);
  }
}

export function createCompositor(canvas: AnyCanvas, prefer: 'auto' | 'canvas2d' = 'auto', trackGlobalTelemetry = true): Compositor {
  if (prefer === 'auto') {
    try { return new GLCompositor(canvas, trackGlobalTelemetry); } catch { /* fall back below */ }
  }
  return new Canvas2DCompositor(canvas, trackGlobalTelemetry);
}

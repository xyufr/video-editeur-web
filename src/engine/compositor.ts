// Frame compositor shared by preview and export. WebGL2 is the primary path (all effects, LUTs, erase
// regions); a Canvas 2D fallback keeps editing and export usable without WebGL2, with the reduced feature set
// reported by `capabilities`. WebGPU is not used for compositing: WebGL2 is available in every target browser
// and inside workers via OffscreenCanvas, which keeps preview and export on one code path.
import type { CubeLUT } from '../core/lut';
import type { ClipEffects, ClipTransform, EraseFill, RGBA, VideoCrop } from '../core/types';
import { LAYER_FRAGMENT, MAX_ERASE, OVERLAY_FRAGMENT, VERTEX } from './shaders';

export type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
export type Rotation = 0 | 90 | 180 | 270;

export interface FrameImage {
  source: TexImageSource;
  /** Displayed size (rotation already applied). */
  width: number;
  height: number;
  rotation: Rotation;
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

export interface CompositorCapabilities { backend: 'webgl2' | 'canvas2d'; luts: boolean; erase: boolean; detailEffects: boolean }

export interface Compositor {
  readonly canvas: AnyCanvas;
  readonly capabilities: CompositorCapabilities;
  begin(width: number, height: number): void;
  layer(d: LayerDraw): void;
  /** Composite a premultiplied overlay (subtitles) drawn on a 2D canvas the size of the output. */
  overlay(source: TexImageSource, width: number, height: number): void;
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

function compile(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const program = gl.createProgram()!;
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`Shader compile failed: ${gl.getShaderInfoLog(shader)}`);
    gl.attachShader(program, shader);
  }
  gl.bindAttribLocation(program, 0, 'aPos');
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`Shader link failed: ${gl.getProgramInfoLog(program)}`);
  return program;
}

export class GLCompositor implements Compositor {
  readonly capabilities: CompositorCapabilities = { backend: 'webgl2', luts: true, erase: true, detailEffects: true };
  private gl: WebGL2RenderingContext;
  private layerProgram: WebGLProgram;
  private overlayProgram: WebGLProgram;
  private uniforms = new Map<string, WebGLUniformLocation | null>();
  private frameTexture: WebGLTexture;
  private overlayTexture: WebGLTexture;
  private emptyLut: WebGLTexture;
  private luts = new Map<string, WebGLTexture>();
  private width = 0;
  private height = 0;

  constructor(readonly canvas: AnyCanvas) {
    const gl = canvas.getContext('webgl2', { premultipliedAlpha: true, alpha: false, antialias: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('WebGL2 unavailable');
    this.gl = gl;
    this.layerProgram = compile(gl, VERTEX, LAYER_FRAGMENT);
    this.overlayProgram = compile(gl, VERTEX, OVERLAY_FRAGMENT);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.frameTexture = this.texture2d();
    this.overlayTexture = this.texture2d();
    this.emptyLut = this.texture3d(new Float32Array([0, 0, 0, 1, 1, 1, 1, 1, 0, 0, 0, 1, 1, 1, 1, 1, 0, 0, 0, 1, 1, 1, 1, 1, 0, 0, 0, 1, 1, 1, 1, 1]), 2);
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

  private u(program: WebGLProgram, name: string): WebGLUniformLocation | null {
    const key = `${program === this.layerProgram ? 'L' : 'O'}:${name}`;
    if (!this.uniforms.has(key)) this.uniforms.set(key, this.gl.getUniformLocation(program, name));
    return this.uniforms.get(key)!;
  }

  begin(width: number, height: number): void {
    const gl = this.gl;
    if (this.canvas.width !== width || this.canvas.height !== height) { this.canvas.width = width; this.canvas.height = height; }
    this.width = width; this.height = height;
    gl.viewport(0, 0, width, height);
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  private lutTexture(lut: NonNullable<LayerDraw['lut']>): WebGLTexture {
    let t = this.luts.get(lut.key);
    if (!t) {
      if (this.luts.size > 8) { for (const old of this.luts.values()) this.gl.deleteTexture(old); this.luts.clear(); }
      t = this.texture3d(lut.cube.data, lut.cube.size);
      this.luts.set(lut.key, t);
    }
    return t;
  }

  layer(d: LayerDraw): void {
    const gl = this.gl, P = this.layerProgram, W = this.width, H = this.height;
    const g = layerGeometry(d, W, H);
    gl.useProgram(P);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.frameTexture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, d.frame.source);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, d.lut && d.lut.intensity > 0 ? this.lutTexture(d.lut) : this.emptyLut);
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
    gl.uniform1f(this.u(P, 'uLutMix'), d.lut ? Math.max(0, Math.min(1, d.lut.intensity)) : 0);
    gl.uniform1f(this.u(P, 'uLutSize'), d.lut?.cube.size ?? 2);
    gl.uniform1f(this.u(P, 'uAlpha'), d.alpha);
    gl.uniform1i(this.u(P, 'uTransition'), d.transition ? TRANSITIONS[d.transition.kind] : 0);
    gl.uniform1f(this.u(P, 'uProgress'), d.transition?.progress ?? 1);
    const erase = d.erase.slice(0, MAX_ERASE);
    gl.uniform1i(this.u(P, 'uEraseCount'), erase.length);
    if (erase.length) {
      gl.uniform4fv(this.u(P, 'uErase'), erase.flatMap((r) => [r.rect.x, r.rect.y, r.rect.width, r.rect.height]));
      gl.uniform4fv(this.u(P, 'uEraseColor'), erase.flatMap((r) => (r.color ? [r.color.r, r.color.g, r.color.b, 1] : [0, 0, 0, 0])));
      gl.uniform1iv(this.u(P, 'uEraseMode'), erase.map((r) => ERASE_MODES[r.fill]));
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  overlay(source: TexImageSource, width: number, height: number): void {
    const gl = this.gl, P = this.overlayProgram;
    gl.useProgram(P);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.overlayTexture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.uniform1i(this.u(P, 'uTex'), 0);
    gl.uniform2f(this.u(P, 'uCanvas'), this.width, this.height);
    gl.uniform4f(this.u(P, 'uRect'), 0, 0, width, height);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  dispose(): void {
    const gl = this.gl;
    for (const t of this.luts.values()) gl.deleteTexture(t);
    gl.deleteTexture(this.frameTexture); gl.deleteTexture(this.overlayTexture); gl.deleteTexture(this.emptyLut);
    gl.deleteProgram(this.layerProgram); gl.deleteProgram(this.overlayProgram);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

/** Reduced compositor: geometry, crop, transforms, opacity and the basic colour controls (via ctx.filter). */
export class Canvas2DCompositor implements Compositor {
  readonly capabilities: CompositorCapabilities = { backend: 'canvas2d', luts: false, erase: false, detailEffects: false };
  private ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  constructor(readonly canvas: AnyCanvas) {
    const ctx = canvas.getContext('2d', { alpha: false }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!ctx) throw new Error('Canvas 2D unavailable');
    this.ctx = ctx;
  }
  begin(width: number, height: number): void {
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
    // Undo the display rotation: draw the stored frame rotated by `rotation`.
    const rot = d.frame.rotation;
    ctx.rotate((rot * Math.PI) / 180);
    const swap = rot === 90 || rot === 270;
    const pw = swap ? g.picture.height : g.picture.width, ph = swap ? g.picture.width : g.picture.height;
    const fw = swap ? d.frame.height : d.frame.width, fh = swap ? d.frame.width : d.frame.height;
    // Crop is defined on the displayed frame; map it back to the stored frame.
    const c = g.crop;
    const stored = rot === 90 ? { l: c.top, t: c.right, r: c.bottom, b: c.left } : rot === 180 ? { l: c.right, t: c.bottom, r: c.left, b: c.top } : rot === 270 ? { l: c.bottom, t: c.left, r: c.top, b: c.right } : { l: c.left, t: c.top, r: c.right, b: c.bottom };
    const sx = stored.l * fw, sy = stored.t * fh, sw = fw * (1 - stored.l - stored.r), sh = fh * (1 - stored.t - stored.b);
    ctx.drawImage(d.frame.source as CanvasImageSource, sx, sy, sw, sh, -pw / 2, -ph / 2, pw, ph);
    ctx.restore();
  }
  overlay(source: TexImageSource, width: number, height: number): void {
    this.ctx.drawImage(source as CanvasImageSource, 0, 0, width, height);
  }
  dispose(): void {}
}

export function createCompositor(canvas: AnyCanvas, prefer: 'auto' | 'canvas2d' = 'auto'): Compositor {
  if (prefer === 'auto') {
    try { return new GLCompositor(canvas); } catch { /* fall back below */ }
  }
  return new Canvas2DCompositor(canvas);
}

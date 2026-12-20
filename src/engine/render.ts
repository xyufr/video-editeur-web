// Draws one output frame of a project: scene → decoded pictures → compositor → subtitle overlay.
// The same class runs in the preview (main thread) and in the export worker, so both produce the same image.
import { bakeLook, type CubeLUT } from '../core/lut';
import type { Project, RGBA, VideoClip } from '../core/types';
import type { Compositor, EraseDraw, FrameImage, LayerDraw } from './compositor';
import { ImagePictureSource, MediaInputs, VideoPictureSource, reportFrameCacheBytes, type PictureSource } from './frames';
import { memoryBudget } from './memoryBudget';
import { sceneAt } from './scene';
import { drawSubtitles, subtitleItems, type CueBox, type SubtitleItem } from './subtitleRenderer';

export interface ResolvedMedia { file: Blob; kind: 'video' | 'image' | 'audio'; width?: number; height?: number; fps?: number }
export interface MediaResolver {
  media(path: string): ResolvedMedia | undefined;
  /** Parsed custom .cube LUT for a ColorLook path, when available. */
  lut?(path: string): CubeLUT | undefined;
}

export interface RenderOptions { subtitles: boolean; frameMs?: number; optimizeForLatency?: boolean }
export interface RenderResult {
  cueBoxes: CueBox[];
  missing: string[];
  decodeMs: number;
  cpuSubmitMs: number;
  gpuTimeMs: number | null;
  contentChanged: boolean;
  activeVideoTracks: number;
  activeEffects: number;
  drawCalls: number;
  renderPasses: number;
  sourceResolution?: string;
  sourceFps?: number;
}

const builtInCubes = new Map<string, CubeLUT>();

function countActiveEffects(c: VideoClip): number {
  const e = c.effects;
  let n = 0;
  if (e.brightness !== 0 || e.contrast !== 1 || e.saturation !== 1) n++;
  if ((e.exposure ?? 0) !== 0 || (e.gamma ?? 1) !== 1 || (e.temperature ?? 0) !== 0 || (e.tint ?? 0) !== 0) n++;
  if ((e.highlights ?? 0) !== 0 || (e.shadows ?? 0) !== 0 || (e.grayscale ?? 0) !== 0 || (e.sepia ?? 0) !== 0) n++;
  if ((e.blur ?? 0) > 0) n++;
  if ((e.sharpen ?? 0) > 0) n++;
  if ((e.vignette ?? 0) > 0) n++;
  if (c.look && c.look.intensity > 0) n++;
  if (c.eraseRegions && c.eraseRegions.length > 0) n++;
  return n;
}

function rgbaKey(c: RGBA | undefined): string {
  return c ? `${c.r},${c.g},${c.b},${c.a}` : '';
}

/** Fast allocation-light cache key for static subtitle items (covers every rendered SubtitleStyle field). */
export function subtitleCacheKey(items: SubtitleItem[], width: number, height: number): string {
  let out = `${width}x${height}`;
  for (let i = 0; i < items.length; i++) {
    const { cue, style: s } = items[i];
    out += `|${cue.id}:${cue.text}:${s.font}:${s.size}:${s.x}:${s.y}:${s.width ?? ''}:${s.alignment ?? ''}:${rgbaKey(s.color)}:${rgbaKey(s.outline)}:${s.outlineWidth}:${rgbaKey(s.background)}:${s.readability ?? ''}:${s.bold ? 1 : 0}:${s.italic ? 1 : 0}:${s.effect ?? ''}:${rgbaKey(s.effectColor)}:${s.showTypewriterCursor ?? ''}:${s.lineSpacing ?? 0}:${s.letterSpacing ?? 0}:${s.opacity ?? 1}:${s.shadow ?? 0}:${s.safeMargin ?? 0}`;
  }
  return out;
}

export class FrameRenderer {
  private sources = new Map<string, { source: PictureSource; file: Blob; lastUse: number }>();
  private inputs: MediaInputs;
  private ownsInputs: boolean;
  private overlay?: OffscreenCanvas;
  private overlayKey = '';
  private lastSceneFrameSig = '';
  private generation = 0;
  private lastBoxes: CueBox[] = [];
  private unregisterEvictor?: () => void;

  constructor(
    readonly compositor: Compositor,
    private resolver: MediaResolver,
    private optimizeForLatency = true,
    sharedInputs?: MediaInputs,
    private trackTelemetry = true,
  ) {
    this.inputs = sharedInputs ?? new MediaInputs();
    this.ownsInputs = !sharedInputs;
    if (trackTelemetry) {
      this.unregisterEvictor = memoryBudget.registerEvictor('frame-sources', 20, () => this.evictColdSources());
    }
  }

  setResolver(resolver: MediaResolver) { this.resolver = resolver; }

  private source(clip: VideoClip, media: ResolvedMedia): PictureSource {
    const key = clip.id;
    const existing = this.sources.get(key);
    if (existing && existing.file === media.file) { existing.lastUse = this.generation; return existing.source; }
    existing?.source.close();
    const source = media.kind === 'image'
      ? new ImagePictureSource(media.file, this.trackTelemetry)
      : new VideoPictureSource(this.inputs, media.file, this.optimizeForLatency, this.trackTelemetry);
    this.sources.set(key, { source, file: media.file, lastUse: this.generation });
    return source;
  }

  private lutFor(clip: VideoClip): LayerDraw['lut'] {
    const look = clip.look;
    if (!look || look.intensity <= 0) return undefined;
    if (look.builtIn) {
      let cube = builtInCubes.get(look.builtIn);
      if (!cube) { cube = bakeLook(look.builtIn, 33); builtInCubes.set(look.builtIn, cube); }
      return { key: `builtin:${look.builtIn}`, cube, intensity: look.intensity };
    }
    if (look.path) {
      const cube = this.resolver.lut?.(look.path);
      return cube ? { key: `cube:${look.path}`, cube, intensity: look.intensity } : undefined;
    }
    return undefined;
  }

  private evictColdSources(): number {
    let freed = 0;
    const entries = [...this.sources.entries()].sort((a, b) => a[1].lastUse - b[1].lastUse);
    for (const [key, entry] of entries) {
      if (this.generation - entry.lastUse < 8) break;
      freed += entry.source.residentBytes?.() ?? 0;
      entry.source.close();
      this.sources.delete(key);
    }
    this.reportResidentBytes();
    return freed;
  }

  private reportResidentBytes(): void {
    if (!this.trackTelemetry) return;
    let total = 0;
    for (const entry of this.sources.values()) total += entry.source.residentBytes?.() ?? 0;
    reportFrameCacheBytes(total);
  }

  /** Render the timeline time `ms` at `width`×`height`. */
  async render(project: Project, ms: number, width: number, height: number, options: RenderOptions): Promise<RenderResult> {
    this.generation++;
    const frameMs = options.frameMs ?? 1000 / 30;
    const scene = sceneAt(project, ms, frameMs);
    const missing: string[] = [];
    const draws: (LayerDraw | null)[] = [];
    let replacement: FrameImage | null = null;
    let sourceResolution: string | undefined;
    let sourceFps: number | undefined;
    let activeEffects = 0;

    const decodeStart = performance.now();
    if (scene.replacement) {
      const media = this.resolver.media(scene.replacement);
      if (media) replacement = await this.source({ id: '__cover__' } as VideoClip, { ...media, kind: 'image' }).frameAt(0);
      else missing.push(scene.replacement);
    }
    const frames = await Promise.all(scene.layers.map(async (layer) => {
      const media = this.resolver.media(layer.clip.path);
      if (!media) { missing.push(layer.clip.path); return null; }
      if (!sourceResolution && media.width && media.height) sourceResolution = `${media.width}×${media.height}`;
      if (!sourceFps && media.fps) sourceFps = media.fps;
      try {
        return await this.source(layer.clip, media).frameAt(layer.sourceTime / 1000);
      } catch {
        missing.push(layer.clip.path);
        return null;
      }
    }));
    const decodeMs = performance.now() - decodeStart;

    let frameSig = replacement?.frameId ?? '';
    scene.layers.forEach((layer, i) => {
      const frame = frames[i];
      if (!frame || frame.width <= 0 || frame.height <= 0) { draws.push(null); return; }
      const c = layer.clip;
      activeEffects += countActiveEffects(c);
      frameSig += `|${frame.frameId ?? ''}:${layer.alpha.toFixed(3)}:${layer.transition?.progress.toFixed(3) ?? ''}`;
      const f = c.frame;
      const cell = f ? { x: f.x * width, y: height - (f.y + f.height) * height, width: f.width * width, height: f.height * height } : { x: 0, y: 0, width, height };
      const erase: EraseDraw[] = [];
      for (const r of c.eraseRegions ?? []) {
        if (!(r.sourceStart <= layer.sourceTime && layer.sourceTime < r.sourceEnd)) continue;
        const x0 = Math.max(0, Math.round(r.x * width)), x1 = Math.min(width, Math.round((r.x + r.width) * width));
        const y0 = Math.max(0, Math.round(height - (r.y + r.height) * height)), y1 = Math.min(height, Math.round(height - r.y * height));
        if (x1 - x0 < 2 || y1 - y0 < 2) continue;
        erase.push({ rect: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, fill: r.fill ?? 'smart', color: r.color });
      }
      draws.push({
        frame, cell, fit: f ? 'cover' : 'contain', crop: c.crop, transform: c.transform, effects: c.effects,
        lut: this.lutFor(c), erase, alpha: layer.alpha, transition: layer.transition,
      });
    });

    // Everything is decoded: draw synchronously so no VideoFrame is closed between upload calls.
    const submitStart = performance.now();
    const comp = this.compositor;
    comp.begin(width, height);
    if (replacement) comp.layer({ frame: replacement, cell: { x: 0, y: 0, width, height }, fit: 'contain', effects: { brightness: 0, contrast: 1, saturation: 1, fadeIn: 0, fadeOut: 0 }, erase: [], alpha: 1 });
    for (const d of draws) if (d) comp.layer(d);
    let cueBoxes: CueBox[] = [];
    let subSig = '';
    if (options.subtitles) {
      const items = subtitleItems(project, ms);
      if (items.length) {
        if (typeof OffscreenCanvas !== 'undefined') {
          if (!this.overlay || this.overlay.width !== width || this.overlay.height !== height) { this.overlay = new OffscreenCanvas(width, height); this.overlayKey = ''; }
          const animated = items.some(({ style }) => style.effect !== undefined && ['pulse', 'bounce', 'karaoke', 'floatTrail', 'sheen', 'typewriter'].includes(style.effect));
          const key = animated ? `anim:${ms}` : subtitleCacheKey(items, width, height);
          subSig = key;
          const ctx = this.overlay.getContext('2d')!;
          if (key !== this.overlayKey || animated) {
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, width, height);
            cueBoxes = drawSubtitles(ctx, items, ms, width, height);
            this.overlayKey = animated ? '' : key;
            this.lastBoxes = cueBoxes;
          } else {
            cueBoxes = this.lastBoxes;
          }
          comp.overlay(this.overlay, width, height, animated ? undefined : key);
        }
      }
    }
    const compStats = comp.endFrame?.();
    const cpuSubmitMs = performance.now() - submitStart;

    const fullSig = `${frameSig}#${subSig}`;
    const contentChanged = fullSig !== this.lastSceneFrameSig;
    this.lastSceneFrameSig = fullSig;

    this.collect();
    if (this.generation % 10 === 0) this.reportResidentBytes();

    return {
      cueBoxes,
      missing,
      decodeMs,
      cpuSubmitMs,
      gpuTimeMs: compStats?.gpuTimeMs ?? null,
      contentChanged,
      activeVideoTracks: scene.layers.length,
      activeEffects,
      drawCalls: compStats?.drawCalls ?? scene.layers.length,
      renderPasses: compStats?.renderPasses ?? 1,
      sourceResolution,
      sourceFps,
    };
  }

  /** Close decoders of clips that have not been drawn for a while. */
  private collect() {
    if (this.sources.size < 4) return;
    for (const [key, entry] of this.sources) {
      if (this.generation - entry.lastUse > 60) { entry.source.close(); this.sources.delete(key); }
    }
  }

  /** Close decoders of clips that are no longer in the project (deleted clips, project switch). */
  prune(project: Project) {
    const ids = new Set<string>([...(project.videoClips ?? []).map((c) => c.id), ...(project.videoLayers ?? []).map((l) => l.clip.id)]);
    for (const [key, entry] of this.sources) if (!ids.has(key)) { entry.source.close(); this.sources.delete(key); }
    this.reportResidentBytes();
  }

  /** Close every decoder (seek far away, project switch, export end). */
  reset() {
    for (const entry of this.sources.values()) entry.source.close();
    this.sources.clear();
    this.lastSceneFrameSig = '';
    this.reportResidentBytes();
  }

  dispose() {
    this.unregisterEvictor?.();
    this.reset();
    if (this.ownsInputs) this.inputs.dispose();
    this.compositor.dispose();
  }
}

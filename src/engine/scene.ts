// What is on screen at a given timeline time: a pure description shared by preview and export, following
// EditCompositor.startRequest in the native VideoComposition.swift (layer order, held split-screen frames,
// dissolve/fade alpha, hidden tracks, cover replacement).
import { displaySourceTime } from '../core/clipSpeed';
import { replacementImagePath } from '../core/cover';
import { isVideoHidden, layers, placementEnd, placements, renderPlacements } from '../core/project';
import { canvasSize, projectCanvas, visibleEnd } from '../core/splitScreen';
import type { ClipPlacement, Project, TransitionKind, VideoClip } from '../core/types';
import { even } from '../core/geometry';

export interface SceneLayer {
  clip: VideoClip;
  placement: ClipPlacement;
  /** Source time (ms, may be fractional) of the picture to show. */
  sourceTime: number;
  /** 0…1 opacity from dissolve and fades. */
  alpha: number;
  /** Incoming transition, when this clip is inside its transition window. */
  transition?: { kind: TransitionKind; progress: number };
  isLayer: boolean;
  /** Timeline ms elapsed since the clip started (for erase-region timing). */
  elapsed: number;
}

export interface Scene {
  /** Path of an image that replaces every video picture (cover with `replacesPicture`). */
  replacement?: string;
  layers: SceneLayer[];
}

/** Last displayable source time of a clip (one frame before its end, like the native compositor). */
const lastSourceTime = (c: VideoClip, frameMs: number) => Math.max(c.sourceStart, c.sourceEnd - Math.min(frameMs, c.sourceEnd - c.sourceStart) / 2);

export function sceneAt(p: Project, ms: number, frameMs = 1000 / 30): Scene {
  const replacement = replacementImagePath(p.cover);
  if (replacement) return { replacement, layers: [] };
  const mainIds = new Set(placements(p).map((x) => x.clip.id));
  const layerById = new Map(layers(p).map((l) => [l.clip.id, l]));
  const main = placements(p);
  const result: SceneLayer[] = [];
  for (const pl of renderPlacements(p)) {
    const end = placementEnd(pl);
    const shownUntil = visibleEnd(p, pl);
    if (!(pl.start <= ms && ms < shownUntil)) continue;
    const layer = layerById.get(pl.clip.id);
    const hidden = layer ? layer.hidden : isVideoHidden(p);
    if (hidden) continue;
    const c = pl.clip;
    const elapsed = ms - pl.start;
    const remaining = end - ms;
    const sourceTime = ms >= end ? (c.reverse ? c.sourceStart : lastSourceTime(c, frameMs)) : Math.min(displaySourceTime(c, elapsed), c.sourceEnd - 0.001);
    let alpha = 1;
    let transition: SceneLayer['transition'];
    if (c.transition > 0 && mainIds.has(c.id) && main[0]?.clip.id !== c.id && elapsed < c.transition) {
      const progress = Math.max(0, elapsed / c.transition);
      const kind = c.transitionKind ?? 'dissolve';
      transition = { kind, progress };
      if (kind === 'dissolve' || kind === 'zoom') alpha = Math.min(alpha, progress);
    }
    if (c.effects.fadeIn > 0) alpha = Math.min(alpha, elapsed / c.effects.fadeIn);
    if (c.effects.fadeOut > 0) alpha = Math.min(alpha, remaining / c.effects.fadeOut);
    alpha = Math.max(0, Math.min(1, alpha));
    result.push({ clip: c, placement: pl, sourceTime, alpha, transition, isLayer: !!layer, elapsed });
  }
  return { layers: result };
}

/** Every timeline time at which the set of visible layers can change (for caching and tests). */
export function sceneBoundaries(p: Project): number[] {
  const set = new Set<number>([0, p.duration]);
  for (const pl of renderPlacements(p)) { set.add(pl.start); set.add(placementEnd(pl)); set.add(visibleEnd(p, pl)); }
  return [...set].sort((a, b) => a - b);
}

/**
 * Output canvas size of the project. `sourceSizes` maps media paths to their display size; like the native
 * app, a shaped canvas uses the largest source so no video is scaled down needlessly. A web-only fixed canvas
 * (custom aspect such as 21:9) overrides the native rules.
 */
export function projectSize(p: Project, sourceSizes: (path: string) => { width: number; height: number } | undefined): { width: number; height: number } {
  if (p.web?.canvasSize) return { width: even(p.web.canvasSize.width), height: even(p.web.canvasSize.height) };
  const all = [...placements(p).map((x) => x.clip), ...layers(p).map((l) => l.clip)];
  const sizes = all.map((c) => sourceSizes(c.path)).filter((s): s is { width: number; height: number } => !!s);
  const first = sizes[0] ?? { width: 1920, height: 1080 };
  const aspect = projectCanvas(p);
  if (aspect === 'source') return { width: Math.max(2, Math.ceil(first.width / 2) * 2), height: Math.max(2, Math.ceil(first.height / 2) * 2) };
  const largest = sizes.reduce((a, b) => (Math.max(b.width, b.height) > Math.max(a.width, a.height) ? b : a), first);
  return canvasSize(aspect, largest, p.canvasRatio);
}

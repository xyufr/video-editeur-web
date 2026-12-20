// MP4 cover art: the chosen image file, or the frame at the cover time rendered by the same engine as the export.
import { coverFrameTime, isCoverEmpty } from '../../core/cover';
import type { Project } from '../../core/types';
import { createCompositor } from '../../engine/compositor';
import { FrameRenderer, type MediaResolver } from '../../engine/render';

const MAX_SIDE = 1280;

export async function makeCoverJpeg(project: Project, resolver: MediaResolver, size: { width: number; height: number }): Promise<Uint8Array | undefined> {
  const cover = project.cover;
  if (!cover || isCoverEmpty(cover)) return undefined;
  const k = Math.min(1, MAX_SIDE / Math.max(size.width, size.height));
  const w = Math.max(2, Math.round(size.width * k)), h = Math.max(2, Math.round(size.height * k));
  const canvas = new OffscreenCanvas(w, h);
  if (cover.imagePath) {
    const img = resolver.media(cover.imagePath);
    if (!img) return undefined;
    const bmp = await createImageBitmap(img.file, { imageOrientation: 'from-image' });
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h);
    const s = Math.min(w / bmp.width, h / bmp.height);
    ctx.drawImage(bmp, (w - bmp.width * s) / 2, (h - bmp.height * s) / 2, bmp.width * s, bmp.height * s);
    bmp.close();
  } else {
    const renderer = new FrameRenderer(createCompositor(canvas, 'auto'), resolver, false);
    try {
      await renderer.render(project, coverFrameTime(cover, project.duration), w, h, { subtitles: true });
      // Read the pixels before the compositor (and its GL context) is disposed.
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
      return new Uint8Array(await blob.arrayBuffer());
    } finally { renderer.dispose(); }
  }
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
  return new Uint8Array(await blob.arrayBuffer());
}

// Port of SubtitleCore/Geometry.swift. Rectangles use bottom-left origin like the native app.
export interface Rect { x: number; y: number; width: number; height: number }
export interface Size { width: number; height: number }
export interface Point { x: number; y: number }

export const maxX = (r: Rect) => r.x + r.width;
export const maxY = (r: Rect) => r.y + r.height;

/** Keep the opposite edge fixed while moving one horizontal edge. */
export function resizedTextBox(box: Rect, delta: number, leftEdge: boolean, videoWidth: number): Rect {
  if (!(videoWidth > 0)) return box;
  const minimum = videoWidth * 0.1;
  if (leftEdge) {
    const right = Math.min(videoWidth, Math.max(minimum, maxX(box)));
    const left = Math.max(0, Math.min(right - minimum, box.x + delta));
    return { x: left, y: box.y, width: right - left, height: box.height };
  }
  const left = Math.max(0, Math.min(videoWidth - minimum, box.x));
  const right = Math.min(videoWidth, Math.max(left + minimum, maxX(box) + delta));
  return { x: left, y: box.y, width: right - left, height: box.height };
}

export function resizedFontSize(initial: number, anchor: Point, handle: Point, pointer: Point): number {
  const dx = handle.x - anchor.x, dy = handle.y - anchor.y;
  const lengthSquared = dx * dx + dy * dy;
  if (!(lengthSquared > 0.001)) return initial;
  const ratio = ((pointer.x - anchor.x) * dx + (pointer.y - anchor.y) * dy) / lengthSquared;
  return Math.max(8, Math.min(200, initial * ratio));
}

export function aspectFit(video: Size, container: Rect): Rect {
  if (!(video.width > 0 && video.height > 0)) return { x: 0, y: 0, width: 0, height: 0 };
  const scale = Math.min(container.width / video.width, container.height / video.height);
  const w = video.width * scale, h = video.height * scale;
  return { x: container.x + container.width / 2 - w / 2, y: container.y + container.height / 2 - h / 2, width: w, height: h };
}

export function aspectFill(video: Size, container: Rect): Rect {
  if (!(video.width > 0 && video.height > 0)) return { x: 0, y: 0, width: 0, height: 0 };
  const scale = Math.max(container.width / video.width, container.height / video.height);
  const w = video.width * scale, h = video.height * scale;
  return { x: container.x + container.width / 2 - w / 2, y: container.y + container.height / 2 - h / 2, width: w, height: h };
}

export function anchoredBox(size: Size, video: Size, x: number, y: number): Rect {
  const w = Math.min(size.width, video.width), h = Math.min(size.height, video.height);
  return {
    x: Math.max(0, Math.min(video.width - w, x * video.width - w / 2)),
    y: Math.max(0, Math.min(video.height - h, y * video.height - h / 2)),
    width: w,
    height: h,
  };
}

export const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);

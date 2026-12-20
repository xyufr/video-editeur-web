// Port of SubtitleCore/Cover.swift.
import type { VideoCover } from './types';

export function replacementImagePath(c: VideoCover | undefined): string | undefined {
  if (!c || c.replacesPicture !== true) return undefined;
  return c.imagePath && c.imagePath !== '' ? c.imagePath : undefined;
}
export const isCoverEmpty = (c: VideoCover) => c.time === undefined && (c.imagePath ?? '') === '';
/** Frame to capture, kept inside the project so later trims cannot point past the end. */
export function coverFrameTime(c: VideoCover, duration: number): number {
  return Math.max(0, Math.min(c.time ?? 0, Math.max(0, duration - 1)));
}

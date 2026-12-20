// Port of SubtitleCore/SubtitleNudge.swift.
import type { SubtitleStyle } from './types';

export type NudgeDirection = 'left' | 'right' | 'up' | 'down';

export function directionForKey(key: string): NudgeDirection | undefined {
  switch (key) {
    case 'ArrowLeft': return 'left';
    case 'ArrowRight': return 'right';
    case 'ArrowUp': return 'up';
    case 'ArrowDown': return 'down';
    default: return undefined;
  }
}

/** One step is one pixel of the picture (ten with Shift); the result stays inside the picture. */
export function nudged(style: SubtitleStyle, direction: NudgeDirection, pictureWidth: number, pictureHeight: number, coarse: boolean): SubtitleStyle {
  const s = { ...style };
  const pixels = coarse ? 10 : 1;
  const dx = pixels / Math.max(1, pictureWidth), dy = pixels / Math.max(1, pictureHeight);
  switch (direction) {
    case 'left': s.x = Math.max(0, s.x - dx); break;
    case 'right': s.x = Math.min(1, s.x + dx); break;
    case 'up': s.y = Math.min(1, s.y + dy); break;
    case 'down': s.y = Math.max(0, s.y - dy); break;
  }
  return s;
}

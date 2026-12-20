// Connects UI controls to the single preview player instance.
import type { PreviewPlayer } from '../engine/player';
import { useEditor } from '../state/store';

export const playerRef: { current: PreviewPlayer | null } = { current: null };

export function seek(ms: number) {
  const p = useEditor.getState().project;
  const clamped = Math.max(0, Math.min(Math.round(ms), Math.max(0, p.duration)));
  useEditor.getState().setPlayhead(clamped);
  playerRef.current?.seek(clamped);
}

export function togglePlay() { playerRef.current?.toggle(); }
export function pause() { playerRef.current?.pause(); }

/** One frame at the project's preview rate (30 fps unless the project sets another). */
export function frameMs(): number {
  const fr = useEditor.getState().project.web?.frameRate;
  return fr ? (1000 * fr.den) / fr.num : 1000 / 30;
}

export function step(frames: number) {
  pause();
  seek(useEditor.getState().playhead + frames * frameMs());
}

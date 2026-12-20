// Connects UI controls to the single preview player instance.
// Provides a zero-React-re-render 60 Hz playhead pub/sub channel for the Preview timecode & Timeline playhead.
import type { Project } from '../core/types';
import type { PreviewPlayer } from '../engine/player';
import { getLivePlayhead, setLivePlayhead, useEditor } from '../state/store';

export const playerRef: { current: PreviewPlayer | null } = { current: null };

type PlayheadListener = (ms: number) => void;
const playheadListeners = new Set<PlayheadListener>();

export function currentPlayheadMs(): number {
  return playerRef.current ? playerRef.current.time : getLivePlayhead();
}

export function emitPlayhead(ms: number): void {
  setLivePlayhead(ms);
  for (const fn of playheadListeners) fn(ms);
}

export function subscribePlayhead(fn: PlayheadListener): () => void {
  playheadListeners.add(fn);
  return () => { playheadListeners.delete(fn); };
}

export function seek(ms: number) {
  const p = useEditor.getState().project;
  const clamped = Math.max(0, Math.min(Math.round(ms), Math.max(0, p.duration)));
  emitPlayhead(clamped);
  useEditor.getState().setPlayhead(clamped);
  playerRef.current?.seek(clamped);
}

export function scrubStart() {
  playerRef.current?.scrubStart();
}

export function scrubTo(ms: number) {
  const p = useEditor.getState().project;
  const clamped = Math.max(0, Math.min(Math.round(ms), Math.max(0, p.duration)));
  emitPlayhead(clamped);
  if (playerRef.current) playerRef.current.scrubTo(clamped);
  else useEditor.getState().setPlayhead(clamped);
}

export function scrubEnd() {
  playerRef.current?.scrubEnd();
}

export function togglePlay() { playerRef.current?.toggle(); }
export function pause() { playerRef.current?.pause(); }
export function previewProject(p: Project) { playerRef.current?.previewProject(p); }

/** One frame at the project's preview rate (30 fps unless the project sets another). */
export function frameMs(): number {
  const fr = useEditor.getState().project.web?.frameRate;
  return fr ? (1000 * fr.den) / fr.num : 1000 / 30;
}

export function step(frames: number) {
  pause();
  seek(currentPlayheadMs() + frames * frameMs());
}

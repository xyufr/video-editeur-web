// Global keyboard shortcuts. Ignored while typing in inputs, text areas, selects and editable content, and
// while a modal dialog is open (except Escape, handled by the dialog itself).
import { clipDuration } from '../core/clipSpeed';
import { replacingClips } from '../core/editing';
import { clips, layers, isCueLocked } from '../core/project';
import { replacingLayers } from '../core/layers';
import type { Cue, VideoClip, VideoLayer } from '../core/types';
import { newId } from '../core/util';
import { validate } from '../core/validate';
import { t } from '../i18n';
import { deleteSelection, duplicateSelection, splitAtPlayhead } from '../state/actions';
import { useEditor } from '../state/store';
import { pickAndImport } from './MediaPanel';
import { currentPlayheadMs, frameMs, seek, step, togglePlay } from './playerBridge';
import { saveProject } from './Toolbar';
import { perfStore } from '../perf/store';

let clipboard: { kind: 'cue'; cues: Cue[] } | { kind: 'clip'; clips: VideoClip[]; layers: VideoLayer[] } | null = null;

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable) return true;
  if (tag === 'INPUT') {
    const type = (el as HTMLInputElement).type;
    return !['checkbox', 'radio', 'range', 'button', 'color'].includes(type);
  }
  return false;
}

export function copySelection() {
  const s = useEditor.getState(), sel = s.selection;
  if (sel.kind === 'cue') clipboard = { kind: 'cue', cues: s.project.cues.filter((c) => sel.ids.includes(c.id)).map((c) => structuredClone(c)) };
  else if (sel.kind === 'clip') clipboard = {
    kind: 'clip',
    clips: clips(s.project).filter((c) => sel.ids.includes(c.id)).map((c) => structuredClone(c)),
    layers: layers(s.project).filter((l) => sel.ids.includes(l.clip.id)).map((l) => structuredClone(l)),
  };
}

export function paste() {
  const s = useEditor.getState();
  if (!clipboard) return;
  const at = Math.round(currentPlayheadMs());
  if (clipboard.kind === 'cue') {
    const cues = clipboard.cues;
    const first = Math.min(...cues.map((c) => c.start));
    const pasted = cues.map((c) => ({ ...structuredClone(c), id: newId(), start: c.start - first + at, end: c.end - first + at, sourceID: undefined }));
    s.apply((p) => {
      if (pasted.some((c) => isCueLocked(p, c))) throw new Error(t('This subtitle row is locked'));
      const end = p.duration;
      const kept = pasted.filter((c) => c.start < end).map((c) => ({ ...c, end: Math.min(c.end, end) }));
      const next = { ...p, cues: [...p.cues, ...kept].sort((a, b) => a.start - b.start) };
      validate(next);
      return next;
    }, { select: { kind: 'cue', ids: pasted.map((c) => c.id) } });
    return;
  }
  const { clips: copiedClips, layers: copiedLayers } = clipboard;
  const ids: string[] = [];
  s.apply((p) => {
    let next = p;
    if (copiedClips.length) {
      const list = clips(next).slice();
      // Insert after the clip under the playhead (or at the end).
      let t0 = 0, index = list.length;
      for (let i = 0; i < list.length; i++) {
        const start = t0 + (list[i].timelineGap ?? 0) - (i ? list[i].transition : 0);
        const end = start + clipDuration(list[i]);
        if (at >= start && at < end) { index = i + 1; break; }
        t0 = end;
      }
      const copies = copiedClips.map((c) => { const id = newId(); ids.push(id); return { ...structuredClone(c), id, transition: 0, timelineGap: undefined }; });
      list.splice(index, 0, ...copies);
      next = replacingClips(next, list);
    }
    if (copiedLayers.length) {
      const first = Math.min(...copiedLayers.map((l) => l.start));
      const copies = copiedLayers.map((l) => { const id = newId(); ids.push(id); return { ...structuredClone(l), start: l.start - first + at, clip: { ...structuredClone(l.clip), id } }; });
      next = replacingLayers(next, [...layers(next), ...copies]);
    }
    return next;
  }, { select: { kind: 'clip', ids } });
}

export function handleShortcut(e: KeyboardEvent) {
  if (isTyping(e.target)) return;
  const mod = e.metaKey || e.ctrlKey;
  const kLower = e.key.toLowerCase();
  const perfShortcut = perfStore.getSettings().shortcut;
  // Performance Monitor toggle works even while dialogs are open, but never while typing in text fields.
  if (
    (perfShortcut === 'Mod+Shift+P' && mod && e.shiftKey && !e.altKey && kLower === 'p') ||
    (perfShortcut === 'Alt+Shift+P' && e.altKey && e.shiftKey && !mod && kLower === 'p')
  ) {
    e.preventDefault();
    perfStore.toggleOverlay();
    return;
  }
  if (document.querySelector('[role="dialog"]')) return;
  const s = useEditor.getState();
  const key = e.key;
  const run = (fn: () => void) => { e.preventDefault(); fn(); };
  if (mod) {
    const k = key.toLowerCase();
    if (k === 'z' && e.shiftKey) return run(s.redo);
    if (k === 'z') return run(s.undo);
    if (k === 'y') return run(s.redo);
    if (k === 's') return run(() => void saveProject());
    if (k === 'e') return run(() => s.setDialog('export'));
    if (k === 'i') return run(() => void pickAndImport());
    if (k === 'c') return run(copySelection);
    if (k === 'x') return run(() => { copySelection(); deleteSelection(true); });
    if (k === 'v') return run(paste);
    if (k === 'd') return run(duplicateSelection);
    if (k === 'a' && s.selection.kind === 'cue') return run(() => { const lang = s.project.cues.find((c) => c.id === s.selection.ids[0])?.language; s.select({ kind: 'cue', ids: s.project.cues.filter((c) => c.language === lang).map((c) => c.id) }); });
    return;
  }
  if (e.altKey) return;
  switch (key) {
    case ' ': return run(togglePlay);
    case 'ArrowLeft': return run(() => (e.shiftKey ? seek(currentPlayheadMs() - 1000) : step(-1)));
    case 'ArrowRight': return run(() => (e.shiftKey ? seek(currentPlayheadMs() + 1000) : step(1)));
    case 'Home': return run(() => seek(0));
    case 'End': return run(() => seek(s.project.duration - frameMs()));
    case 'Delete': case 'Backspace': return run(() => deleteSelection(true));
    case 's': case 'S': return run(splitAtPlayhead);
    case 'i': case 'I': return run(() => useEditor.setState({ inPoint: Math.round(currentPlayheadMs()) }));
    case 'o': case 'O': return run(() => useEditor.setState({ outPoint: Math.round(currentPlayheadMs()) }));
    case 'Escape': return run(() => s.select({ kind: 'none', ids: [] }));
  }
}

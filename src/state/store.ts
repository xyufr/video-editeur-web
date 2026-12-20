// Editor state (Zustand). Projects are immutable values: every edit commits a new Project and pushes the
// previous one on the undo stack (snapshot undo, like the native EditorController). Edits that the core
// rejects (EditError) leave the project untouched and show the translated message.
import { create } from 'zustand';
import type { CubeLUT } from '../core/lut';
import { newProject } from '../core/project';
import type { Project } from '../core/types';
import { EditError, newId } from '../core/util';
import type { MediaInfo, MediaKind } from '../media/probe';
import type { ResolvedMedia, MediaResolver } from '../engine/render';
import { detectLanguage, type Lang, tc } from '../i18n';

export interface MediaItem {
  id: string;
  /** Path stored in the project (`local:<id>/<name>`). */
  path: string;
  name: string;
  size: number;
  lastModified: number;
  type: string;
  kind: MediaKind;
  file?: File;
  handle?: FileSystemFileHandle;
  info?: MediaInfo;
  status: 'probing' | 'ready' | 'offline' | 'error' | 'permission';
  error?: string;
}

export type SelectionKind = 'none' | 'clip' | 'music' | 'cue';
export interface Selection { kind: SelectionKind; ids: string[] }

export interface Toast { id: number; kind: 'info' | 'error' | 'success' | 'warning'; text: string; action?: { label: string; run: () => void } }

export type PanelId = 'media' | 'inspector' | 'timeline';
export type SaveStatus = 'idle' | 'unsaved' | 'saving' | 'saved' | 'error';
export type AutosaveIntervalMs = 1500 | 5000 | 15000 | 30000;

export interface Prefs {
  lang: Lang;
  previewQuality: 'auto' | 'full' | 'half' | 'quarter';
  snapping: boolean;
  leftWidth: number;
  rightWidth: number;
  timelineHeight: number;
  collapsed: Partial<Record<PanelId, boolean>>;
  showDiagnostics: boolean;
  compositor: 'auto' | 'canvas2d';
  theme: Theme;
  /** Translation engine (remembered locally). */
  translationEngine: 'auto' | 'small100' | 'opus';
  /** Automatically persist project changes to this browser's IndexedDB. */
  autosave: boolean;
  /** Debounce delay (ms) before an automatic save runs after edits pause. */
  autosaveIntervalMs: AutosaveIntervalMs;
}

export type Theme = 'dark' | 'light' | 'sunny';
export const THEMES: Theme[] = ['light', 'sunny', 'dark'];
const THEME_COLOR: Record<Theme, string> = { dark: '#101217', light: '#e9ecf1', sunny: '#f3e3b3' };

/** Puts the theme on <html data-theme> (index.css switches its palette on it) and the browser's theme colour. */
export function applyTheme(theme: Theme) {
  const t = THEMES.includes(theme) ? theme : 'dark';
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[t]);
}

const PREFS_KEY = 'vew.prefs.v1';

function loadPrefs(): Prefs {
  const defaults: Prefs = {
    lang: detectLanguage(), previewQuality: 'auto', snapping: true, leftWidth: 280, rightWidth: 320, timelineHeight: 300,
    collapsed: {}, showDiagnostics: false, compositor: 'auto', theme: 'dark', translationEngine: 'auto',
    autosave: true, autosaveIntervalMs: 1500,
  };
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw ? { ...defaults, ...(JSON.parse(raw) as Partial<Prefs>) } : defaults;
  } catch { return defaults; }
}

export interface EditorState {
  project: Project;
  projectId: string;
  projectName: string;
  /** Reference to the last saved Project & name (O(1) dirty check without JSON.stringify). */
  savedProject: Project;
  savedProjectName: string;
  savedJson: string;
  saveStatus: SaveStatus;
  lastSavedAt: number | null;
  saveError: string | null;
  revision: number;
  past: Project[];
  future: Project[];
  media: MediaItem[];
  luts: Record<string, CubeLUT>;
  selection: Selection;
  playhead: number;
  playing: boolean;
  prefs: Prefs;
  toasts: Toast[];
  inPoint?: number;
  outPoint?: number;
  dialog: null | 'export' | 'ai' | 'settings' | 'projects' | 'shortcuts' | 'about' | 'relink';
  apply(fn: (p: Project) => Project, options?: { select?: Selection }): boolean;
  replaceProject(p: Project, info: { id: string; name: string; savedJson?: string; savedAt?: number | null }): void;
  undo(): void;
  redo(): void;
  setPlayhead(ms: number): void;
  setPlaying(v: boolean): void;
  select(sel: Selection): void;
  toast(text: string, kind?: Toast['kind'], action?: Toast['action']): void;
  dismissToast(id: number): void;
  setPrefs(p: Partial<Prefs>): void;
  setMedia(fn: (m: MediaItem[]) => MediaItem[]): void;
  setLut(path: string, cube: CubeLUT): void;
  setDialog(d: EditorState['dialog']): void;
  setProjectName(name: string): void;
  setSaveState(patch: { saveStatus?: SaveStatus; lastSavedAt?: number | null; saveError?: string | null }): void;
  markSaved(snapshot?: { project: Project; projectName: string; projectId: string }, savedAt?: number): void;
}

let toastId = 1;
let livePlayheadMs = 0;

/** Latest playhead position in ms without triggering Zustand updates (stays exact during 60 Hz playback & scrubbing). */
export function getLivePlayhead(): number { return livePlayheadMs; }
export function setLivePlayhead(ms: number): void { livePlayheadMs = Math.max(0, ms); }
const HISTORY_LIMIT_DEFAULT = 150;
const HISTORY_LIMIT_LARGE = 60; // Cap snapshot count when project has 500+ cues/clips to keep memory bounded

function historyLimitFor(p: Project): number {
  const items = p.cues.length + (p.videoClips?.length ?? 0) + (p.videoLayers?.length ?? 0);
  return items > 500 ? HISTORY_LIMIT_LARGE : HISTORY_LIMIT_DEFAULT;
}

const initialProject = newProject();

export const useEditor = create<EditorState>((set, get) => ({
  project: initialProject,
  projectId: newId(),
  projectName: '',
  savedProject: initialProject,
  savedProjectName: '',
  savedJson: '',
  saveStatus: 'idle',
  lastSavedAt: null,
  saveError: null,
  revision: 0,
  past: [],
  future: [],
  media: [],
  luts: {},
  selection: { kind: 'none', ids: [] },
  playhead: 0,
  playing: false,
  prefs: loadPrefs(),
  toasts: [],
  dialog: null,

  apply(fn, options) {
    const before = get().project;
    try {
      const after = fn(before);
      if (after === before) return true;
      const limit = historyLimitFor(after);
      set((s) => ({
        project: after,
        past: [...s.past.slice(-limit + 1), before],
        future: [],
        revision: s.revision + 1,
        selection: options?.select ?? s.selection,
        saveStatus: s.savedProject === after && s.savedProjectName === s.projectName ? (s.lastSavedAt ? 'saved' : 'idle') : 'unsaved',
        saveError: null,
      }));
      return true;
    } catch (error) {
      const text = error instanceof EditError ? tc(error.key, error.args) : error instanceof Error ? error.message : String(error);
      get().toast(text, 'error');
      return false;
    }
  },

  replaceProject(p, info) {
    livePlayheadMs = 0;
    const savedAt = info.savedAt ?? null;
    set((s) => ({
      project: p, projectId: info.id, projectName: info.name,
      savedProject: p, savedProjectName: info.name, savedJson: info.savedJson ?? '',
      saveStatus: savedAt || info.savedJson ? 'saved' : 'idle',
      lastSavedAt: savedAt,
      saveError: null,
      past: [], future: [], revision: s.revision + 1, selection: { kind: 'none', ids: [] }, playhead: 0,
    }));
  },

  undo() {
    const { past, project, future } = get();
    if (!past.length) return;
    const next = past[past.length - 1];
    set((s) => ({
      project: next, past: past.slice(0, -1), future: [project, ...future], revision: s.revision + 1,
      saveStatus: s.savedProject === next && s.savedProjectName === s.projectName ? (s.lastSavedAt ? 'saved' : 'idle') : 'unsaved',
      saveError: null,
    }));
  },

  redo() {
    const { past, project, future } = get();
    if (!future.length) return;
    const next = future[0];
    set((s) => ({
      project: next, past: [...past, project], future: future.slice(1), revision: s.revision + 1,
      saveStatus: s.savedProject === next && s.savedProjectName === s.projectName ? (s.lastSavedAt ? 'saved' : 'idle') : 'unsaved',
      saveError: null,
    }));
  },

  setPlayhead: (ms) => {
    const clamped = Math.max(0, ms);
    livePlayheadMs = clamped;
    set({ playhead: clamped });
  },
  setPlaying: (playing) => set({ playing }),
  select: (selection) => set({ selection }),
  toast(text, kind = 'info', action) {
    const id = toastId++;
    set((s) => ({ toasts: [...s.toasts.slice(-4), { id, kind, text, action }] }));
    setTimeout(() => get().dismissToast(id), kind === 'error' ? 9000 : 5000);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  setPrefs(p) {
    const prefs = { ...get().prefs, ...p };
    // Before the state change, so components (the timeline canvas) redraw with the new palette.
    if (p.theme) applyTheme(p.theme);
    set({ prefs });
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* storage full or disabled */ }
  },
  setMedia: (fn) => set((s) => ({ media: fn(s.media) })),
  setLut: (path, cube) => set((s) => ({ luts: { ...s.luts, [path]: cube } })),
  setDialog: (dialog) => set({ dialog }),
  setProjectName: (projectName) => set((s) => {
    if (projectName === s.projectName) return s;
    const dirty = s.savedProject !== s.project || s.savedProjectName !== projectName;
    return {
      projectName,
      revision: s.revision + 1,
      saveStatus: dirty ? 'unsaved' : (s.lastSavedAt ? 'saved' : 'idle'),
      saveError: null,
    };
  }),
  setSaveState: (patch) => set((s) => ({
    saveStatus: patch.saveStatus ?? s.saveStatus,
    lastSavedAt: patch.lastSavedAt !== undefined ? patch.lastSavedAt : s.lastSavedAt,
    saveError: patch.saveError !== undefined ? patch.saveError : s.saveError,
  })),
  markSaved: (snapshot, savedAt = Date.now()) => set((s) => {
    if (snapshot && s.projectId !== snapshot.projectId) return s;
    const savedProject = snapshot ? snapshot.project : s.project;
    const savedProjectName = snapshot ? snapshot.projectName : s.projectName;
    const stillDirty = savedProject !== s.project || savedProjectName !== s.projectName;
    return {
      savedProject,
      savedProjectName,
      savedJson: s.savedJson || 'saved',
      lastSavedAt: savedAt,
      saveStatus: stillDirty ? 'unsaved' : 'saved',
      saveError: null,
    };
  }),
}));

export const isDirty = (s: Pick<EditorState, 'project' | 'savedProject' | 'projectName' | 'savedProjectName'>) =>
  s.savedProject !== s.project || s.savedProjectName !== s.projectName;

const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** Resolve project media paths to local files. Paths from the native app are matched by file name (relink). */
export function resolverFor(media: MediaItem[], luts: Record<string, CubeLUT>): MediaResolver {
  const byPath = new Map<string, MediaItem>();
  const byName = new Map<string, MediaItem>();
  for (const m of media) {
    if (!m.file) continue;
    byPath.set(m.path, m);
    if (!byName.has(m.name)) byName.set(m.name, m);
  }
  const resolve = (path: string) => byPath.get(path) ?? byName.get(baseName(path));
  return {
    media(path: string): ResolvedMedia | undefined {
      const m = resolve(path);
      if (!m?.file) return undefined;
      const kind = m.kind === 'image' ? 'image' : m.kind === 'audio' ? 'audio' : 'video';
      return { file: m.file, kind, width: m.info?.width, height: m.info?.height, fps: m.info?.fps };
    },
    lut(path: string) { return luts[path] ?? luts[resolve(path)?.path ?? ''] ; },
  };
}

export function mediaForPath(media: MediaItem[], path: string): MediaItem | undefined {
  return media.find((m) => m.path === path) ?? media.find((m) => m.name === baseName(path));
}

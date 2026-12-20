// Independent pub/sub store for the Performance Monitor.
// Deliberately isolated from Zustand `useEditor` so 1–4 Hz telemetry updates NEVER re-render the editor tree.
import { DEFAULT_PERF_SETTINGS, type PerfSettings, type PerfSnapshot } from './types';

const STORAGE_KEY = 'vew.perf.v1';

function loadSettings(): PerfSettings {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
    if (!raw) return { ...DEFAULT_PERF_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<PerfSettings>;
    return {
      ...DEFAULT_PERF_SETTINGS,
      ...parsed,
      // Safety: never restore clickThrough blindly on boot so the user can't get locked out.
      clickThrough: false,
      opacity: typeof parsed.opacity === 'number' ? Math.max(0.35, Math.min(0.98, parsed.opacity)) : DEFAULT_PERF_SETTINGS.opacity,
    };
  } catch {
    return { ...DEFAULT_PERF_SETTINGS };
  }
}

function saveSettings(s: PerfSettings): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {
    // storage disabled or full
  }
}

type SettingsListener = (settings: PerfSettings) => void;
type SnapshotListener = (snapshot: PerfSnapshot) => void;

class PerformanceMetricsStore {
  private settings: PerfSettings = loadSettings();
  private snapshot: PerfSnapshot | null = null;
  private settingsListeners = new Set<SettingsListener>();
  private snapshotListeners = new Set<SnapshotListener>();

  getSettings(): PerfSettings {
    return this.settings;
  }

  updateSettings(patch: Partial<PerfSettings>): void {
    const next: PerfSettings = { ...this.settings, ...patch };
    // Keep enabled & visible coherent: turning visible on enables monitoring; disabling hides overlay.
    if (patch.visible === true && !next.enabled) next.enabled = true;
    if (patch.enabled === false) { next.visible = false; next.clickThrough = false; }
    if (patch.visible === false) next.clickThrough = false;
    this.settings = next;
    saveSettings(next);
    for (const fn of this.settingsListeners) fn(next);
  }

  toggleOverlay(): void {
    const cur = this.settings;
    if (cur.visible && cur.clickThrough) {
      // Pressing toggle while click-through first unlocks interaction so user isn't stuck.
      this.updateSettings({ clickThrough: false });
      return;
    }
    const nextVisible = !cur.visible;
    this.updateSettings({ visible: nextVisible, enabled: nextVisible || cur.enabled });
  }

  resetPosition(): void {
    this.updateSettings({ position: null, size: null, collapsed: false, minimized: false, clickThrough: false });
  }

  subscribeSettings(fn: SettingsListener): () => void {
    this.settingsListeners.add(fn);
    return () => { this.settingsListeners.delete(fn); };
  }

  getSnapshot(): PerfSnapshot | null {
    return this.snapshot;
  }

  publishSnapshot(snap: PerfSnapshot): void {
    this.snapshot = snap;
    for (const fn of this.snapshotListeners) fn(snap);
  }

  subscribeSnapshot(fn: SnapshotListener): () => void {
    this.snapshotListeners.add(fn);
    return () => { this.snapshotListeners.delete(fn); };
  }
}

export const perfStore = new PerformanceMetricsStore();

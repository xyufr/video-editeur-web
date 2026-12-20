import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newProject } from '../../src/core/project';
import { AutosaveController } from '../../src/state/autosave';
import { isDirty, useEditor } from '../../src/state/store';

describe('AutosaveController', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('coalesces rapid edits via debounce into a single persist call', async () => {
    const persist = vi.fn(async () => true);
    const ctrl = new AutosaveController({ persist });

    ctrl.schedule(1500);
    await vi.advanceTimersByTimeAsync(1000);
    ctrl.schedule(1500);
    await vi.advanceTimersByTimeAsync(1000);
    expect(persist).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(500);
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it('flushes via max-wait even during continuous editing', async () => {
    const persist = vi.fn(async () => true);
    const ctrl = new AutosaveController({ persist });

    // Edit every 1000 ms (shorter than 1500 ms debounce), with 4500 ms maxWait
    for (let i = 0; i < 4; i++) {
      ctrl.schedule(1500, 4500);
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(persist).not.toHaveBeenCalled();

    ctrl.schedule(1500, 4500);
    await vi.advanceTimersByTimeAsync(500);
    expect(persist).toHaveBeenCalledTimes(1);
    ctrl.cancel();
  });

  it('serializes overlapping flushes and runs one follow-up pass for edits made mid-write', async () => {
    let active = 0;
    let maxActive = 0;
    const resolvers: (() => void)[] = [];
    const persist = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          active++;
          maxActive = Math.max(maxActive, active);
          resolvers.push(() => {
            active--;
            resolve(true);
          });
        }),
    );
    const ctrl = new AutosaveController({ persist });

    const p1 = ctrl.flush();
    expect(ctrl.isSaving).toBe(true);
    const p2 = ctrl.flush();
    const p3 = ctrl.flush();

    expect(persist).toHaveBeenCalledTimes(1);
    resolvers.shift()!();
    await Promise.resolve();
    await Promise.resolve();
    // Queued follow-up pass runs exactly once (p2 & p3 coalesced)
    expect(persist).toHaveBeenCalledTimes(2);
    expect(maxActive).toBe(1);

    resolvers.shift()!();
    expect(await Promise.all([p1, p2, p3])).toEqual([true, true, true]);
    expect(ctrl.isSaving).toBe(false);
  });

  it('cancels pending timers and does not loop on failed persists', async () => {
    const persist = vi.fn(async () => { throw new Error('QuotaExceededError'); });
    const ctrl = new AutosaveController({ persist });

    ctrl.schedule(1000);
    ctrl.cancel();
    await vi.advanceTimersByTimeAsync(5000);
    expect(persist).not.toHaveBeenCalled();

    expect(await ctrl.flush()).toBe(false);
    expect(persist).toHaveBeenCalledTimes(1);
  });
});

describe('editor save state & race-safe markSaved', () => {
  it('tracks project name edits as dirty and keeps dirty state if a newer edit arrives before save finishes', () => {
    const p0 = newProject();
    useEditor.getState().replaceProject(p0, { id: 'proj-1', name: 'Initial' });
    expect(isDirty(useEditor.getState())).toBe(false);
    expect(useEditor.getState().saveStatus).toBe('idle');

    // Renaming marks dirty and bumps revision
    const rev0 = useEditor.getState().revision;
    useEditor.getState().setProjectName('Renamed');
    expect(useEditor.getState().revision).toBe(rev0 + 1);
    expect(isDirty(useEditor.getState())).toBe(true);
    expect(useEditor.getState().saveStatus).toBe('unsaved');

    const snapshotA = {
      project: useEditor.getState().project,
      projectName: useEditor.getState().projectName,
      projectId: useEditor.getState().projectId,
    };

    // Simulate a newer edit arriving while snapshotA is still being written
    useEditor.getState().apply((p) => ({ ...p, duration: 5000 }));
    useEditor.getState().markSaved(snapshotA, 123456);
    expect(isDirty(useEditor.getState())).toBe(true);
    expect(useEditor.getState().saveStatus).toBe('unsaved');

    // Saving the latest snapshot clears dirty and marks saved
    const snapshotB = {
      project: useEditor.getState().project,
      projectName: useEditor.getState().projectName,
      projectId: useEditor.getState().projectId,
    };
    useEditor.getState().markSaved(snapshotB, 123999);
    expect(isDirty(useEditor.getState())).toBe(false);
    expect(useEditor.getState().saveStatus).toBe('saved');
    expect(useEditor.getState().lastSavedAt).toBe(123999);
  });
});

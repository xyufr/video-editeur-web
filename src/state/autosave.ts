// Debounced + max-wait + serialized autosave coordinator.
// Ensures rapid edits coalesce into a single IndexedDB write, continuous edits never starve
// persistence, and concurrent writes never race or overwrite newer edits.

export interface AutosaveOptions {
  persist: () => Promise<boolean>;
}

export class AutosaveController {
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private maxWaitTimer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: Promise<boolean> | null = null;
  private queued = false;

  constructor(private readonly opts: AutosaveOptions) {}

  /** Schedule a save after `debounceMs` of idle time, guaranteed to flush within `maxWaitMs` under continuous edits. */
  schedule(debounceMs: number, maxWaitMs = Math.max(debounceMs * 3, 15_000)): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.flush();
    }, Math.max(0, debounceMs));

    if (!this.maxWaitTimer) {
      this.maxWaitTimer = setTimeout(() => {
        this.maxWaitTimer = null;
        void this.flush();
      }, Math.max(debounceMs, maxWaitMs));
    }
  }

  /** Cancel any pending scheduled timers (e.g. on project switch or manual save). */
  cancel(): void {
    if (this.debounceTimer) { clearTimeout(this.debounceTimer); this.debounceTimer = null; }
    if (this.maxWaitTimer) { clearTimeout(this.maxWaitTimer); this.maxWaitTimer = null; }
  }

  /** Flush immediately; if a write is already in progress, queues one follow-up pass once it settles. */
  flush(): Promise<boolean> {
    this.cancel();
    if (this.inFlight) {
      this.queued = true;
      return this.inFlight;
    }
    this.inFlight = this.runLoop().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  get isSaving(): boolean {
    return this.inFlight !== null;
  }

  private async runLoop(): Promise<boolean> {
    let lastResult = false;
    do {
      this.queued = false;
      try {
        lastResult = await this.opts.persist();
      } catch {
        this.queued = false;
        return false;
      }
      if (!lastResult) {
        this.queued = false;
        return false;
      }
    } while (this.queued);
    return lastResult;
  }
}

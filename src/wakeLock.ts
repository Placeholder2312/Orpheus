interface Sentinel {
  released: boolean;
  release(): Promise<void>;
}

interface WakeLockApi {
  request(type: 'screen'): Promise<Sentinel>;
}

/**
 * Keeps the screen on while wanted (playing a song, listening on the mic).
 * Browsers drop the lock when the page is hidden, so it is taken again on return.
 * Unsupported or refused requests are ignored; the app works the same without it.
 */
export class WakeLockHolder {
  private sentinel: Sentinel | null = null;
  private wanted = false;
  private pending = false;

  private onVisible = (): void => {
    if (this.wanted && document.visibilityState === 'visible') void this.acquire();
  };

  constructor() {
    document.addEventListener('visibilitychange', this.onVisible);
  }

  set(on: boolean): void {
    this.wanted = on;
    if (on) void this.acquire();
    else void this.drop();
  }

  dispose(): void {
    this.wanted = false;
    document.removeEventListener('visibilitychange', this.onVisible);
    void this.drop();
  }

  private async acquire(): Promise<void> {
    const api = (navigator as Navigator & { wakeLock?: WakeLockApi }).wakeLock;
    if (!api || this.pending || (this.sentinel && !this.sentinel.released)) return;
    this.pending = true;
    try {
      this.sentinel = await api.request('screen');
    } catch {
      this.sentinel = null;
    } finally {
      this.pending = false;
    }
    if (!this.wanted) await this.drop();
  }

  private async drop(): Promise<void> {
    const held = this.sentinel;
    this.sentinel = null;
    if (!held || held.released) return;
    try {
      await held.release();
    } catch {
      // already released by the browser
    }
  }
}

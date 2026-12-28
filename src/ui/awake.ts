/** Keeps the screen on while somebody skis without touching it: a thumb that rests on the glass is no touch, and in front of the camera nobody is near. */
export class StayAwake {
  private wanted = false;
  private busy = false;
  /** Low battery, or not allowed in this browser: not asked again before the next run. */
  private refused = false;
  private lock: WakeLockSentinel | null = null;

  constructor() {
    if (typeof document === 'undefined') return;
    // The browser lets go of the lock when the page is hidden.
    document.addEventListener('visibilitychange', () => void this.settle());
  }

  /** May be called in every frame. */
  want(on: boolean): void {
    if (on === this.wanted) return;
    this.wanted = on;
    this.refused = false;
    void this.settle();
  }

  private get held(): boolean {
    return this.lock !== null && !this.lock.released;
  }

  private async settle(): Promise<void> {
    if (this.busy || this.refused || document.hidden || !navigator.wakeLock) return;
    this.busy = true;
    try {
      while (this.held !== this.wanted) {
        if (this.wanted) this.lock = await navigator.wakeLock.request('screen');
        else await this.lock?.release();
      }
    } catch {
      this.refused = true;
    }
    this.busy = false;
  }
}

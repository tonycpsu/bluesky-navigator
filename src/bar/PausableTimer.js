// A timer that can be paused and goes on from where it was

export class PausableTimer {
  /**
   * @param {{setTimeout: Function, clearTimeout: Function, now: () => number}} timers
   * @param {() => void} onDone
   */
  constructor(timers, onDone) {
    this.timers = timers;
    this.onDone = onDone;
    this.durationMs = 0;
    this.elapsedMs = 0;
    this.startedAt = null;
    this.timeout = null;
    /** Whether its time is over. */
    this.isDone = false;
  }

  /** Begin anew, paused: `resume` makes it run. */
  reset(durationMs) {
    this.pause();
    this.durationMs = durationMs;
    this.elapsedMs = 0;
    this.isDone = false;
  }

  /** Change how long it takes in all. One whose time was over goes on if that is longer. */
  setDuration(durationMs) {
    if (durationMs === this.durationMs) return;
    const isRunning = this.timeout !== null;
    this.pause();
    this.durationMs = durationMs;
    if (this.elapsedMs < durationMs) this.isDone = false;
    if (isRunning) this.resume();
  }

  pause() {
    if (this.timeout === null) return;
    this.timers.clearTimeout(this.timeout);
    this.timeout = null;
    // The clock can be set back
    this.elapsedMs += Math.max(0, this.timers.now() - this.startedAt);
  }

  resume() {
    if (this.isDone || this.timeout !== null) return;
    this.startedAt = this.timers.now();
    const leftMs = Math.max(0, this.durationMs - this.elapsedMs);
    this.timeout = this.timers.setTimeout(() => {
      this.timeout = null;
      this.elapsedMs = this.durationMs;
      this.isDone = true;
      this.onDone();
    }, leftMs);
  }
}

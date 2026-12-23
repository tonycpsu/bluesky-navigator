// Timer and page-visibility helpers shared by the thread and topic pollers.

/** The browser's timers and clock, replaceable in tests. */
export const REAL_TIMERS = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
  now: () => Date.now(),
};

/** The page's visibility, replaceable in tests. */
export const REAL_VISIBILITY = {
  isHidden: () => typeof document !== 'undefined' && document.hidden,
  onChange: (cb) => {
    document.addEventListener('visibilitychange', cb);
    return () => document.removeEventListener('visibilitychange', cb);
  },
};

/** One poller's timeouts: its next scheduled run, and the sleeps of the work in progress. */
export class PollerTimeouts {
  /** @param {{setTimeout: Function, clearTimeout: Function}} timers */
  constructor(timers) {
    this.timers = timers;
    this.runId = null;
    this.sleepers = new Set();
  }

  /**
   * Schedule the next run, in place of any already scheduled.
   * @param {() => void} run
   * @param {number} ms
   */
  schedule(run, ms) {
    this.unschedule();
    this.runId = this.timers.setTimeout(() => {
      this.runId = null;
      run();
    }, ms);
  }

  /** Cancel the scheduled run, if any. */
  unschedule() {
    if (this.runId !== null) {
      this.timers.clearTimeout(this.runId);
      this.runId = null;
    }
  }

  /**
   * Wait, or until `wakeAll`. Several sleeps can overlap.
   * @param {number} ms
   * @returns {Promise<void>}
   */
  sleep(ms) {
    return new Promise((resolve) => {
      const sleeper = { id: null, resolve: null };
      sleeper.resolve = () => {
        this.sleepers.delete(sleeper);
        resolve();
      };
      sleeper.id = this.timers.setTimeout(sleeper.resolve, ms);
      this.sleepers.add(sleeper);
    });
  }

  /** End every sleep now. */
  wakeAll() {
    for (const sleeper of [...this.sleepers]) {
      this.timers.clearTimeout(sleeper.id);
      sleeper.resolve();
    }
  }
}

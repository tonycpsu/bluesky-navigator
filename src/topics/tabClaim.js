// Lets one browser tab at a time do something, through GM storage.
import { REAL_TIMERS } from '../watch/pollerTools.js';

/** How long a claim waits for another tab's to overwrite it. */
const CLAIM_SETTLE_MS = 100;

/**
 * A claim that tabs share. The last tab to write it has it, and no tab holds it up: one that
 * closes leaves nothing to wait for, and one that takes long can lose it, so check `isMine` again
 * before doing what must be done once.
 *
 * - `take()`: claim it; false if another tab did so at about the same time
 * - `isMine()`: whether no other tab has claimed it since
 * - `read()`: the last claim, `{ startedAt, tabId }`, or null
 * @param {object} options
 * @param {string} options.key GM storage key
 * @param {(key: string, fallback: any) => any} options.getValue GM_getValue
 * @param {(key: string, value: string) => void} options.setValue GM_setValue
 * @param {{setTimeout: Function, now: () => number}} [options.timers]
 * @param {string} options.tabId unique to this tab
 * @returns {{take: () => Promise<boolean>, isMine: () => boolean, read: () => object | null}}
 */
export function createTabClaim({ key, getValue, setValue, timers = REAL_TIMERS, tabId }) {
  function read() {
    try {
      return JSON.parse(getValue(key, 'null'));
    } catch {
      return null;
    }
  }

  const isMine = () => read()?.tabId === tabId;

  async function take() {
    setValue(key, JSON.stringify({ startedAt: timers.now(), tabId }));
    await new Promise((resolve) => timers.setTimeout(resolve, CLAIM_SETTLE_MS));
    return isMine();
  }

  return { take, isMine, read };
}

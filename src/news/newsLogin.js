// When to try the login for the news again after it was refused, as with a wrong app password. All tabs
// share the waiting, which gets longer each time. Only the news wait: others log in as they need to,
// and any login that works ends it, as after the password was changed.

import { timeOf } from '../watch/times.js';

export const LOGIN_GM_KEY = 'bluesky_navigator_news_login';
/** Longer than BlueskyAPI's own pause after a failure, or the next try would fail for that alone. */
const FIRST_WAIT_MS = 2 * 60 * 1000;
const MAX_WAIT_MS = 60 * 60 * 1000;
/** The answers that say no. Without a connection the next try can work. */
const REFUSED = new Set([400, 401, 403, 429]);

/**
 * @param {object} options
 * @param {object} options.api BlueskyAPI
 * @param {(key: string, fallback: any) => any} options.getValue
 * @param {(key: string, value: string) => void} options.setValue
 * @param {() => number} options.now
 * @returns {() => Promise<boolean>} logs in if it is time to; false if it isn't, rejects if that fails
 */
export function createNewsLogin({ api, getValue, setValue, now }) {
  const read = () => {
    try {
      const stored = JSON.parse(getValue(LOGIN_GM_KEY, 'null'));
      return stored?.tries > 0 ? stored : null;
    } catch {
      return null;
    }
  };
  const isWaiting = ({ tries, triedAt }) => {
    const waitMs = Math.min(MAX_WAIT_MS, FIRST_WAIT_MS * 2 ** (tries - 1));
    const sinceMs = now() - timeOf(triedAt);
    // One ahead of now is from before the clock was set back
    return sinceMs >= 0 && sinceMs < waitMs;
  };
  const write = (value) => setValue(LOGIN_GM_KEY, JSON.stringify(value));
  // Once per page: a tab still open with the old password may be waiting again
  let hasEnded = false;
  const end = () => {
    if (!hasEnded && read()) write(null);
    hasEnded = true;
    return true;
  };
  return async () => {
    if (api.agent?.session?.did) return end();
    const before = read();
    const mustWait = Boolean(before) && isWaiting(before);
    // To join one that somebody else has begun costs nothing
    if (mustWait && !api.pendingLogin) return false;
    // Before it is tried, for the other tabs to wait
    if (!mustWait) {
      const triedAt = new Date(now()).toISOString();
      write({ tries: (before?.tries ?? 0) + 1, triedAt });
    }
    try {
      await api.login();
      return end();
    } catch (error) {
      if (!mustWait && !REFUSED.has(error?.status)) write(before);
      throw error;
    }
  };
}

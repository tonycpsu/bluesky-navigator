// Which branches of a watched thread report new replies; reach.js puts this together with how deep
// the watch goes. A watch record may hold `branches`, by the
// rkey of the reply a branch starts at: `{on, at}`, set with that reply's bell. `on` is null where a
// setting was taken back: the reply has none of its own then, and merges know that from `at`. A
// reply's path is the rkeys of the replies above it, from the top, without the watched post.

import { timeOf } from './times.js';

/** Most branch settings a watch keeps; without its setting a branch is on again. */
export const MAX_BRANCHES = 200;
const KEY_RE = /^[\w.~:-]{1,512}$/;

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const isSetting = (on) => typeof on === 'boolean' || on === null;

/**
 * A reply's own setting.
 * @param {{branches?: object}|undefined} record WatchRecord
 * @param {string} rkey
 * @returns {boolean|null} null if it has none
 */
export function ownSetting(record, rkey) {
  const branches = record?.branches;
  const setting = isObject(branches) && Object.hasOwn(branches, rkey) ? branches[rkey] : null;
  return typeof setting?.on === 'boolean' ? setting.on : null;
}

/**
 * Whether new replies in this place are reported: as the nearest setting says, else they are.
 * @param {{branches?: object}|undefined} record WatchRecord
 * @param {string[]|undefined} path the path of a reply
 * @param {string} [rkey] that reply's own key: then this is about the replies below it, which its
 *   own setting decides first
 * @returns {boolean}
 */
export function isBranchOn(record, path, rkey) {
  if (!record?.branches) return true;
  const above = [...(path ?? []), ...(rkey === undefined ? [] : [rkey])];
  const nearest = above.findLast((key) => ownSetting(record, key) !== null);
  return nearest === undefined || ownSetting(record, nearest);
}

/**
 * Since when new replies in this place are reported by a setting, a setting taken back included.
 * @param {{branches?: object}|undefined} record WatchRecord
 * @param {string[]|undefined} path the path of a reply
 * @returns {number|null} in ms; null if they aren't, or no setting tells
 */
export function onSince(record, path) {
  if (!isBranchOn(record, path)) return null;
  let sinceMs = null;
  for (const key of [...(path ?? [])].reverse()) {
    const setting = Object.hasOwn(record?.branches ?? {}, key) ? record.branches[key] : null;
    if (!setting || !isSetting(setting.on)) continue;
    sinceMs = Math.max(sinceMs ?? 0, timeOf(setting.at));
    // Those farther up don't matter
    if (setting.on !== null) break;
  }
  return sinceMs;
}

/** The latest settings, in an order that is the same for every copy that has them. */
function latest(entries, max) {
  return Object.fromEntries(
    entries.sort(([a, x], [b, y]) => timeOf(y.at) - timeOf(x.at) || (a < b ? -1 : 1)).slice(0, max)
  );
}

/**
 * Stored settings without what isn't valid in them, or undefined if none is.
 * @param {any} value
 * @returns {object|undefined}
 */
export function cleanBranches(value) {
  if (!isObject(value)) return undefined;
  const valid = Object.entries(value)
    .filter(([key, setting]) => {
      const isUsable = isSetting(setting?.on) && typeof setting.at === 'string';
      return KEY_RE.test(key) && isUsable && timeOf(setting.at) > 0;
    })
    .map(([key, { on, at }]) => [key, { on, at: new Date(at).toISOString() }]);
  return valid.length > 0 ? latest(valid, MAX_BRANCHES) : undefined;
}

/**
 * Turn the replies below one on or off, or take its setting back.
 * @param {object} record WatchRecord (live)
 * @param {string} rkey the reply
 * @param {boolean|null} on
 * @param {string} nowIso
 * @returns {object} WatchRecord
 */
export function setBranch(record, rkey, on, nowIso) {
  const others = { ...cleanBranches(record.branches) };
  // Later than the setting before, also after the clock was set back, or that one would win merges;
  // and not from before the watch, whose merges would leave it out
  const atMs = Math.max(timeOf(nowIso), timeOf(others[rkey]?.at) + 1, timeOf(record.watchedAt));
  const at = new Date(atMs).toISOString();
  delete others[rkey];
  const branches = { ...latest(Object.entries(others), MAX_BRANCHES - 1), [rkey]: { on, at } };
  return { ...record, branches, updatedAt: nowIso };
}

/** Of settings made at the same time, the one that reports more wins, which loses no news. */
const TIE_RANKS = [false, null, true];

/**
 * Merge the settings of copies of a watch: for each reply the one made last wins, whichever copy
 * was changed last.
 * @param {object[]} copies WatchRecord[]
 * @param {string} [sinceIso] when the merged watch began: older settings are of one stopped before
 * @returns {object|undefined}
 */
export function mergeBranches(copies, sinceIso) {
  const merged = {};
  for (const copy of copies) {
    for (const [key, setting] of Object.entries(cleanBranches(copy?.branches) ?? {})) {
      if (timeOf(setting.at) < timeOf(sinceIso)) continue;
      const other = merged[key];
      const diff = other ? timeOf(setting.at) - timeOf(other.at) : 1;
      const isPreferred = () => TIE_RANKS.indexOf(setting.on) > TIE_RANKS.indexOf(other.on);
      if (diff > 0 || (diff === 0 && isPreferred())) merged[key] = setting;
    }
  }
  return cleanBranches(merged);
}

/**
 * The settings of a watch that begins anew at `atIso`: as they were, but not dated before that.
 * @param {object|undefined} branches
 * @param {string} atIso
 * @returns {object|undefined}
 */
export function renewBranches(branches, atIso) {
  // One dated later, by a clock that was ahead, keeps that, or an older copy of it would win
  const renewed = Object.entries(cleanBranches(branches) ?? {}).map(([key, { on, at }]) => [
    key,
    { on, at: timeOf(at) > timeOf(atIso) ? at : atIso },
  ]);
  return cleanBranches(Object.fromEntries(renewed));
}

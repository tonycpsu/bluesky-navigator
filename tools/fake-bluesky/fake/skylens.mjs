/**
 * The fake Skylens: answers the script's request for Skylens' public stats file
 * (`https://skylens.redflag.ps/stats.json`) from the invented world, as `fake/xrpc.mjs` answers
 * bsky.app's XRPC.
 *
 * The script (src/StateManager.js, updateBlockList and handleBlockListResponse) fetches
 * `GET /stats.json` once and reads two lists of `[did, count]` pairs from it:
 *
 * - `teasers.alltime.blocked`: the all-time most-blocked accounts (the script's `all` list)
 * - `top.blocked24h`: the most-blocked accounts of the last 24 hours (its `recent` list)
 *
 * The answer here has only those two lists and `generated` (unix seconds). The real file has
 * many more keys (totals, other top lists, teasers), which the script doesn't read. The shape of
 * the two lists was checked against a real stats.json on 2026-12-07.
 */

import { WALKTHROUGH_NOW } from '../world/world.mjs';

export const SKYLENS_HOST = 'skylens.redflag.ps';

const STATS_PATH = '/stats.json';

/**
 * The answer for a Skylens URL, as `{status, json}`, or `null` for a path the fake doesn't
 * know (the route reports it, which fails the run). The lists come from `world.skylens`
 * (`{all, recent}`, each `[{handle, blockCount}]` of world accounts).
 */
export function skylensResponse(world, url) {
  const { hostname, pathname } = new URL(url);
  if (hostname !== SKYLENS_HOST || pathname !== STATS_PATH) return null;
  const pairs = (list) =>
    world.skylens[list].map(({ handle, blockCount }) => [world.resolve(handle), blockCount]);
  return {
    status: 200,
    json: {
      generated: Math.floor(Date.parse(WALKTHROUGH_NOW) / 1000),
      top: { blocked24h: pairs('recent') },
      teasers: { alltime: { blocked: pairs('all') } },
    },
  };
}

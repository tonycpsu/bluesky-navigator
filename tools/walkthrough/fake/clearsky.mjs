/**
 * The fake Clearsky: answers the script's requests to Clearsky's public API
 * (`api.clearsky.services`) from the invented world, as `fake/xrpc.mjs` answers bsky.app's XRPC.
 *
 * The script calls (src/StateManager.js, updateBlockList; src/handlers/ItemHandler.js,
 * resolveHandleToDidForClearsky):
 *
 * - `GET /api/v1/anon/lists/fun-facts`: the all-time most-blocked accounts
 * - `GET /api/v1/anon/lists/funer-facts`: the recently most-blocked accounts
 * - `GET /api/v1/anon/get-did/:handle`: only when the script's own API login can't resolve a
 *   handle. Not answered here: with the harness's login it is never called, and its real answer
 *   was not checked, so a call to it fails the run like any other unknown path.
 *
 * Both lists are answered as `{ data: { blocked: [...], blockers: [...] }, 'as of': time }`, one
 * `{ Handle, block_count, did }` entry per account. The script reads only `data.blocked[].did`
 * (handleBlockListResponse); the other keys follow Clearsky's API as recalled, not checked against
 * a live answer (a read-only request on 2026-12-02 got a non-JSON answer).
 */

import { WALKTHROUGH_NOW } from '../world/world.mjs';

export const CLEARSKY_HOST = 'api.clearsky.services';

const LIST_PATHS = {
  '/api/v1/anon/lists/fun-facts': 'all',
  '/api/v1/anon/lists/funer-facts': 'recent',
};

/**
 * The answer for a Clearsky URL, as `{status, json}`, or `null` for a path the fake doesn't
 * know (the route reports it, which fails the run). The lists come from `world.clearsky`
 * (`{all, recent}`, each `[{handle, blockCount}]` of world accounts).
 */
export function clearskyResponse(world, url) {
  const { hostname, pathname } = new URL(url);
  if (hostname !== CLEARSKY_HOST) return null;
  const list = LIST_PATHS[pathname];
  if (!list) return null;
  const blocked = world.clearsky[list].map(({ handle, blockCount }) => ({
    Handle: handle,
    block_count: blockCount,
    did: world.resolve(handle),
  }));
  return {
    status: 200,
    json: { data: { blocked, blockers: [] }, 'as of': WALKTHROUGH_NOW },
  };
}

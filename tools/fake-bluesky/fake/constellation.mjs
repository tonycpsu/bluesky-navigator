/**
 * The fake Constellation: answers the script's requests to microcosm's public backlink index
 * (`https://constellation.microcosm.blue`) from the invented world, as `fake/skylens.mjs` answers
 * Skylens.
 *
 * The script (src/blockCounts.js) asks how many block records name an author, one request per
 * author DID, when **Mark accounts blocked by many** (`blockCountEnabled`) is on, and in Block
 * share mode how many follow records name them too:
 *
 *   GET /links/count?target=<did>&collection=app.bsky.graph.block&path=.subject
 *   GET /links/count?target=<did>&collection=app.bsky.graph.follow&path=.subject
 *
 * and reads `total` (a number) from the answer `{"total": 21439}`. The shape was checked against
 * the real service on 2026-12-08.
 */

export const CONSTELLATION_HOST = 'constellation.microcosm.blue';

const COUNT_PATH = '/links/count';

/** The world map each counted collection is answered from. */
const COUNTS_BY_COLLECTION = {
  'app.bsky.graph.block': 'blockCounts',
  'app.bsky.graph.follow': 'followerCounts',
};

/**
 * The answer for a Constellation URL, as `{status, json}`, or `null` for a request the fake
 * doesn't know (another path, or a count of anything but blocks or follows by subject; the
 * route reports it, which fails the run). The count comes from `world.blockCounts` or
 * `world.followerCounts` (DID -> number), 0 for an account not in it.
 */
export function constellationResponse(world, url) {
  const { hostname, pathname, searchParams } = new URL(url);
  if (hostname !== CONSTELLATION_HOST || pathname !== COUNT_PATH) return null;
  const counts = COUNTS_BY_COLLECTION[searchParams.get('collection')];
  if (!counts || searchParams.get('path') !== '.subject') return null;
  const target = searchParams.get('target') ?? '';
  return { status: 200, json: { total: world[counts].get(target) ?? 0 } };
}

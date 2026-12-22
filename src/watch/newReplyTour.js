// The order ] / [ visit a watched thread's new replies in, across the thread page and the
// replies sidecar. Pure helpers (no DOM), so these run in Node.
//
// bsky.app's thread page leaves out many nested replies, so a new reply either has an item on
// the page or is reached through the sidecar: select its closest ancestor on the page (the
// anchor) and open the sidecar at the level that lists it.
import { getLevelReplies } from '../sidecarDrill.js';
import { rkeyOfUri } from './seenBatch.js';

/**
 * @typedef {object} Stop
 * @property {string} key the reply's rkey
 * @property {number} at where it comes in page order (an item index, or just after one)
 * @property {number} [index] the reply's own item index, for a reply on the page
 * @property {number} [anchorIndex] item index of the ancestor whose sidecar shows it
 * @property {object} [anchorNode] that ancestor's thread node
 * @property {object[]} [stack] the nodes to drill into from the anchor, outermost first
 */

/**
 * Where the sidecar can show replies that aren't on the page: grouped under their closest
 * ancestor on the page, and placed after everything the page shows below that ancestor. Within
 * a group, a level's replies come together in the sidecar's order, before the levels below it.
 * @param {object} root thread node (getPostThread) covering the page
 * @param {Map<string, number>} pageIndex rkey -> item index of the posts on the page
 * @param {Set<string>} keys rkeys to locate
 * @param {string} sortOrder the sidecar's reply sort order
 * @returns {Stop[]} the ones found, in visiting order
 */
export function sidecarStops(root, pageIndex, keys, sortOrder) {
  const stops = [];
  /** Returns the last item index within node's subtree, or -1. */
  const walk = (node, anchor, path) => {
    const own = pageIndex.get(rkeyOfUri(node.post.uri));
    const onPage = own !== undefined;
    const here = onPage ? { node, index: own, stops: [] } : anchor;
    const stack = onPage ? [] : [...path, node];
    const children = getLevelReplies(node, { sortOrder });
    if (here) {
      for (const child of children) {
        const key = rkeyOfUri(child.post.uri);
        if (!keys.has(key) || pageIndex.has(key)) continue;
        here.stops.push({ key, anchorIndex: here.index, anchorNode: here.node, stack });
      }
    }
    let last = onPage ? own : -1;
    for (const child of children) last = Math.max(last, walk(child, here, stack));
    if (onPage) stops.push(...here.stops.map((stop) => ({ ...stop, at: last + 0.5 })));
    return last;
  };
  if (root?.post) walk(root, null, []);
  // Groups that end at the same item: the innermost anchor's first
  return stops.sort((a, b) => a.at - b.at || b.anchorIndex - a.anchorIndex);
}

/** The rkeys of every reply in a thread. */
export function threadKeys(root) {
  const keys = new Set();
  const pending = [root];
  while (pending.length > 0) {
    const node = pending.pop();
    if (!node?.post) continue;
    keys.add(rkeyOfUri(node.post.uri));
    pending.push(...(node.replies || []));
  }
  return keys;
}

/**
 * The stop to move to.
 * @param {Stop[]} stops in visiting order
 * @param {{key: string|null, index: number}} current the stop the selection is on (its key), or
 *   the selected item's index when it isn't on one
 * @param {1|-1} direction
 * @returns {Stop|undefined}
 */
export function adjacentStop(stops, { key, index }, direction) {
  const position = key == null ? -1 : stops.findIndex((stop) => stop.key === key);
  if (position >= 0) return stops[position + direction];
  return direction > 0
    ? stops.find((stop) => stop.at > index)
    : stops.filter((stop) => stop.at < index).pop();
}

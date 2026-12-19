// selfReplyPrehide.js
// Which feed items to hide up front because another item's unrolled thread will show them.
//
// With "Unroll threads" on, selecting a post that starts a run of its author's own replies
// unrolls the run into that post's item (ItemHandler.unrollThread, api.unrollThread), and the
// feed's separate items for those replies are hidden then (.unrolled-duplicate). A feed can show
// such a reply as its own item (bsky.app's custom feeds don't group a thread's replies; in any
// feed the later posts of a thread can show as rows below its first post): this module decides
// which of those to hide before the unroll, since the unroll will show them anyway.
//
// Pure: no DOM, no API. The feed handler (FeedItemHandler) gathers the items and the posts and
// applies the result.

/** The DID an at:// URI names, or null for a handle-form or malformed URI. */
export function didOfUri(uri) {
  const match = /^at:\/\/(did:[^/]+)\//.exec(uri || '');
  return match ? match[1] : null;
}

/**
 * The post that starts `uri`'s run of its author's own posts: walk up through parents by the
 * same author until a post whose parent is someone else's (or that has none). That post's
 * unroll (api.unrollThread follows only the author's own replies) is the one that includes
 * `uri`. Returns null when a post on the way is unknown.
 *
 * @param {string} uri
 * @param {(uri: string) => ({authorDid: string, replyParentUri: string|null}|undefined)} infoOf
 * @returns {string|null}
 */
export function selfThreadHead(uri, infoOf) {
  const seen = new Set();
  let cur = uri;
  for (;;) {
    if (seen.has(cur)) return null; // a cycle: bad data
    seen.add(cur);
    const info = infoOf(cur);
    if (!info || info.replyParentUri === undefined) return null;
    const parent = info.replyParentUri;
    if (!parent) return cur;
    const parentAuthor = didOfUri(parent) ?? infoOf(parent)?.authorDid ?? null;
    if (!parentAuthor) return null;
    if (parentAuthor !== info.authorDid) return cur;
    cur = parent;
  }
}

/**
 * The feed items to hide up front: self-replies whose thread an unread item the reader has yet
 * to reach will unroll. An item is hidden when all hold:
 *  - unroll threads is on;
 *  - it is a reply by its author to the author's own post, and the post that starts that run
 *    of the author's posts (its "head", see selfThreadHead) is also a feed item;
 *  - that head item is shown (not hidden by a rule, hide-read or anything else), unread, and
 *    not passed: earlier in reading order than the reply, or later but at or after the
 *    selected item (the reader will reach it and its unroll shows the reply there).
 * Hiding is sticky: an item in `previous` stays hidden while its head item is still a shown
 * item, read or passed or not (reading the thread doesn't bring its replies back). It is shown
 * again when the head item goes (removed, or hidden by a rule).
 *
 * @param {Array<{uri: string|null, authorDid: string|null, replyParentUri?: string|null,
 *   read?: boolean, hidden?: boolean}>} items - the feed's items in reading order (as shown,
 *   i.e. after the sort); `replyParentUri` null for a post that is not a reply, undefined
 *   while unknown; `hidden` for an item not shown for any other reason
 * @param {object} [options]
 * @param {boolean} [options.unrollThreads] - the setting; nothing is hidden without it
 * @param {Map<string, {authorDid: string, replyParentUri: string|null}>} [options.posts] -
 *   other known posts (a thread's posts between a reply and its head that are not feed items)
 * @param {Map<string, string>} [options.previous] - the result of the last run (uri -> head uri)
 * @param {number} [options.selectedIndex] - the selected item's index, -1 (default) for none:
 *   head items before it have been passed
 * @param {number} [options.firstNewHideIndex] - items before this index are only kept hidden,
 *   never newly hidden (default: after the selected item, which the reader has reached)
 * @param {Set<string>} [options.keepVisible] - items never newly hidden
 * @param {Set<string>} [options.exclude] - items never hidden (an unroll that left them out)
 * @returns {Map<string, string>} uri of each item to hide -> uri of the head item that unrolls it
 */
export function selfRepliesToPrehide(items, options = {}) {
  const result = new Map();
  if (!options.unrollThreads) return result;
  const {
    posts = new Map(),
    previous = new Map(),
    selectedIndex = -1,
    firstNewHideIndex = selectedIndex + 1,
    keepVisible = new Set(),
    exclude = new Set(),
  } = options;

  const itemInfo = new Map();
  const indexesOf = new Map();
  items.forEach((item, index) => {
    if (!item?.uri) return;
    if (!itemInfo.has(item.uri)) itemInfo.set(item.uri, item);
    if (!indexesOf.has(item.uri)) indexesOf.set(item.uri, []);
    indexesOf.get(item.uri).push(index);
  });
  const infoOf = (uri) => {
    const own = itemInfo.get(uri);
    if (own && own.replyParentUri !== undefined) return own;
    return posts.get(uri) ?? own;
  };
  // Items hidden so far in this run, by index (an item hidden here can't unroll anything)
  const hiddenIndexes = new Set();

  items.forEach((item, index) => {
    const uri = item?.uri;
    if (!uri || exclude.has(uri) || result.has(uri)) return;
    const head = selfThreadHead(uri, infoOf);
    if (!head || head === uri) return;
    // The head's shown copies, earlier ones first (an earlier one unrolls first)
    const heads = (indexesOf.get(head) || []).filter(
      (j) => j !== index && !items[j].hidden && !hiddenIndexes.has(j)
    );
    if (!heads.length) return;
    const sticky = previous.get(uri) === head;
    if (!sticky) {
      if (index < firstNewHideIndex || keepVisible.has(uri)) return;
      const unrolls = heads.some((j) => !items[j].read && (j < index || j >= selectedIndex));
      if (!unrolls) return;
    }
    result.set(uri, head);
    for (const j of indexesOf.get(uri)) hiddenIndexes.add(j);
  });
  return result;
}

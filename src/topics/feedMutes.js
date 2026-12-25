// Pure: which of the loaded posts are muted now, and by which topic.

/** Split entries into the runs the feed shows together; one without a group is a run alone. */
function groupsOf(entries) {
  const groups = [];
  for (const entry of entries) {
    const last = groups[groups.length - 1];
    if (last && entry.group !== null && last[0].group === entry.group) last.push(entry);
    else groups.push([entry]);
  }
  return groups;
}

/**
 * The posts to be muted, in sets that are muted or wait together: a whole group when its first
 * post matches, else each later post that matches by itself.
 */
function matchesIn(entries) {
  const exempt = new Set(entries.filter((entry) => entry.exempt).map((entry) => entry.id));
  const matches = [];
  for (const group of groupsOf(entries)) {
    if (group.some((entry) => exempt.has(entry.id))) continue;
    if (group[0].tags.length > 0) {
      matches.push({ posts: group, tags: group[0].tags });
      continue;
    }
    for (const entry of group.slice(1)) {
      if (entry.tags.length > 0 && !entry.unrolled) {
        matches.push({ posts: [entry], tags: entry.tags });
      }
    }
  }
  return matches;
}

/** The ids that match but must not be muted yet, because the reader could be looking. */
function heldIds(entries, matches, before) {
  // Every copy of a post counts, since muting an id mutes them all
  const inView = new Set(
    entries.filter((entry) => entry.place !== 'below' || entry.selected).map((entry) => entry.id)
  );
  const held = new Set();
  let size;
  // A held post holds the others of its set, also where it is in the feed a second time
  do {
    size = held.size;
    for (const { posts } of matches) {
      if (!posts.some(({ id }) => inView.has(id) || held.has(id))) continue;
      for (const { id } of posts) if (!before.has(id)) held.add(id);
    }
  } while (held.size > size);
  return held;
}

/**
 * Which loaded posts are muted now.
 *
 * A post muted before stays muted while it still matches. A new match is muted only when
 * `settle` is true, or when every copy of it, and of all it is muted with, is below the screen and
 * not selected.
 *
 * @param {Array<{id: string, tags: object[], exempt: boolean, group: string|null,
 *   unrolled: boolean, place: 'above'|'onScreen'|'below', selected: boolean}>} entries
 *   FeedEntry[], the loaded top-level posts in display order. `id` is the post's URI if known,
 *   else `actor/rkey`; `tags` are its tags in muted topics; `exempt` posts are never muted;
 *   `group` is shared by the posts that the feed shows together, whose entries must be
 *   contiguous and in thread order; `unrolled` posts are inside an unrolled thread.
 * @param {{before: Map<string, object>, settle: boolean, settleTopicIds?: Set<string>}} options
 *   `before` is the last result's `muted`; `settle` is true at a moment the reader caused, or on a
 *   fresh feed; `settleTopicIds` are the topics the reader has just muted, whose posts don't wait
 * @returns {{muted: Map<string, object>, waiting: Set<string>, settled: Map<string, Set<string>>}}
 *   `muted`: the tag to show, by id; `waiting`: the ids that match but aren't muted yet; `settled`:
 *   the muted ids of each of `settleTopicIds` that has any, also those the tag of another topic is
 *   shown for. The caller doesn't apply an id in
 *   `muted` to an entry that is `unrolled`, isn't the first of its group, and whose group's first
 *   post isn't in `muted`; an unrolled thread whose first post is muted goes whole.
 */
export function decideMutes(entries, { before, settle, settleTopicIds = new Set() }) {
  const matches = matchesIn(entries);
  const held = settle ? new Set() : heldIds(entries, matches, before);
  const settled = new Map();
  for (const { posts, tags } of matches) {
    for (const { topicId } of tags) {
      if (!settleTopicIds.has(topicId)) continue;
      if (!settled.has(topicId)) settled.set(topicId, new Set());
      for (const { id } of posts) {
        settled.get(topicId).add(id);
        held.delete(id);
      }
    }
  }
  const muted = new Map();
  for (const { posts, tags } of matches) {
    for (const { id } of posts) {
      if (!held.has(id) && !muted.has(id)) muted.set(id, tags[0]);
    }
  }
  return { muted, waiting: held, settled };
}

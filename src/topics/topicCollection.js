// Pure rules for the collection of posts that trending topics have listed: adding posts, noting
// which topics are trending, merging tabs' copies, and the limits on size and age.
//
// A CollectedTopic is { topicId, name, description, category, rank, listedAt, updatedAt, readAt,
// posts }. Times are in ms, or null for never: `listedAt` is when the topic was last on the
// trending list, `updatedAt` when a read last added a post, `readAt` when its feed was last read.
// A ListedPost is { uri, quote, links, at }. Topics given to these functions are not changed.

const DAY_MS = 24 * 60 * 60 * 1000;

/** Most posts kept for one topic. */
export const MAX_POSTS_PER_TOPIC = 500;
/** Most posts kept in all. */
export const MAX_COLLECTED_POSTS = 20000;
/** How long a topic is kept after it was last listed or updated. */
export const COLLECTED_TTL_MS = 7 * DAY_MS;

const isTime = (value) => value === null || Number.isFinite(value);

function isListedPost(post) {
  return (
    typeof post?.uri === 'string' &&
    (post.quote === null || typeof post.quote === 'string') &&
    Array.isArray(post.links) &&
    post.links.every((link) => typeof link === 'string') &&
    Number.isFinite(post.at)
  );
}

/**
 * Check a topic that may be malformed or written by another version of the script.
 * @param {*} record
 * @param {string} [topicId] the id it must have
 * @returns {object|null} CollectedTopic without its malformed posts, or null if it can't be used
 */
export function readCollected(record, topicId = record?.topicId) {
  const isUsable =
    typeof topicId === 'string' &&
    record?.topicId === topicId &&
    typeof record.name === 'string' &&
    [record.listedAt, record.updatedAt, record.readAt].every(isTime) &&
    Array.isArray(record.posts);
  if (!isUsable) return null;
  return {
    topicId,
    name: record.name,
    description: typeof record.description === 'string' ? record.description : '',
    category: typeof record.category === 'string' ? record.category : '',
    rank: Number.isFinite(record.rank) ? record.rank : null,
    listedAt: record.listedAt,
    updatedAt: record.updatedAt,
    readAt: record.readAt,
    posts: record.posts.filter(isListedPost),
  };
}

/** The later of two times, either of which may be null. */
function laterOf(a, b) {
  if (a === null || b === null) return a ?? b;
  return Math.max(a, b);
}

/** Both lists' posts, each once, newest first, without the oldest over the limit. */
function mergePosts(before, added) {
  const byUri = new Map(before.map((post) => [post.uri, post]));
  for (const { uri, quote, links, at } of added) byUri.set(uri, { uri, quote, links, at });
  return [...byUri.values()].sort((a, b) => b.at - a.at).slice(0, MAX_POSTS_PER_TOPIC);
}

/** A topic with no posts yet, from a trend or a watched topic. */
function newTopic({ topicId, name, description, category, rank }) {
  return {
    topicId,
    name,
    description: description ?? '',
    category: category ?? '',
    rank: rank ?? null,
    listedAt: null,
    updatedAt: null,
    readAt: null,
    posts: [],
  };
}

/** The topic with the name, description, category and rank that `source` has. */
function describedBy(topic, source) {
  return {
    ...topic,
    name: source.name || topic.name,
    description: source.description || topic.description,
    category: source.category || topic.category,
    rank: source.rank ?? topic.rank,
  };
}

/**
 * Add the posts of a read of a topic's feed. Doesn't change `listedAt`: see `noteListed`.
 * @param {object|undefined} topic CollectedTopic, if the topic is already collected
 * @param {object|string} trendOrName a Trend or watched topic, or for a topic already collected
 *   just its name
 * @param {object[]} posts ListedPost[]
 * @param {number} nowMs
 * @returns {object} CollectedTopic
 */
export function addListed(topic, trendOrName, posts, nowMs) {
  const source = typeof trendOrName === 'string' ? { name: trendOrName } : trendOrName;
  if (!topic && !source?.topicId) throw new TypeError('A new topic needs its id');
  const before = topic ?? newTopic(source);
  const known = new Set(before.posts.map((post) => post.uri));
  const merged = mergePosts(before.posts, posts);
  const isUpdated = !topic || merged.some((post) => !known.has(post.uri));
  return {
    ...describedBy(before, source),
    updatedAt: isUpdated ? nowMs : before.updatedAt,
    readAt: nowMs,
    posts: merged,
  };
}

/**
 * Note a read of the trending list. Pass the whole list with one `nowMs`: the topics with the
 * latest `listedAt` are the ones `pruneCollection` takes as still listed.
 * @param {object[]} topics CollectedTopic[]
 * @param {object[]} trends Trend[]
 * @param {number} nowMs
 * @returns {object[]} CollectedTopic[]: only the listed topics, in list order, new ones included
 */
export function noteListed(topics, trends, nowMs) {
  const byId = new Map(topics.map((topic) => [topic.topicId, topic]));
  return trends.map((trend) => ({
    ...describedBy(byId.get(trend.topicId) ?? newTopic(trend), trend),
    listedAt: nowMs,
  }));
}

/**
 * Merge two copies of a topic: the later times, the posts of both, and the rest from the copy
 * listed later.
 * @param {object|null|undefined} stored CollectedTopic
 * @param {object} incoming CollectedTopic; wins if both were listed at the same time
 * @returns {object} CollectedTopic
 */
export function mergeCollected(stored, incoming) {
  if (!stored) return incoming;
  const isStoredLater = (stored.listedAt ?? 0) > (incoming.listedAt ?? 0);
  const [older, newer] = isStoredLater ? [incoming, stored] : [stored, incoming];
  return {
    ...describedBy(older, newer),
    listedAt: laterOf(stored.listedAt, incoming.listedAt),
    updatedAt: laterOf(stored.updatedAt, incoming.updatedAt),
    readAt: laterOf(stored.readAt, incoming.readAt),
    posts: mergePosts(stored.posts, incoming.posts),
  };
}

/**
 * Apply the limits: drop topics that are too old, then, while there are too many posts, whole
 * topics that are off the trending list, longest off it first. That is enough, as the 25 topics on
 * the list have at most 12,500 posts, unless many topics are to be kept: those stay in any case.
 * @param {object[]} topics CollectedTopic[]
 * @param {number} nowMs
 * @param {object} [options]
 * @param {Set<string>} [options.keepIds] topics that are never dropped; their posts still count
 * @returns {{topics: object[], removedIds: string[]}} `topics` are the same objects as given
 */
export function pruneCollection(topics, nowMs, { keepIds = new Set() } = {}) {
  const isTooOld = (t) => nowMs - laterOf(t.listedAt, t.updatedAt) > COLLECTED_TTL_MS;
  const removed = new Set(topics.filter((t) => !keepIds.has(t.topicId) && isTooOld(t)));
  let kept = topics.filter((topic) => !removed.has(topic));

  let excess = kept.reduce((sum, t) => sum + t.posts.length, 0) - MAX_COLLECTED_POSTS;
  const lastListAt = kept.reduce((latest, t) => laterOf(latest, t.listedAt), null);
  const unlisted = kept
    .filter((t) => !keepIds.has(t.topicId))
    .filter((t) => t.listedAt === null || t.listedAt < lastListAt)
    .sort((a, b) => (a.listedAt ?? 0) - (b.listedAt ?? 0));
  for (const topic of unlisted) {
    if (excess <= 0) break;
    removed.add(topic);
    excess -= topic.posts.length;
  }
  kept = kept.filter((topic) => !removed.has(topic));

  return {
    topics: kept,
    removedIds: topics.filter((topic) => removed.has(topic)).map((topic) => topic.topicId),
  };
}

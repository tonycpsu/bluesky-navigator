// Finds more posts on the watched topics: those that quote a post in a topic's feed, share its
// links or, if wanted, reply to its posts. Decides what to ask for; TopicPoller decides when.
import { isEnded, isLiveTopic } from './topicRecords.js';

const MAX_PAGES = 3;
/** Posts can be indexed this late, so a search reads that much further back than the last one. */
const INDEXED_LATE_MS = 10 * 60 * 1000;
const MAX_THREADS = 5;

/** Whether an error says that Bluesky no longer takes such requests. An expired login doesn't. */
function isRefusal(error) {
  return error?.status === 403 || error?.error === 'InvalidRequest' || error?.error === 'Forbidden';
}

/**
 * The searches of one tab's rounds.
 *
 * - `clear()`: forget the targets, as a round begins
 * - `noteTargets(topicId, targets)`: what a watched topic's feed, just read, gives to search for
 * - `run({ getTopics, getOptions, request, onFound })`: search for the noted targets of the active
 *   topics, one request at a time, until all are done or `request` says to stop.
 *   `getOptions()` says which kinds are wanted, and is asked before each request and once it is
 *   answered. `request(what, read)` calls `read` when a request may be made; `what` names it in
 *   the log. `onFound(topicId, { posts, hiddenAuthors, searchedAt })` is called for each page.
 *   `searchedAt` is when the topic's search began (ISO), given with the page that completes the
 *   search for both quotes and links, else null.
 *
 * Once Bluesky refuses a request as invalid or forbidden, no more are made.
 * @param {object} options
 * @param {object} options.source from `createTopicSource`
 * @param {{now: () => number}} options.timers
 * @returns {{clear: () => void, noteTargets: (topicId: string, targets: object) => void,
 *   run: (options: {getTopics: () => object[],
 *     getOptions: () => {search: boolean, replies: boolean},
 *     request: (what: string, read: () => Promise<any>) =>
 *       Promise<{outcome: 'done' | 'skip' | 'stop', value?: any, error?: any}>,
 *     onFound: (topicId: string, result: {posts: object[], hiddenAuthors: string[],
 *       searchedAt: string | null}) => void}) => Promise<void>}}
 */
export function createTopicSearch({ source, timers }) {
  // topicId -> SearchTargets, from this round
  const targets = new Map();
  // topicId -> when it was last searched (ms), whether or not that succeeded
  const triedAt = new Map();
  // topicId -> thread URI -> its reply count when its replies were last read
  const readCounts = new Map();
  let isRefused = false;

  function forgetUnwatched(topics) {
    const watchedIds = new Set(topics.filter(isLiveTopic).map((t) => t.topicId));
    for (const map of [triedAt, readCounts]) {
      for (const id of map.keys()) {
        if (!watchedIds.has(id)) map.delete(id);
      }
    }
  }

  /** The topics with targets, those never searched first, then those tried longest ago. */
  function inOrder(topics) {
    const nowMs = timers.now();
    // A time in the future (the clock was set back) would keep its topic last until then
    const pastOnly = (ms) => (ms <= nowMs ? ms : 0);
    const triedMs = (t) =>
      Math.max(pastOnly(Date.parse(t.searchedAt)), pastOnly(triedAt.get(t.topicId)));
    return topics
      .filter((t) => targets.has(t.topicId))
      .map((topic) => ({ topic, ms: triedMs(topic) }))
      .sort((a, b) => a.ms - b.ms)
      .map(({ topic }) => topic);
  }

  /** The threads that grew most since they were last read. */
  function threadsToRead(topicId) {
    const counts = readCounts.get(topicId);
    return targets
      .get(topicId)
      .threads.map((thread) => ({
        ...thread,
        growth: thread.replyCount - (counts?.get(thread.uri) ?? 0),
      }))
      .filter(({ growth }) => growth > 0)
      .sort((a, b) => b.growth - a.growth)
      .slice(0, MAX_THREADS);
  }

  function noteRead(topicId, { uri, replyCount }) {
    if (!readCounts.has(topicId)) readCounts.set(topicId, new Map());
    readCounts.get(topicId).set(uri, replyCount);
  }

  async function run({ getTopics, getOptions, request, onFound }) {
    let isStopped = false;

    const isWanted = (topicId, option) =>
      !isStopped &&
      !isRefused &&
      getOptions()[option] &&
      getTopics().some((t) => t.topicId === topicId && isLiveTopic(t) && !isEnded(t));

    /** A SearchPage and when it was asked for (ms), or null if it failed or isn't wanted. */
    async function readPage(topicId, option, filter, via, cursor = null) {
      if (!isWanted(topicId, option)) return null;
      let askedAt;
      const { outcome, value, error } = await request(`${topicId} (${via})`, async () => {
        // It may have waited for its turn
        if (!isWanted(topicId, option)) return null;
        askedAt = timers.now();
        triedAt.set(topicId, askedAt);
        return source.search(filter, via, cursor);
      });
      if (outcome === 'stop') isStopped = true;
      if (isRefusal(error)) isRefused = true;
      if (outcome !== 'done' || !value || !isWanted(topicId, option)) return null;
      return { ...value, askedAt };
    }

    async function searchTopic({ topicId, searchedAt, watchedAt }) {
      const { quoted, urls } = targets.get(topicId);
      const searches = [];
      if (quoted.length > 0) searches.push({ filter: { embeddedAtUris: quoted }, via: 'quote' });
      if (urls.length > 0) searches.push({ filter: { urls }, via: 'link' });
      const readBackTo = Date.parse(searchedAt ?? watchedAt) - INDEXED_LATE_MS;
      let incomplete = searches.length;
      let startedAt = null;
      for (const { filter, via } of searches) {
        let cursor = null;
        for (let pages = 1; pages <= MAX_PAGES; pages++) {
          const page = await readPage(topicId, 'search', filter, via, cursor);
          if (!page) break;
          startedAt ??= page.askedAt;
          cursor = page.cursor;
          const isLast =
            !cursor ||
            pages === MAX_PAGES ||
            (page.oldestAt !== null && page.oldestAt <= readBackTo);
          if (isLast) incomplete--;
          onFound(topicId, {
            posts: page.posts,
            hiddenAuthors: page.hiddenAuthors,
            searchedAt: incomplete === 0 ? new Date(startedAt).toISOString() : null,
          });
          if (isLast) break;
        }
      }
    }

    async function readReplies(topicId) {
      for (const thread of threadsToRead(topicId)) {
        const filter = { threadRootUri: thread.uri };
        const page = await readPage(topicId, 'replies', filter, 'reply');
        if (!page) continue;
        noteRead(topicId, thread);
        const { posts, hiddenAuthors } = page;
        onFound(topicId, { posts, hiddenAuthors, searchedAt: null });
      }
    }

    const topics = getTopics();
    forgetUnwatched(topics);
    for (const topic of inOrder(topics)) {
      await searchTopic(topic);
      await readReplies(topic.topicId);
    }
  }

  return {
    clear: () => targets.clear(),
    noteTargets: (topicId, found) => targets.set(topicId, found),
    run,
  };
}

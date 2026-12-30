// Pure copy, grouping and small helpers for watched-thread toasts and the watch button.

/** Most toasts shown for one check round, including the summary toast. */
export const MAX_ROUND_TOASTS = 5;

/** Where the summary toast points. */
export const WATCHED_TAB_URL = '/notifications#watched';

export const WATCH_LIMIT_MESSAGE = 'You can watch up to 50 threads. Stop watching one first.';
export const NEEDS_LOGIN_MESSAGE =
  'Checking for new replies needs the app-password login in settings.';

/**
 * Format a timestamp like the notification toasts do.
 * @param {string} iso
 * @param {number} nowMs
 * @returns {string} 'now' | '<n>m' | '<n>h' | '<n>d', or '' for an invalid timestamp
 */
export function relativeTime(iso, nowMs) {
  const diffMs = nowMs - Date.parse(iso);
  if (isNaN(diffMs)) return '';
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);
  if (diffMins < 1) return 'now';
  if (diffMins < 60) return `${diffMins}m`;
  if (diffHours < 24) return `${diffHours}h`;
  return `${diffDays}d`;
}

/** The handle Bluesky gives accounts whose handle no longer verifies. */
export const INVALID_HANDLE = 'handle.invalid';

/**
 * The profile segment for an author: the handle, or the DID when the handle is missing or
 * invalid (a /profile/handle.invalid link doesn't resolve).
 * @param {string|null|undefined} handle
 * @param {string|null|undefined} did
 * @returns {string}
 */
export function profileSegment(handle, did) {
  return handle && handle !== INVALID_HANDLE ? handle : did || handle || '';
}

/**
 * App path of a reply.
 * @param {object} reply ReplyInfo
 * @returns {string}
 */
export function replyUrl(reply) {
  return `/profile/${profileSegment(reply.authorHandle, reply.authorDid)}/post/${reply.rkey}`;
}

/**
 * The post id (rkey) in a post page path, ignoring trailing segments.
 * @param {string} pathname
 * @returns {string | null}
 */
export function postIdFromPath(pathname) {
  const match = /^\/profile\/[^/]+\/post\/([^/?#]+)/.exec(pathname || '');
  return match ? match[1] : null;
}

/**
 * App path of a profile (a reposter's).
 * @param {{handle?: string, did?: string}} who
 * @returns {string}
 */
export function profileUrl(who) {
  return `/profile/${profileSegment(who.handle, who.did)}`;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * Describe new activity, e.g. "3 new replies, 2 reposts, 1 quote". Parts that are 0 are left
 * out; '' when everything is 0.
 * @param {{replies?: number, reposts?: number, quotes?: number}} counts
 * @returns {string}
 */
export function activitySummary({ replies = 0, reposts = 0, quotes = 0 } = {}) {
  const parts = [];
  if (replies > 0) parts.push(plural(replies, 'new reply', 'new replies'));
  if (reposts > 0) {
    parts.push(
      plural(
        reposts,
        parts.length ? 'repost' : 'new repost',
        parts.length ? 'reposts' : 'new reposts'
      )
    );
  }
  if (quotes > 0) {
    parts.push(
      plural(quotes, parts.length ? 'quote' : 'new quote', parts.length ? 'quotes' : 'new quotes')
    );
  }
  return parts.join(', ');
}

function newestOf(replies) {
  return replies.reduce((best, r) => (r.indexedAt > best.indexedAt ? r : best), replies[0]);
}

/** When the newest of a result's new items happened (a repost's is when it was found). */
function newestTimeOf({ newReplies = [], newReposts = [], newQuotes = [] }) {
  const times = [
    ...newReplies.map((r) => r.indexedAt),
    ...newQuotes.map((q) => q.indexedAt),
    ...newReposts.map((r) => r.foundAt),
  ].filter(Boolean);
  return times.reduce((best, t) => (t > best ? t : best), times[0] ?? '');
}

/**
 * Build the toast for one watched post's new activity: replies, and when followed, reposts
 * and quotes.
 * @param {object} record WatchRecord
 * @param {object[]} newReplies ReplyInfo[]
 * @param {number} nowMs
 * @param {{newReposts?: object[], newQuotes?: object[]}} [more] RepostInfo[] and ReplyInfo[]
 * @returns {object} ToastNotification
 */
export function buildWatchToast(
  record,
  newReplies,
  nowMs,
  { newReposts = [], newQuotes = [] } = {}
) {
  if (newReposts.length > 0 || newQuotes.length > 0) {
    return buildActivityToast(record, { newReplies, newReposts, newQuotes }, nowMs);
  }
  const newest = newestOf(newReplies);
  const base = {
    type: 'watch',
    kind: 'watch',
    postId: record.postId,
    replyUris: newReplies.map((r) => r.uri),
    preview: newest.text,
    time: relativeTime(newest.indexedAt, nowMs),
    indexedAt: newest.indexedAt,
  };
  if (newReplies.length === 1) {
    return {
      ...base,
      url: replyUrl(newest),
      author: newest.authorName || newest.authorHandle,
      handle: newest.authorHandle,
      avatar: newest.authorAvatar,
      action: "replied in a thread you're watching",
    };
  }
  return {
    ...base,
    url: record.url,
    author: `${newReplies.length} new replies`,
    handle: null,
    avatar: '',
    action: "in a thread you're watching",
  };
}

/** The toast for a post with new reposts or quotes (and maybe replies). */
function buildActivityToast(record, { newReplies, newReposts, newQuotes }, nowMs) {
  const newestAt = newestTimeOf({ newReplies, newReposts, newQuotes });
  const base = {
    type: 'watch',
    kind: 'watch',
    postId: record.postId,
    replyUris: [...newReplies, ...newQuotes].map((r) => r.uri),
    time: relativeTime(newestAt, nowMs),
    indexedAt: newestAt,
  };
  const total = newReplies.length + newReposts.length + newQuotes.length;
  if (total === 1 && newReposts.length === 1) {
    const reposter = newReposts[0];
    return {
      ...base,
      url: record.url,
      author: reposter.name || reposter.handle,
      handle: reposter.handle,
      avatar: reposter.avatar,
      action: "reposted a post you're watching",
      preview: record.snippet || '',
    };
  }
  if (total === 1 && newQuotes.length === 1) {
    const quote = newQuotes[0];
    return {
      ...base,
      url: replyUrl(quote),
      author: quote.authorName || quote.authorHandle,
      handle: quote.authorHandle,
      avatar: quote.authorAvatar,
      action: "quoted a post you're watching",
      preview: quote.text,
    };
  }
  const newestText = [...newReplies, ...newQuotes].length
    ? newestOf([...newReplies, ...newQuotes]).text
    : record.snippet || '';
  return {
    ...base,
    url: record.url,
    author: activitySummary({
      replies: newReplies.length,
      reposts: newReposts.length,
      quotes: newQuotes.length,
    }),
    handle: null,
    avatar: '',
    action: newReplies.length > 0 ? "in a thread you're watching" : "on a post you're watching",
    preview: newestText,
  };
}

const hasActivity = (r) =>
  (r.newReplies?.length || 0) + (r.newReposts?.length || 0) + (r.newQuotes?.length || 0) > 0;

const toastFor = (r, nowMs) =>
  buildWatchToast(r.record, r.newReplies || [], nowMs, {
    newReposts: r.newReposts,
    newQuotes: r.newQuotes,
  });

/**
 * Turn one round's results into at most MAX_ROUND_TOASTS toasts, newest activity first.
 * @param {Array<{record: object, newReplies: object[], newReposts?: object[],
 *   newQuotes?: object[]}>} results
 * @param {number} nowMs
 * @returns {object[]} ToastNotification[]
 */
export function planRoundToasts(results, nowMs) {
  const withActivity = results
    .filter(hasActivity)
    .map((r) => ({ ...r, newestAt: newestTimeOf(r) }))
    .sort((a, b) => (a.newestAt < b.newestAt ? 1 : a.newestAt > b.newestAt ? -1 : 0));

  if (withActivity.length <= MAX_ROUND_TOASTS) {
    return withActivity.map((r) => toastFor(r, nowMs));
  }

  const shown = withActivity.slice(0, MAX_ROUND_TOASTS - 1);
  const rest = withActivity.slice(MAX_ROUND_TOASTS - 1);
  const onlyReplies = rest.every(
    (r) => !(r.newReposts?.length || 0) && !(r.newQuotes?.length || 0)
  );
  const restNewest = rest[0].newestAt;
  const summary = {
    type: 'watch',
    kind: 'watch',
    postId: null,
    url: WATCHED_TAB_URL,
    replyUris: [],
    author: `${rest.length} more watched threads`,
    handle: null,
    avatar: '',
    action: onlyReplies ? 'have new replies' : 'have new activity',
    preview: '',
    time: relativeTime(restNewest, nowMs),
    indexedAt: restNewest,
  };
  return [...shown.map((r) => toastFor(r, nowMs)), summary];
}

/**
 * How many levels of replies a watch reports.
 * @param {number|null} depth null: every level
 * @returns {string}
 */
export function depthLabel(depth) {
  if (depth === null) return 'All levels';
  return depth === 1 ? 'Direct replies' : `${depth} levels`;
}

/**
 * What a watch of these kinds is for, e.g. "new replies and quotes".
 * @param {{replies?: boolean, reposts?: boolean, quotes?: boolean}} kinds
 * @returns {string}
 */
export function newsOfKinds(kinds) {
  const names = ['replies', 'reposts', 'quotes'].filter((kind) => kinds[kind]);
  const last = names.pop();
  return `new ${names.length > 0 ? `${names.join(', ')} and ${last}` : last}`;
}

/**
 * Label and tooltip for the watch button.
 * @param {{watched: boolean, unseen: number, hasApi: boolean,
 *   breakdown?: {replies: number, reposts: number, quotes: number}, kinds?: object}} state
 *   `breakdown` splits `unseen` into replies, reposts and quotes; `kinds`: what a new watch reports
 * @returns {{label: string, title: string}}
 */
export function watchButtonLabel({
  watched,
  unseen,
  hasApi,
  breakdown,
  kinds = { replies: true },
}) {
  const label = watched ? 'Stop watching' : `Watch for ${newsOfKinds(kinds)}`;
  let title = label;
  if (breakdown && (breakdown.reposts > 0 || breakdown.quotes > 0)) {
    title += ` · ${activitySummary(breakdown)}`;
  } else if (unseen > 0) {
    title += ` · ${unseen} new ${unseen === 1 ? 'reply' : 'replies'}`;
  }
  if (!hasApi) title += ` (${NEEDS_LOGIN_MESSAGE})`;
  return { label, title };
}

/**
 * Label of the bell of a reply that a watch above covers. The counts are of its own watch.
 * @param {{on: boolean, unseen: number,
 *   breakdown?: {replies: number, reposts: number, quotes: number}}} state
 * @returns {string}
 */
export function replyBellLabel({ on, unseen, breakdown }) {
  if (!on) return 'Replies to this are off. Click to turn them on';
  const news = unseen > 0 ? ` · ${activitySummary(breakdown ?? { replies: unseen })}` : '';
  return `Watching replies to this. Click to turn them off${news}`;
}

/**
 * What the message with Undo says after a reply's branch was turned off.
 * @param {string|null|undefined} handle its author's
 * @returns {string}
 */
export function branchOffMessage(handle) {
  const isUsable = handle && handle !== INVALID_HANDLE;
  return isUsable ? `Turned off replies to @${handle}` : 'Turned off replies to this post';
}

/**
 * What the message with Undo says after a thread's watch was stopped in What's new.
 * @param {string|null|undefined} handle its author's
 * @returns {string}
 */
export function watchStoppedMessage(handle) {
  const isUsable = handle && handle !== INVALID_HANDLE;
  return isUsable ? `Stopped watching @${handle}'s thread` : 'Stopped watching the thread';
}

/**
 * Content for the unseen-activity badge on Bluesky's Notifications nav link.
 * @param {number} count unseen watched replies, reposts and quotes
 * @param {{replies: number, reposts: number, quotes: number}} [breakdown] `count` split by kind
 * @returns {{hidden: boolean, text: string, label: string}}
 */
export function navBadgeContent(count, breakdown) {
  const n = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  const mixed = n > 0 && breakdown && (breakdown.reposts > 0 || breakdown.quotes > 0);
  return {
    hidden: n === 0,
    text: n === 0 ? '' : n > 99 ? '99+' : String(n),
    label: mixed ? `Watched threads: ${activitySummary(breakdown)}` : `${n} unseen watched replies`,
  };
}

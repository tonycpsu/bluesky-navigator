// The text of a toast for one of Bluesky's own notifications.

import { INVALID_HANDLE, relativeTime } from '../watch/watchCopy.js';

const MAX_PREVIEW = 100;

/** What each reason Bluesky gives says the account did, with what it was done to. */
const ACTIONS = {
  like: (noun) => `liked your ${noun}`,
  'like-via-repost': () => 'liked your repost',
  repost: (noun) => `reposted your ${noun}`,
  'repost-via-repost': () => 'reposted your repost',
  reply: () => 'replied to your post',
  mention: () => 'mentioned you',
  quote: () => 'quoted your post',
  follow: () => 'followed you',
  'starterpack-joined': () => 'joined your starter pack',
};

/** What can be liked that is no post, by the collection of its records. */
const NOUNS = { 'app.bsky.feed.generator': 'feed', 'app.bsky.labeler.service': 'labeler' };

/**
 * What a like is of.
 * @param {string} subjectUri
 * @returns {'post'|'feed'|'labeler'} 'post' also for what isn't known
 */
export const subjectNoun = (subjectUri) => NOUNS[subjectUri?.split('/')[3]] ?? 'post';

/**
 * What an account did, e.g. "liked your post".
 * @param {{reason: string, subjectUri: string}} item NewsItem
 * @returns {string}
 */
export const newsAction = ({ reason, subjectUri }) => ACTIONS[reason](subjectNoun(subjectUri));

/**
 * @param {object} item NewsItem
 * @param {object|null|undefined} subject view of the post it is about, if it is known
 * @param {number} nowMs
 * @returns {object} what `showToast` in main.js takes
 */
export function buildNewsToast(item, subject, nowMs) {
  const { kind, author, snippet, at } = item;
  const handle = author.handle === INVALID_HANDLE ? '' : author.handle;
  const text = snippet || subject?.record?.text || '';
  return {
    type: kind,
    kind: 'news',
    author: author.name.trim() || handle,
    handle,
    avatar: author.avatar,
    action: newsAction(item),
    preview: Array.from(text).slice(0, MAX_PREVIEW).join(''),
    time: relativeTime(at, nowMs),
  };
}

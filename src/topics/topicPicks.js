// Which posts of a trending topic the topics bar shows: first the one most of the others respond to,
// then the liveliest of the rest that are about the topic. Bluesky renames topics as a story goes on,
// while most posts are still about what it was: what the posts say decides, not the name, but once
// enough new ones are about the name, one of those comes before all others.
// Bluesky says nothing about how well a
// post fits its topic, and lists them about by likes. No DOM access; all text is raw.
// None of this says that a post is right, or good.

import { factsOf } from './topicSignals.js';
import { keywordsOf, namedWords, plainText, wordsOf } from './topicWords.js';

const HOUR_MS = 60 * 60 * 1000;
/** In this time a quote or a link counts half: ongoing stories are about what is said now. */
const HALF_LIFE_MS = 4 * HOUR_MS;
/** How many accounts make a post the one the others respond to, and a page the shared article. */
const MIN_QUOTING = 4;
const MIN_SHARING = 5;
/** What the post quoted most has to say about the topic, in text and words. */
const MIN_SOURCE_LENGTH = 25;
const MIN_SOURCE_FIT = 0.8;
/** A post from this near the start of the topic is taken for its source. */
const SOURCE_MS = 6 * HOUR_MS;
/** The shortest text that says something, and the one that is long enough to. */
const MIN_LENGTH = 60;
const GOOD_LENGTH = 140;
/** The part of the posts, those that fit the topic least, which are left out. */
const UNFIT_PART = 0.35;
/** Likes and replies under which nobody has taken note of a post yet. */
const MIN_REACTIONS = 3;
/**
 * Of the words of the shorter one, how many two posts may share before they say the same. Under 6
 * words, sharing just those of the topic would be too many.
 */
const MAX_LIKENESS = 0.38;
const MIN_COMPARED = 6;
/** Followers of an account that isn't known. */
const SOME_FOLLOWERS = 1000;
/** What following the author is worth, where a login tells. */
const FOLLOWED_BONUS = 0.4;
/**
 * Without a source: which part of the posts has to have words of the topic's name and description,
 * and how many of them.
 */
const MIN_CLEAR_PART = 0.4;
const MIN_NAMED = 2;

/**
 * The posts have turned to what the topic is called now if this many accounts, and this part of the
 * posts, of the last 2 hours are about it, and at most half as large a part of those before.
 */
const RECENT_MS = 2 * HOUR_MS;
const MIN_CURRENT = 5;
const MIN_CURRENT_PART = 0.1;
/** How many words of its name and description make a post one about the topic as it is called now. */
const MIN_SUMMARY_WORDS = 3;

/** How many posts quoted most are looked at: who posted them has to be asked for. */
const MAX_SOURCES = 5;

const VIEW_RECORD = 'app.bsky.embed.record#viewRecord';

/** The post a post quotes, as Bluesky gives it along with it; null if it can't be seen. */
export function quotedView(post) {
  const { record } = post.embed ?? {};
  const view = record?.record ?? record;
  // Not one that is gone, blocked or was detached by its author, nor a feed or list
  if (view?.$type !== VIEW_RECORD || !view.uri?.includes('/app.bsky.feed.post/')) return null;
  return view.value && view.author ? view : null;
}

/** The text of a post view, or of a quoted one. */
export function textOf(post) {
  const text = (post.record ?? post.value)?.text;
  return typeof text === 'string' ? text : '';
}

/** What a post view has besides its text: the title of its link, and what its images show. */
function attachedText(post) {
  const embed = post.embed ?? post.embeds?.[0];
  const media = embed?.media ?? embed;
  const alts = (media?.images ?? []).map(({ alt }) => alt);
  return [media?.external?.title, media?.external?.description, ...alts].filter(Boolean).join(' ');
}

/** The title of the page a post links to, or ''. */
export function linkTitle(post) {
  const embed = post.embed ?? post.embeds?.[0];
  return (embed?.media ?? embed)?.external?.title ?? '';
}

const hasLabels = (post) => post.labels?.length > 0;

/** All the words a post is about: its own, and those of what it shows or quotes. */
export function postWords(post) {
  const quoted = quotedView(post);
  return wordsOf([textOf(post), attachedText(post), quoted ? textOf(quoted) : ''].join(' '));
}

/** Values as distances from their mean, in standard deviations. */
function standardized(values) {
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length;
  return values.map((v) => (v - mean) / (Math.sqrt(variance) || 1));
}

function likeness(a, b) {
  const words = new Set(b);
  const length = Math.max(MIN_COMPARED, Math.min(a.length, b.length));
  return a.filter((word) => words.has(word)).length / length;
}

/** What the posts point to, by key: each account counts once, and less the longer ago. */
function tally(posts, keysOf, nowMs) {
  const found = new Map();
  for (const post of posts) {
    const age = Math.max(0, nowMs - Date.parse(post.indexedAt)) || 0;
    for (const key of keysOf(post)) {
      const entry = found.get(key) ?? { key, by: new Set(), score: 0, posts: [] };
      entry.posts.push(post);
      if (!entry.by.has(post.author.did)) entry.score += 0.5 ** (age / HALF_LIFE_MS);
      entry.by.add(post.author.did);
      found.set(key, entry);
    }
  }
  return [...found.values()].sort((a, b) => b.score - a.score);
}

/**
 * The posts that several of a topic's posts quote, those quoted most and lately first.
 * @param {object[]} posts post views
 * @param {number} nowMs
 * @returns {{post: object, score: number}[]} `post` is the quoted one, a record view
 */
export function quotedMost(posts, nowMs) {
  const views = new Map();
  const quotes = (post) => {
    const view = quotedView(post);
    if (!view || view.author.did === post.author.did || hasLabels(view)) return [];
    views.set(view.uri, view);
    return [view.uri];
  };
  return tally(posts, quotes, nowMs)
    .filter(({ by }) => by.size >= MIN_QUOTING)
    .slice(0, MAX_SOURCES)
    .map(({ key, score }) => ({ post: views.get(key), score }));
}

/** The page most of the posts link to, with those posts, or undefined. */
function sharedPage(posts, nowMs) {
  const links = tally(posts, (post) => factsOf(post).links, nowMs);
  return links.find(({ by }) => by.size >= MIN_SHARING);
}

/**
 * Choose the posts to show for a topic.
 * @param {object} trend Trend, with the `earlierName` it had, if its subject has changed
 * @param {object[]} posts post views of its feed that may be shown, each once
 * @param {object} options
 * @param {number} options.count how many at most
 * @param {number} options.nowMs
 * @param {(word: string) => number} options.outside from `WordBackground.outside`
 * @param {(post: object) => boolean} options.canShow whether a quoted post may be shown
 * @param {(did: string) => {followers?: number, isFollowed?: boolean}|undefined} options.accountOf
 * @returns {{post: object, label: string}[]} post views, or the record view of a quoted one.
 *   `label` says what a post is to the others, or is ''. None if nothing tells what the topic is
 *   about, as with a meme
 */
export function pickPosts(trend, posts, { count, nowMs, outside, canShow, accountOf }) {
  if (count < 1 || posts.length === 0) return [];
  const docs = posts.map(postWords);
  const keywords = keywordsOf(trend, docs, outside);
  const fitOf = (words) => words.reduce((sum, word) => sum + (keywords.get(word) ?? 0), 0);
  const items = scored(posts, docs, { fitOf, accountOf });

  const main = mainPick(trend, posts, items, { nowMs, fitOf, canShow, docs });
  const current = main && isCurrent(trend, main.post) ? null : currentPick(trend, items, nowMs);
  const picks = [current, main].filter(Boolean).slice(0, count);
  if (picks.length === 2 && main.post.uri === current.post.uri) picks.pop();
  if (picks.length === 0) return [];
  const chosen = picks.map(({ post }) => ({ words: wordsOf(textOf(post)), did: post.author.did }));
  const fits = items.map(({ fit }) => fit).sort((a, b) => a - b);
  const leastFit = fits[Math.floor(items.length * UNFIT_PART)];
  const pool = items.filter(
    ({ post, length, fit }) =>
      length >= MIN_LENGTH &&
      fit >= leastFit &&
      !hasLabels(post) &&
      picks.every((pick) => pick.post.uri !== post.uri) &&
      (post.likeCount ?? 0) + (post.replyCount ?? 0) >= MIN_REACTIONS
  );
  while (picks.length < count) {
    let best = null;
    let bestScore = -Infinity;
    for (const item of pool) {
      if (chosen.some(({ did }) => did === item.post.author.did)) continue;
      const alike = Math.max(...chosen.map(({ words }) => likeness(item.words, words)));
      const score = item.liveliness - 3 * alike;
      if (alike > MAX_LIKENESS || score <= bestScore) continue;
      best = item;
      bestScore = score;
    }
    if (!best) break;
    picks.push({ post: best.post, label: '' });
    chosen.push({ words: best.words, did: best.post.author.did });
  }
  return picks;
}

/** The posts with their own words and how well they fit, inform and are talked about. */
function scored(posts, docs, { fitOf, accountOf }) {
  const items = posts.map((post, i) => {
    const words = wordsOf(textOf(post));
    const account = accountOf(post.author.did);
    const {
      likeCount = 0,
      repostCount = 0,
      replyCount = 0,
      quoteCount = 0,
      bookmarkCount = 0,
    } = post;
    return {
      post,
      words,
      length: plainText(textOf(post)).trim().length,
      // What it only quotes or links to counts less than what it says itself
      fit: fitOf(words) + 0.35 * fitOf(docs[i]),
      // Talked about, for how much it is liked
      talk: Math.log((replyCount + 2 * quoteCount + 2 * bookmarkCount + 1) / (likeCount + 20)),
      // Liked, for how many would see it anyway
      reach: Math.log(
        (likeCount + 2 * repostCount + 3) / Math.sqrt((account?.followers ?? SOME_FOLLOWERS) + 200)
      ),
      notice: Math.log(1 + likeCount + replyCount),
      bonus: account?.isFollowed ? FOLLOWED_BONUS : 0,
    };
  });
  const fit = standardized(items.map((item) => Math.log(1 + item.fit)));
  const talk = standardized(items.map((item) => item.talk));
  const reach = standardized(items.map((item) => item.reach));
  const notice = standardized(items.map((item) => item.notice));
  return items.map((item, i) => {
    const { post, length, bonus } = item;
    const substance = Math.min(1, length / GOOD_LENGTH);
    const isVerified = post.author.verification?.verifiedStatus === 'valid';
    return {
      ...item,
      liveliness:
        0.7 * talk[i] + 0.6 * reach[i] + 0.6 * notice[i] + 0.7 * fit[i] + substance + bonus,
      information:
        1.3 * fit[i] +
        0.5 * notice[i] +
        (linkTitle(post) ? 0.7 : 0) +
        (isVerified ? 0.5 : 0) +
        substance +
        bonus,
    };
  });
}

/** Whether a post is about what the topic is called now: half of its name, or some of it and of what is said. */
function isCurrent(trend, post) {
  const words = new Set(postWords(post));
  const has = (named) => named.filter((word) => words.has(word)).length;
  const name = namedWords({ name: trend.name });
  const all = namedWords(trend);
  const isNamed = has(name) >= Math.max(Math.min(2, name.length), name.length / 2);
  return isNamed || (has(name) > 0 && has(all) >= MIN_SUMMARY_WORDS);
}

/** The new post that tells most about what the topic is called now, or null if few are about that. */
function currentPick(trend, items, nowMs) {
  const isRecent = ({ post }) => nowMs - Date.parse(post.indexedAt) <= RECENT_MS;
  const isAbout = ({ post }) => isCurrent(trend, post);
  const partOf = (list) => list.filter(isAbout).length / (list.length || 1);
  const recent = items.filter(isRecent);
  const before = items.filter((item) => !isRecent(item));
  const about = recent.filter(isAbout);
  const accounts = new Set(about.map(({ post }) => post.author.did));
  if (accounts.size < MIN_CURRENT || partOf(recent) < MIN_CURRENT_PART) return null;
  // Without posts from before there is nothing it has turned from
  if (before.length === 0 || partOf(before) > partOf(recent) / 2) return null;
  const [best] = about
    .filter(({ post, length }) => length >= MIN_LENGTH && !hasLabels(post))
    .sort((a, b) => b.information - a.information);
  return best ? { post: best.post, label: '' } : null;
}

/** What the others respond to, or else the post that tells most about the topic, or null. */
function mainPick(trend, posts, items, { nowMs, fitOf, canShow, docs }) {
  const source = quotedMost(posts, nowMs).find(({ post }) => {
    const attached = attachedText(post);
    const isTelling = Math.max(textOf(post).length, attached.length) >= MIN_SOURCE_LENGTH;
    const fit = fitOf(wordsOf(`${textOf(post)} ${attached}`));
    return isTelling && fit >= MIN_SOURCE_FIT && canShow(post);
  });
  const page = sharedPage(posts, nowMs);
  const best = (among) =>
    items
      .filter(({ post }) => among(post) && !hasLabels(post))
      .sort((a, b) => b.information - a.information)[0]?.post;
  const sharing = page && best((post) => page.posts.includes(post));
  if (source && (!sharing || source.score >= page.score)) {
    const sinceStart = Date.parse(source.post.value.createdAt) - Date.parse(trend.startedAt);
    const label = Math.abs(sinceStart) <= SOURCE_MS ? 'Source' : 'Most quoted';
    return { post: source.post, label };
  }
  if (sharing) return { post: sharing, label: 'Shared article' };
  if (!isClear(trend, docs)) return null;
  const isLong = new Set(
    items.filter(({ length }) => length >= MIN_LENGTH).map(({ post }) => post)
  );
  const post = best((candidate) => isLong.has(candidate));
  return post ? { post, label: '' } : null;
}

/** Whether enough of the posts say what the topic is said to be about. */
function isClear(trend, docs) {
  return [trend, { name: trend.earlierName ?? '' }].some((subject) => {
    const named = new Set(namedWords(subject));
    const needed = Math.min(MIN_NAMED, named.size);
    const telling = docs.filter((words) => words.filter((w) => named.has(w)).length >= needed);
    return needed > 0 && telling.length / docs.length >= MIN_CLEAR_PART;
  });
}

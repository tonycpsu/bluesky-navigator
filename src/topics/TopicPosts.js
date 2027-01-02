// The posts the topics bar shows for the topic on it and the one that comes next: read when they are
// needed, one topic at a time, and kept for a while. The topics don't wait for them.

import { isOtherSubject } from './topicNames.js';
import { shortText } from './topicPostText.js';
import { linkTitle, pickPosts, postWords, quotedMost, textOf } from './topicPicks.js';
import { WordBackground } from './topicWords.js';
import { REAL_TIMERS, REAL_VISIBILITY } from '../watch/pollerTools.js';
import { postPathOfUri } from '../watch/seenBatch.js';
import { safeAppPath } from '../watch/watchedList.js';

/** The most posts of a topic that the settings let be shown. */
export const MAX_PICKS = 5;
const KEEP_MS = 10 * 60 * 1000;
/** How long after a failed read a topic isn't read again. */
const RETRY_MS = 60 * 1000;
const ACCOUNTS_PER_REQUEST = 25;
/** With the one for the feed this makes 5 requests for a topic at most. */
const MAX_ACCOUNT_REQUESTS = 4;

export class TopicPosts {
  /**
   * @param {object} options
   * @param {object} options.source from `createTopicSource`
   * @param {() => object[]} options.getTrends all Trends now
   * @param {(trend: object) => string} options.earlierName what a topic was called before, or ''
   * @param {(handle: string) => boolean} options.isTimedOut whether the reader has put an author in
   *   a timeout
   * @param {() => void} options.onRead called once the posts of a topic have been read
   * @param {{setTimeout: Function, clearTimeout: Function, now: () => number}} [options.timers]
   * @param {{isHidden: () => boolean, onChange: Function}} [options.visibility]
   */
  constructor({
    source,
    getTrends,
    earlierName,
    isTimedOut,
    onRead,
    timers = REAL_TIMERS,
    visibility = REAL_VISIBILITY,
  }) {
    this.source = source;
    this.getTrends = getTrends;
    this.earlierName = earlierName;
    this.isTimedOut = isTimedOut;
    this.onRead = onRead;
    this.timers = timers;
    this.visibility = visibility;
    this.background = new WordBackground();
    this.wanted = [];
    // By topic id: `posts` chosen, or null after a failed read, when that was (ms), the topic's `name`
    // then, and whether it `isOld`: about something else now, and shown only until it is read again
    this.read = new Map();
    this.isReading = false;
    visibility.onChange(() => this._readNext());
  }

  /**
   * Say which topics' posts are needed, in this order, in place of those asked for before.
   * @param {string[]} topicIds
   */
  want(topicIds) {
    this.wanted = topicIds;
    const names = new Map(this.getTrends().map(({ topicId, name }) => [topicId, name]));
    for (const [topicId, entry] of this.read) {
      const age = this.timers.now() - entry.at;
      // Negative if the clock was set back
      if (age < 0 || age >= (entry.posts ? KEEP_MS : RETRY_MS)) this.read.delete(topicId);
      else if (isOtherSubject(entry.name, names.get(topicId) ?? '')) entry.isOld = true;
    }
    this._readNext();
  }

  /**
   * The posts of a topic, in the order to show them in; none before they are read.
   * @param {string} topicId
   * @returns {{uri: string, href: string, label: string, author: string, text: string}[]}
   */
  get(topicId) {
    const posts = this.read.get(topicId)?.posts ?? [];
    return posts.filter(({ handle }) => !this.isTimedOut(handle));
  }

  // Internals

  _canRead(topicId) {
    return (
      this.wanted.includes(topicId) && !this.visibility.isHidden() && !this.source.isRateLimited()
    );
  }

  async _readNext() {
    if (this.isReading) return;
    const trends = this.getTrends();
    const trend = this.wanted
      .filter((id) => (this.read.get(id)?.isOld ?? true) && this._canRead(id))
      .map((id) => trends.find(({ topicId }) => topicId === id))
      .find(Boolean);
    if (!trend) return;
    const { topicId } = trend;
    this.isReading = true;
    let posts = null;
    try {
      posts = await this._choose(trend);
    } catch (error) {
      console.warn('Reading the posts of a topic failed:', topicId, error);
    }
    this.isReading = false;
    // Given up halfway, which says nothing about the topic
    if (posts !== undefined) {
      this.read.set(topicId, { posts, at: this.timers.now(), name: trend.name, isOld: false });
      if (posts) this.onRead();
    }
    // Otherwise it waits to be wanted or shown again: that may be the case already
    this._readNext();
  }

  /** The posts to show for a topic, or undefined if it isn't needed any more, or can't go on. */
  async _choose(trend) {
    const { source, background } = this;
    const { topicId } = trend;
    if (!(await source.ready())) throw new Error('Not logged in');
    if (!this._canRead(topicId)) return undefined;
    const views = await source.getViews(topicId);
    if (!this._canRead(topicId)) return undefined;
    const whole = views.filter(({ author, record }) => author && record);
    const nowMs = this.timers.now();
    const accounts = await this._readAccounts(whole, nowMs);
    const canShow = (post) => source.canShow(post) && !this.isTimedOut(post.author.handle);
    const shown = whole.filter(canShow);
    const named = { ...trend, earlierName: this.earlierName(trend) };
    const picks = pickPosts(named, shown, {
      count: MAX_PICKS,
      nowMs,
      outside: background.outside(topicId, this.getTrends()),
      canShow,
      accountOf: (did) => accounts.get(did),
    });
    background.note(topicId, shown.map(postWords));
    return picks.map(({ post, label }) => ({
      uri: post.uri,
      href: safeAppPath(postPathOfUri(post.uri)),
      label,
      author: post.author.displayName?.trim() || post.author.handle,
      handle: post.author.handle,
      text: shortText(textOf(post)) || shortText(linkTitle(post)),
    }));
  }

  /** What is known of the authors, those of the posts quoted most first. Some can be missing. */
  async _readAccounts(views, nowMs) {
    const posts = [...quotedMost(views, nowMs).map(({ post }) => post), ...views];
    const dids = [...new Set(posts.map(({ author }) => author.did))];
    const batches = [];
    for (let i = 0; i < MAX_ACCOUNT_REQUESTS; i++) {
      batches.push(dids.slice(i * ACCOUNTS_PER_REQUEST, (i + 1) * ACCOUNTS_PER_REQUEST));
    }
    const answers = await Promise.allSettled(
      batches.filter((batch) => batch.length > 0).map((batch) => this.source.getAccounts(batch))
    );
    return new Map(answers.flatMap(({ value }) => [...(value ?? [])]));
  }
}

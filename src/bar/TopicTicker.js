// The topics bar: the line below the status bar's row that shows one trending topic after the other,
// and a second one with posts of that topic, if the settings say so (PostLine.js). The next topic
// comes once this one's time is over, all of its description and all of its posts were shown.
//
// The link and the buttons beside it stay the same ones throughout, so they keep the keyboard focus.
// Nothing here is announced to screen readers.

import { REAL_TIMERS } from '../watch/pollerTools.js';
import { BELL_SVG } from '../topics/topicsPanel.js';
import { MUTE_ICON, TRENDING_SVG, trendButtonAttrs } from './barHtml.js';
import { PositionMarks } from './PositionMarks.js';
import { POST_LINK_CLASS, PostLine } from './PostLine.js';
import { RollingLine, addNode } from './RollingLine.js';
import { LIST_ID } from './TopicsList.js';
import { nextTopicId } from './tickerTopics.js';

const LINK_CLASS = 'bsky-nav-bar-topic';
/** The links and the buttons. */
export const TICKER_SELECTOR = `:is(.${LINK_CLASS}, .bsky-nav-bar-topics button, .${POST_LINK_CLASS})`;
const HINT_ID = 'bsky-nav-bar-topic-hint';
const REDUCED_CLASS = 'bsky-nav-bar-topics-still';

/** A press this soon after one that took a topic away is the second of a double one, and was for the same topic. */
const DOUBLE_PRESS_MS = 500;
/** How long the reader rests on a topic before its posts are read, so that passing topics is quiet. */
const SETTLE_MS = 500;
/** How long after the end of a press its click may come. */
const CLICK_MS = 100;

export class TopicTicker {
  /**
   * @param {HTMLElement} el the line, hidden while there are no topics
   * @param {object} options
   * @param {(topicId: string, how: {isTouch: boolean}) => void} options.onPress a click on the topic,
   *   other than those of the browser, with Ctrl and the like
   * @param {(topic: object) => void} options.onWatch a press on the bell, with the topic as from
   *   `tickerTopics`
   * @param {(topic: object) => void} options.onMute the same for Mute
   * @param {(topic: object) => void} options.onDismiss the same for ×
   * @param {() => void} options.onFocusLost called before the line goes with the focus in it
   * @param {HTMLElement} options.postsEl the line for posts, right after `el`; empty
   * @param {(topicIds: string[]) => void} options.onPostsNeeded called with the topic shown and the
   *   one after it as either changes, or with none if no posts are shown
   * @param {(topicId: string) => object[]} options.postsOf its posts read so far, as from `TopicPosts`
   * @param {() => void} options.onPostChange called after another post, or none, has come
   * @param {object} [options.timers]
   */
  constructor(
    el,
    {
      onPress,
      onWatch,
      onMute,
      onDismiss,
      onFocusLost,
      postsEl,
      onPostsNeeded,
      postsOf,
      onPostChange,
      timers = REAL_TIMERS,
    }
  ) {
    this.el = el;
    this.onPostsNeeded = onPostsNeeded;
    this.postsOf = postsOf;
    this.onFocusLost = onFocusLost;
    this.topics = [];
    this.currentId = null;
    // How many posts of each topic are shown, and the topics whose posts were last asked for
    this.postCount = 0;
    this.neededKey = '';
    this.neededIds = [];
    this.settling = null;
    // While a topic and its posts are put in place, when neither may go on
    this.isChanging = false;
    this.timers = timers;
    this.pausedBy = new Set();
    // The topic shown as the press under way began, or null
    this.pressed = null;
    this.isTouch = false;
    this._build({ onPress, onWatch, onMute, onDismiss, timers });
    this.posts = new PostLine(postsEl, {
      onOver: () => this._advance(),
      onChange: onPostChange,
      onFocusLost: () => this.link.focus({ preventScroll: true }),
      timers,
    });
    this._watchPauses([el, postsEl]);
  }

  /**
   * Show these topics. The one shown stays, with its timing, as long as it is among them.
   * @param {object} options
   * @param {object[]} options.topics as from `tickerTopics`
   * @param {number} options.seconds how long each is shown at least
   * @param {boolean} options.isReduced whether nothing may move
   * @param {number} options.postCount how many posts of each are gone through, 0 for none
   * @param {boolean} options.hasPostLine whether they have a line
   */
  update({ topics, seconds, isReduced, postCount, hasPostLine }) {
    const previousIds = this.topics.map(({ topicId }) => topicId);
    const ids = topics.map(({ topicId }) => topicId);
    this.topics = topics;
    this.postCount = postCount;
    this.line.set({ seconds, isReduced });
    this.posts.line.set({ seconds, isReduced, isDrawn: hasPostLine });
    for (const el of [this.el, this.posts.el]) el.classList.toggle(REDUCED_CLASS, isReduced);
    if (topics.length === 0) {
      this._clear();
      return;
    }
    this.el.hidden = false;
    this.posts.setMost(postCount, hasPostLine);
    if (this.currentId === null) this._show(ids[0], { isRolling: false });
    else if (!ids.includes(this.currentId)) {
      this._show(nextTopicId(ids, this.currentId, previousIds));
    } else {
      // First, as the topic may go on at once
      this._updatePosts();
      this._fillButtons();
      this._mark();
      this.line.refresh(this._content());
    }
  }

  /**
   * Go to the next topic, or the one before, around the ends. It starts anew, and is held if the line
   * is.
   * @param {number} by 1 or -1
   * @param {{isFromEnd?: boolean}} [options] begin with the last of its posts, if they are there
   * @returns {boolean} false if there is no other
   */
  stepTopic(by, { isFromEnd = false } = {}) {
    const { topics } = this;
    if (topics.length < 2) return false;
    const at = topics.findIndex(({ topicId }) => topicId === this.currentId) + by;
    this._show(topics.at(at % topics.length).topicId, { isAsked: true, by, isFromEnd });
    return true;
  }

  /**
   * Go to the next post, or the one before: after the last of the topic, or without any there, to the
   * next topic, and before the first to the last post of the topic before.
   * @param {number} by 1 or -1
   * @returns {boolean} false if no posts are shown, or there is nothing else
   */
  stepPost(by) {
    if (this.postCount === 0) return false;
    return this.posts.step(by) || this.stepTopic(by, { isFromEnd: by < 0 });
  }

  /** Hold the topic shown while the list is open, and say that it is. */
  setListOpen(isOpen) {
    this.link.setAttribute('aria-expanded', String(isOpen));
    this._notePause('list', isOpen);
  }

  /**
   * Go on after the line was moved in the page. That takes the mouse and the focus from it without a
   * word, so neither may hold it any longer, unless they come back.
   */
  moved() {
    this.pressed = null;
    for (const reason of ['mouse', 'press', 'focus']) this.pausedBy.delete(reason);
    this._notePause('focus', this._contains(document.activeElement));
  }

  /** Hold what is shown while the post is open in full, and say that it is. */
  setPostOpen(isOpen) {
    this._notePause('post', isOpen);
  }

  /** The same while the reader is at the post beside the feed. */
  setPreviewHeld(isHeld) {
    this._notePause('preview', isHeld);
  }

  /** The name of the topic shown, or ''. */
  get topicName() {
    return this._topic()?.name ?? '';
  }

  /** Give Mute the focus. @returns {boolean} false if it is hidden, as in narrow windows */
  focusMute() {
    if (this.mute.getClientRects().length === 0) return false;
    this.mute.focus({ preventScroll: true });
    return true;
  }

  // Internals

  _contains(node) {
    return this.el.contains(node) || this.posts.el.contains(node);
  }

  _build({ onPress, onWatch, onMute, onDismiss, timers }) {
    this.link = addNode('a', LINK_CLASS, this.el);
    const icon = addNode('span', 'bsky-nav-bar-topic-icon', this.link);
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = TRENDING_SVG;
    this.line = new RollingLine(this.link, { onOver: () => this._advance(), timers });
    this.marks = new PositionMarks(this.el, 'bars');
    const makeButton = (name, icon, onPress) => {
      const button = addNode('button', `bsky-nav-bar-${name}`, this.el);
      button.type = 'button';
      button.innerHTML = icon;
      button.addEventListener('click', (event) => {
        // A key has no pointer, and presses what is shown now
        const topic = (event.detail > 0 && this.pressed) || this._topic();
        if (topic) onPress(topic, event);
      });
      return button;
    };
    this.watch = makeButton('watch', BELL_SVG, onWatch);
    // For what takes the topic away: the next one is under the pointer by the second press
    const once = (onPress) => {
      let pressedAt = -Infinity;
      return (topic, event) => {
        const isSecond = event.detail > 1 || event.timeStamp - pressedAt < DOUBLE_PRESS_MS;
        if (event.detail > 0 && isSecond) return;
        pressedAt = event.timeStamp;
        onPress(topic);
      };
    };
    this.mute = makeButton('mute', MUTE_ICON, once(onMute));
    this.remove = makeButton('remove', '×', once(onDismiss));
    // A click leaves the focus where it was: in the line it would hold the topic
    this.el.addEventListener('mousedown', (event) => {
      if (event.button === 0) event.preventDefault();
    });
    this.link.addEventListener('click', (event) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      const topic = (event.detail > 0 && this.pressed) || this._topic();
      onPress(topic.topicId, { isTouch: event.detail > 0 && this.isTouch });
    });
    // The link leads to the topic's page, but a plain press opens the list
    const hint = addNode('span', 'sr-only', this.el);
    hint.id = HINT_ID;
    hint.hidden = true;
    hint.textContent = 'Opens the list of trending topics';
    this.link.setAttribute('aria-describedby', HINT_ID);
    this.link.setAttribute('aria-controls', LIST_ID);
    this.link.setAttribute('aria-expanded', 'false');
  }

  /** @param {HTMLElement[]} els the two lines: going from one to the other leaves nothing */
  _watchPauses(els) {
    const note = (reason, isPaused) => this._notePause(reason, isPaused);
    const onAll = (type, listener) => els.forEach((el) => el.addEventListener(type, listener));
    // A finger leaves no mouse over the line
    const onPointer = (isOver) => (event) => {
      if (event.pointerType === 'touch') return;
      note('mouse', isOver || this._contains(event.relatedTarget));
    };
    onAll('pointerenter', onPointer(true));
    onAll('pointerleave', onPointer(false));
    onAll('focusin', () => note('focus', true));
    onAll('focusout', (event) => note('focus', this._contains(event.relatedTarget)));
    // What is pressed stays until the click, also under a finger
    let release = null;
    onAll('pointerdown', (event) => {
      this.isTouch = event.pointerType === 'touch';
      clearTimeout(release);
      this.pressed = this._topic();
      note('press', true);
    });
    const endPress = () => {
      if (!this.pausedBy.has('press')) return;
      clearTimeout(release);
      release = setTimeout(() => {
        this.pressed = null;
        note('press', false);
      }, CLICK_MS);
    };
    window.addEventListener('pointerup', endPress, true);
    window.addEventListener('pointercancel', endPress, true);
    const noteHidden = () => note('hidden', document.hidden);
    document.addEventListener('visibilitychange', noteHidden);
    noteHidden();
  }

  _notePause(reason, isPaused) {
    if (isPaused) this.pausedBy.add(reason);
    else this.pausedBy.delete(reason);
    const isHeld = this.pausedBy.size > 0;
    // Both, before either can go on to what is next
    this.posts.line.isPaused = isHeld;
    this.line.setPaused(isHeld);
    this.posts.line.setPaused(isHeld);
  }

  _clear() {
    this.line.clear();
    this.posts.clear();
    this.currentId = null;
    this._askForPosts([]);
    if (this._contains(document.activeElement)) this.onFocusLost();
    this.el.hidden = true;
    this.posts.setMost(0);
    // A line that goes from under the mouse needn't be told that the mouse left
    this.pausedBy.delete('mouse');
    this.pausedBy.delete('focus');
  }

  /** Show a topic, and its posts, from the start. */
  _show(topicId, options) {
    this.currentId = topicId;
    this._fillButtons();
    this._mark();
    const isPassing = options?.isAsked;
    this._askForPosts([topicId, this._nextId()], { isNew: true, isPassing });
    this.isChanging = true;
    this.posts.start(this._posts(), options);
    this.line.show(this._content(), options);
    this.isChanging = false;
  }

  /** Show which of the topics it is. */
  _mark() {
    const at = this.topics.findIndex(({ topicId }) => topicId === this.currentId);
    this.marks.show({ count: this.topics.length, at });
  }

  _nextId() {
    return nextTopicId(
      this.topics.map(({ topicId }) => topicId),
      this.currentId
    );
  }

  /** The topic shown, or undefined. */
  _topic() {
    return this.topics.find(({ topicId }) => topicId === this.currentId);
  }

  _content() {
    const { name, isNew, earlier, text } = this._topic();
    // With the description, as the name has to stay readable in narrow windows
    const before = earlier && `· earlier: ${earlier}`;
    const all = [before, text].filter(Boolean).join(' · ');
    return { name, mark: isNew ? 'new' : '', text: all };
  }

  /** The posts to show for the topic, as far as they are there. */
  _posts() {
    return this.postCount > 0 ? this.postsOf(this.currentId).slice(0, this.postCount) : [];
  }

  _updatePosts() {
    this._askForPosts([this.currentId, this._nextId()]);
    this.posts.update(this._posts());
  }

  /**
   * Once for the same topics by the same names, so that what is shown isn't read anew, unless
   * `isNew`. With `isPassing` the reader may go on at once: what wasn't asked for before waits.
   */
  _askForPosts(topicIds, { isNew = false, isPassing = false } = {}) {
    const needed = this.postCount > 0 ? [...new Set(topicIds)] : [];
    const nameOf = (id) => this.topics.find(({ topicId }) => topicId === id)?.name;
    const key = needed.map((id) => `${id} ${nameOf(id)}`).join('\n');
    if (key === this.neededKey && !(isNew && key)) return;
    const asked = this.neededIds;
    this.neededKey = key;
    this.neededIds = needed;
    this.timers.clearTimeout(this.settling);
    if (!isPassing) {
      this.onPostsNeeded(needed);
      return;
    }
    this.neededIds = needed.filter((id) => asked.includes(id));
    this.onPostsNeeded(this.neededIds);
    this.settling = this.timers.setTimeout(() => {
      this.neededIds = needed;
      this.onPostsNeeded(needed);
    }, SETTLE_MS);
  }

  /** Bring the link and the buttons up to date. */
  _fillButtons() {
    const topic = this._topic();
    const setAttrs = (node, attrs) => {
      for (const [name, value] of Object.entries(attrs)) {
        if (node.getAttribute(name) !== value) node.setAttribute(name, value);
      }
    };
    setAttrs(this.link, { href: topic.href });
    const { watch, mute, remove } = trendButtonAttrs(topic.name, topic.isWatched);
    setAttrs(this.watch, watch);
    setAttrs(this.mute, mute);
    setAttrs(this.remove, remove);
  }

  /** Go on to the next topic, once the time of this one is over and all of it was shown. */
  _advance() {
    if (this.isChanging || !this.line.isOver || !this.posts.isOver) return;
    const nextId = this._nextId();
    // The only one starts again in its place
    if (nextId === this.currentId) {
      this._askForPosts([nextId], { isNew: true });
      this.posts.start(this._posts());
      this.line.restart();
    } else this._show(nextId);
  }
}

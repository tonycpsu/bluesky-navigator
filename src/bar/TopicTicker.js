// The topics bar: the line below the status bar's row that shows one trending topic after the other.
// A topic rolls up into view and stays for the set seconds. If its description is too long, that
// scrolls once to its end, beside the name. The next topic comes when both are done.
//
// The link and the buttons beside it stay the same ones throughout, so they keep the keyboard focus;
// the topic that leaves is a copy. Nothing here is announced to screen readers.

import { REAL_TIMERS } from '../watch/pollerTools.js';
import { BELL_SVG } from '../topics/topicsPanel.js';
import { MUTE_ICON, TRENDING_SVG, trendButtonAttrs } from './barHtml.js';
import { LIST_ID } from './TopicsList.js';
import { PausableTimer } from './PausableTimer.js';
import { nextTopicId } from './tickerTopics.js';

const LINK_CLASS = 'bsky-nav-bar-topic';
/** The link and the buttons. */
export const TICKER_SELECTOR = `:is(.${LINK_CLASS}, .bsky-nav-bar-topics button)`;
const HINT_ID = 'bsky-nav-bar-topic-hint';
const DESCRIPTION_CLASS = 'bsky-nav-bar-topic-description';
const REDUCED_CLASS = 'bsky-nav-bar-topics-still';

const SCROLL_PX_PER_MS = 40 / 1000;
/** The wait before a long text scrolls: time to find the name and read it, by its length. */
const START_MS = 2000;
const START_MS_PER_CHARACTER = 50;
const MAX_START_MS = 5000;
/** The wait at the end of a long text. */
const END_MS = 2500;
const ROLL_MS = 300;
/** A press this soon after one that took a topic away is the second of a double one, and was for the same topic. */
const DOUBLE_PRESS_MS = 500;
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
   * @param {object} [options.timers]
   */
  constructor(el, { onPress, onWatch, onMute, onDismiss, onFocusLost, timers = REAL_TIMERS }) {
    this.el = el;
    this.onFocusLost = onFocusLost;
    this.topics = [];
    this.currentId = null;
    this.seconds = 0;
    this.isReduced = false;
    // How far the description reaches beyond its place, in px
    this.overflow = 0;
    // The scrolling of a long text, also once it is at its end, or null before that
    this.scroll = null;
    // The topic that leaves and the animations of both, while the next one rolls in
    this.roll = null;
    this.measureFrame = null;
    this.pausedBy = new Set();
    // The topic shown as the press under way began, or null
    this.pressed = null;
    this.isTouch = false;
    // How long the topic is shown in all, and the wait before or after its scrolling
    this.shownTimer = new PausableTimer(timers, () => this._advance());
    this.edgeTimer = new PausableTimer(timers, () => {
      if (this.scroll) this._advance();
      else this._scrollFrom(0);
    });
    this._build({ onPress, onWatch, onMute, onDismiss });
    this._watchPauses();
    // In the next frame: a resize caused in an observer's callback is an error in the page
    const observer = new window.ResizeObserver(() => {
      this.measureFrame ??= window.requestAnimationFrame(() => {
        this.measureFrame = null;
        this._measure();
      });
    });
    observer.observe(this.clip);
    observer.observe(this.description);
  }

  /**
   * Show these topics. The one shown stays, with its timing, as long as it is among them.
   * @param {object} options
   * @param {object[]} options.topics as from `tickerTopics`
   * @param {number} options.seconds how long each is shown at least
   * @param {boolean} options.isReduced whether nothing may move
   */
  update({ topics, seconds, isReduced }) {
    const previousIds = this.topics.map(({ topicId }) => topicId);
    const ids = topics.map(({ topicId }) => topicId);
    this.topics = topics;
    this.seconds = seconds;
    this.isReduced = isReduced;
    this.el.classList.toggle(REDUCED_CLASS, isReduced);
    if (topics.length === 0) {
      this._clear();
      return;
    }
    this.el.hidden = false;
    if (this.currentId === null) this._show(ids[0], { isRolling: false });
    else if (!ids.includes(this.currentId)) {
      this._show(nextTopicId(ids, this.currentId, previousIds));
    } else {
      this.shownTimer.setDuration(seconds * 1000);
      this._fill();
      if (this.roll && isReduced) {
        this._endRoll();
        this._begin();
      } else {
        this._measure();
        this._applyPause();
      }
    }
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
    this._notePause('focus', this.el.contains(document.activeElement));
  }

  /** Give Mute the focus. @returns {boolean} false if the line is hidden */
  focusMute() {
    if (this.el.hidden) return false;
    this.mute.focus({ preventScroll: true });
    return true;
  }

  // Internals

  _build({ onPress, onWatch, onMute, onDismiss }) {
    const make = (tag, name, parent) => {
      const node = document.createElement(tag);
      node.className = name;
      parent.append(node);
      return node;
    };
    this.link = make('a', LINK_CLASS, this.el);
    const icon = make('span', 'bsky-nav-bar-topic-icon', this.link);
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = TRENDING_SVG;
    // What moves: `item` up and down, `description` sideways in `clip`
    this.view = make('span', 'bsky-nav-bar-topic-view', this.link);
    this.item = make('span', 'bsky-nav-bar-topic-item', this.view);
    this.name = make('strong', 'bsky-nav-bar-topic-name', this.item);
    this.newMark = make('span', 'bsky-nav-bar-topic-new', this.item);
    this.clip = make('span', 'bsky-nav-bar-topic-clip', this.item);
    this.description = make('span', DESCRIPTION_CLASS, this.clip);
    const makeButton = (name, icon, onPress) => {
      const button = make('button', `bsky-nav-bar-${name}`, this.el);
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
    const hint = make('span', 'sr-only', this.el);
    hint.id = HINT_ID;
    hint.hidden = true;
    hint.textContent = 'Opens the list of trending topics';
    this.link.setAttribute('aria-describedby', HINT_ID);
    this.link.setAttribute('aria-controls', LIST_ID);
    this.link.setAttribute('aria-expanded', 'false');
  }

  _watchPauses() {
    const { el } = this;
    const note = (reason, isPaused) => this._notePause(reason, isPaused);
    // A finger leaves no mouse over the line
    const onPointer = (isOver) => (event) => {
      if (event.pointerType !== 'touch') note('mouse', isOver);
    };
    el.addEventListener('pointerenter', onPointer(true));
    el.addEventListener('pointerleave', onPointer(false));
    el.addEventListener('focusin', () => note('focus', true));
    el.addEventListener('focusout', (event) => note('focus', el.contains(event.relatedTarget)));
    // What is pressed stays until the click, also under a finger
    let release = null;
    el.addEventListener('pointerdown', (event) => {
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
    this._applyPause();
  }

  _clear() {
    this._stop();
    this.currentId = null;
    if (this.el.contains(document.activeElement)) this.onFocusLost();
    this.el.hidden = true;
    // A line that goes from under the mouse needn't be told that the mouse left
    this.pausedBy.delete('mouse');
    this.pausedBy.delete('focus');
  }

  /** End all that moves or waits. */
  _stop() {
    this._endRoll();
    this.shownTimer.reset(this.seconds * 1000);
    this._resetScroll();
  }

  _resetScroll() {
    this.scroll?.cancel();
    this.scroll = null;
    this.overflow = 0;
    const nameMs = this.name.textContent.length * START_MS_PER_CHARACTER;
    this.edgeTimer.reset(Math.min(START_MS + nameMs, MAX_START_MS));
  }

  /**
   * Show a topic from its start. Nothing rolls while paused, as a topic can go at any time.
   */
  _show(topicId, { isRolling = this.pausedBy.size === 0 && !this.isReduced } = {}) {
    this._endRoll();
    const leaving = isRolling ? this._copyItem() : null;
    this._stop();
    this.currentId = topicId;
    this._fill();
    if (leaving) this._rollIn(leaving);
    else this._begin();
  }

  /** A copy of the topic shown, scrolled as far as it is. */
  _copyItem() {
    const copy = this.item.cloneNode(true);
    copy.setAttribute('aria-hidden', 'true');
    copy.classList.add('bsky-nav-bar-topic-leaving');
    const { transform } = window.getComputedStyle(this.description);
    copy.querySelector(`.${DESCRIPTION_CLASS}`).style.transform = transform;
    return copy;
  }

  /** A roll ends also while paused: half a topic would be no use to the reader. */
  _rollIn(leaving) {
    this.view.append(leaving);
    const move = (el, from, to) =>
      el.animate(
        { transform: [`translateY(${from})`, `translateY(${to})`] },
        { duration: ROLL_MS, easing: 'ease-in-out', fill: 'both' }
      );
    const roll = {
      leaving,
      animations: [move(leaving, '0', '-100%'), move(this.item, '100%', '0')],
    };
    this.roll = roll;
    roll.animations[1].onfinish = () => {
      if (this.roll !== roll) return;
      this._endRoll();
      this._begin();
    };
  }

  _endRoll() {
    if (!this.roll) return;
    for (const animation of this.roll.animations) animation.cancel();
    this.roll.leaving.remove();
    this.roll = null;
  }

  /** Start the time of the topic that is in place now. */
  _begin() {
    this.shownTimer.reset(this.seconds * 1000);
    this._resetScroll();
    this._measure();
    this._applyPause();
  }

  /** The topic shown, or undefined. */
  _topic() {
    return this.topics.find(({ topicId }) => topicId === this.currentId);
  }

  /** Bring the texts, the link and the buttons up to date. */
  _fill() {
    const topic = this._topic();
    const set = (node, text) => {
      if (node.textContent !== text) node.textContent = text;
    };
    // The spaces are for screen readers and the tooltip
    set(this.name, topic.name);
    set(this.newMark, topic.isNew ? ' new' : '');
    set(this.description, topic.text ? ` ${topic.text}` : '');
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

  /** See how far the description reaches beyond its place now, and scroll as far as that takes. */
  _measure() {
    if (this.currentId === null || this.roll) return;
    const { name, description, clip, item, link } = this;
    const isLonger = (el) => el.scrollWidth > el.clientWidth;
    const isCut = isLonger(name) || (this.isReduced && isLonger(description));
    if (isCut) link.title = item.textContent;
    else link.removeAttribute('title');
    const beyond = description.getBoundingClientRect().width - clip.getBoundingClientRect().width;
    const overflow = this.isReduced || beyond < 0.5 ? 0 : Math.ceil(beyond);
    if (overflow === this.overflow) return;
    const isLongAlready = this.overflow > 0;
    if (overflow === 0) {
      this._resetScroll();
      this._advance();
      return;
    }
    this.overflow = overflow;
    // Before its scrolling there is nothing to change; during it or after, it goes on from where it is
    if (!isLongAlready) this._applyPause();
    else if (this.scroll) this._scrollFrom(Number(this.scroll.currentTime));
  }

  /** Scroll to the end of the text, from where the scrolling is after `fromMs`. */
  _scrollFrom(fromMs) {
    this.scroll?.cancel();
    this.edgeTimer.reset(END_MS);
    const duration = this.overflow / SCROLL_PX_PER_MS;
    const scroll = this.description.animate(
      { transform: ['translateX(0)', `translateX(-${this.overflow}px)`] },
      { duration, fill: 'forwards' }
    );
    scroll.currentTime = Math.min(fromMs, duration);
    this.scroll = scroll;
    scroll.onfinish = () => this._applyPause();
    this._applyPause();
  }

  _isScrolled() {
    return this.scroll?.playState === 'finished';
  }

  /** Hold or go on with what the topic shown is at, by whether anything pauses it. */
  _applyPause() {
    if (this.currentId === null || this.roll) return;
    const isPaused = this.pausedBy.size > 0;
    const { scroll, shownTimer, edgeTimer } = this;
    const isScrolled = this._isScrolled();
    const isWaiting = this.overflow > 0 && (!scroll || isScrolled);
    if (isPaused) {
      shownTimer.pause();
      edgeTimer.pause();
      if (scroll && !isScrolled) scroll.pause();
      return;
    }
    shownTimer.resume();
    if (scroll?.playState === 'paused') {
      // `play` would start one at its end again
      if (scroll.currentTime >= this.overflow / SCROLL_PX_PER_MS) scroll.finish();
      else scroll.play();
    }
    if (isWaiting) edgeTimer.resume();
    this._advance();
  }

  /** Go on to the next topic, once the time of this one is over and all of it was shown. */
  _advance() {
    const isRead = this.overflow === 0 || (this._isScrolled() && this.edgeTimer.isDone);
    if (this.roll || this.pausedBy.size > 0 || !this.shownTimer.isDone || !isRead) return;
    const nextId = nextTopicId(
      this.topics.map(({ topicId }) => topicId),
      this.currentId
    );
    // The only one starts again in its place
    if (nextId === this.currentId) this._begin();
    else this._show(nextId);
  }
}

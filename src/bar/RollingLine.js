// One thing at a time in a line of the topics bar: a name that stays in place and a text that
// scrolls once to its end if it is too long. The next one rolls up into view as the one before
// leaves, which is a copy: the elements stay the same ones throughout. TopicTicker.js has one for the
// topics, and PostLine.js one for a topic's posts. Nothing here is announced to screen readers.

import { PausableTimer } from './PausableTimer.js';

const DESCRIPTION_CLASS = 'bsky-nav-bar-topic-description';
const SCROLL_PX_PER_MS = 40 / 1000;
/** The wait before a long text scrolls: time to find the name and read it, by its length. */
const START_MS = 2000;
const START_MS_PER_CHARACTER = 50;
const MAX_START_MS = 5000;
/** The wait at the end of a long text. */
const END_MS = 2500;
const ROLL_MS = 300;

/** Add an element with a class. */
export function addNode(tag, className, parent) {
  const node = document.createElement(tag);
  node.className = className;
  parent.append(node);
  return node;
}

export class RollingLine {
  /**
   * @param {HTMLElement} link what it is in, which has all of a text that is cut as its tooltip
   * @param {object} options
   * @param {() => void} options.onOver called once `isOver` may have become true
   * @param {boolean} [options.isMarkFirst] whether the mark is before the name, not after it
   * @param {object} options.timers
   */
  constructor(link, { onOver, isMarkFirst = false, timers }) {
    this.link = link;
    this.onOver = onOver;
    this.seconds = 0;
    this.isReduced = false;
    this.isDrawn = true;
    this.isPaused = false;
    /** Whether there is something in it. */
    this.isShown = false;
    // How far the description reaches beyond its place, in px
    this.overflow = 0;
    // The scrolling of a long text, also once it is at its end, or null before that
    this.scroll = null;
    // What leaves and the animations of both, while the next one rolls in
    this.roll = null;
    this.measureFrame = null;
    // How long it is shown in all, and the wait before or after its scrolling
    this.shownTimer = new PausableTimer(timers, () => this._check());
    this.edgeTimer = new PausableTimer(timers, () => {
      if (this.scroll) this._check();
      else this._scrollFrom(0);
    });
    // What moves: `item` up and down, `description` sideways in `clip`
    this.view = addNode('span', 'bsky-nav-bar-topic-view', link);
    this.item = addNode('span', 'bsky-nav-bar-topic-item', this.view);
    this.name = addNode('strong', 'bsky-nav-bar-topic-name', this.item);
    this.mark = addNode('span', 'bsky-nav-bar-topic-new', this.item);
    if (isMarkFirst) this.name.before(this.mark);
    this.clip = addNode('span', 'bsky-nav-bar-topic-clip', this.item);
    this.description = addNode('span', DESCRIPTION_CLASS, this.clip);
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
   * Whether it has been shown for its time and all of it was to be seen.
   * @returns {boolean} false while it is paused or rolls in
   */
  get isOver() {
    const isRead = this.overflow === 0 || (this._isScrolled() && this.edgeTimer.isDone);
    return this.isShown && !this.roll && !this.isPaused && this.shownTimer.isDone && isRead;
  }

  /**
   * @param {object} options
   * @param {number} options.seconds how long each is shown at least
   * @param {boolean} options.isReduced whether nothing may move
   * @param {boolean} [options.isDrawn] whether the line is to be seen. Without it, as the text shows
   *   elsewhere, a long one has the time it takes to read, in place of that to scroll
   */
  set({ seconds, isReduced, isDrawn = true }) {
    this.seconds = seconds;
    this.isReduced = isReduced;
    this.isDrawn = isDrawn;
  }

  /**
   * Show the next one from its start. While paused only what the reader asks for rolls, as one can go
   * at any time.
   * @param {{name: string, mark: string, markIcon?: string, text: string}} content `markIcon`: HTML,
   *   in place of the mark's words in narrow windows (style.css)
   * @param {{isRolling?: boolean, isAsked?: boolean, by?: number}} [options] `isAsked`: by a key. `by`
   *   -1: it is the one before, and comes from above
   */
  show(content, { isRolling = true, isAsked = false, by = 1 } = {}) {
    this._endRoll();
    const mayRoll = isRolling && this.isDrawn && (isAsked || !this.isPaused);
    const leaving = mayRoll && this.isShown && !this.isReduced;
    const copy = leaving ? this._copyItem() : null;
    this._stop();
    this.isShown = true;
    this._fill(content);
    if (copy) this._rollIn(copy, by);
    else this.restart();
  }

  /** Bring the one shown up to date; its timing goes on. */
  refresh(content) {
    this._fill(content);
    this.shownTimer.setDuration(this._shownMs());
    if (this.roll && this.isReduced) {
      this._endRoll();
      this.restart();
    } else {
      this._measure();
      this._apply();
    }
  }

  /** Start the time of the one that is in place now. */
  restart() {
    this.shownTimer.reset(this._shownMs());
    this._resetScroll();
    this._measure();
    this._apply();
  }

  /** End all that moves or waits, and show nothing. */
  clear() {
    this._stop();
    this.isShown = false;
  }

  /** Hold what is shown, or go on from there. */
  setPaused(isPaused) {
    this.isPaused = isPaused;
    this._apply();
  }

  // Internals

  _shownMs() {
    const readMs = this.description.textContent.length * START_MS_PER_CHARACTER;
    return Math.max(this.seconds * 1000, this.isDrawn ? 0 : readMs);
  }

  _stop() {
    this._endRoll();
    this.shownTimer.reset(this._shownMs());
    this._resetScroll();
  }

  _resetScroll() {
    this.scroll?.cancel();
    this.scroll = null;
    this.overflow = 0;
    const nameMs = this.name.textContent.length * START_MS_PER_CHARACTER;
    this.edgeTimer.reset(Math.min(START_MS + nameMs, MAX_START_MS));
  }

  /** A copy of what is shown, scrolled as far as it is. */
  _copyItem() {
    const copy = this.item.cloneNode(true);
    copy.setAttribute('aria-hidden', 'true');
    copy.classList.add('bsky-nav-bar-topic-leaving');
    const { transform } = window.getComputedStyle(this.description);
    copy.querySelector(`.${DESCRIPTION_CLASS}`).style.transform = transform;
    return copy;
  }

  /** A roll ends also while paused: half a line would be no use to the reader. */
  _rollIn(leaving, by) {
    this.view.append(leaving);
    const move = (el, from, to) =>
      el.animate(
        { transform: [`translateY(${from})`, `translateY(${to})`] },
        { duration: ROLL_MS, easing: 'ease-in-out', fill: 'both' }
      );
    const roll = {
      leaving,
      animations: [
        move(leaving, '0', by < 0 ? '100%' : '-100%'),
        move(this.item, by < 0 ? '-100%' : '100%', '0'),
      ],
    };
    this.roll = roll;
    roll.animations[1].onfinish = () => {
      if (this.roll !== roll) return;
      this._endRoll();
      this.restart();
    };
  }

  _endRoll() {
    if (!this.roll) return;
    for (const animation of this.roll.animations) animation.cancel();
    this.roll.leaving.remove();
    this.roll = null;
  }

  _fill({ name, mark, markIcon = '', text }) {
    const set = (node, value) => {
      if (node.textContent !== value) node.textContent = value;
    };
    // The spaces are for screen readers and the tooltip
    const isMarkFirst = this.item.firstChild === this.mark;
    set(this.name, name);
    const markText = mark && (isMarkFirst ? `${mark} ` : ` ${mark}`);
    if (this.mark.textContent !== markText) {
      this.mark.innerHTML = markText && markIcon;
      if (markText)
        addNode('span', 'bsky-nav-bar-topic-mark-text', this.mark).textContent = markText;
    }
    set(this.description, text && ` ${text}`);
  }

  /** See how far the description reaches beyond its place now, and scroll as far as that takes. */
  _measure() {
    if (!this.isShown || this.roll) return;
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
      this._check();
      return;
    }
    this.overflow = overflow;
    // Before its scrolling there is nothing to change; during it or after, it goes on from where it is
    if (!isLongAlready) this._apply();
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
    scroll.onfinish = () => this._apply();
    this._apply();
  }

  _isScrolled() {
    return this.scroll?.playState === 'finished';
  }

  /** Hold or go on with what the one shown is at, by whether it is paused. */
  _apply() {
    if (!this.isShown || this.roll) return;
    const { scroll, shownTimer, edgeTimer } = this;
    const isScrolled = this._isScrolled();
    const isWaiting = this.overflow > 0 && (!scroll || isScrolled);
    if (this.isPaused) {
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
    this._check();
  }

  _check() {
    if (this.isOver) this.onOver();
  }
}

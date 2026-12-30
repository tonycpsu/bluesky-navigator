// JumpButton.js - Floating jump button for mobile view

import { announceToScreenReader } from '../utils.js';
import { BAR_CHANGED_EVENT } from './followCenterColumn.js';

const BUTTON_ID = 'bsky-navigator-jump-button';
const LONG_PRESS_MS = 500;
// How long after a pointerup its click may still come (then a click is a fresh one)
const CLICK_WINDOW_MS = 400;
const EDGE_GAP = 16;
const FALLBACK_TAB_BAR_HEIGHT = 72;
const COMPOSE_SELECTOR = '[data-testid="composeFAB"]';
// What the button makes way for: the script's own overlays plus Bluesky's dialogs (the image
// viewer is one)
const OVERLAY_SELECTOR = [
  '.config-modal',
  '.bottom-sheet',
  '[data-testid="lightbox"]',
  '[role="dialog"][aria-modal="true"]',
  // The notification bar's, which covers most of a phone's screen
  '.bsky-nav-bar-panel',
].join(', ');

/**
 * A round button fixed to the bottom right of the screen in mobile view. A tap moves forward
 * and a long press moves back, through the targets a provider (the active handler) gives:
 *   jumpTargets(): HTMLElement[]   targets in order, never filtered posts
 *   jumpForward(): boolean         move forward
 *   jumpBack(): boolean            move back
 *   jumpPosition(): { index, total } index is 1-based, 0 before the first target
 *   canJumpForward(): boolean      whether forward has somewhere to go
 * Optional: jumpLabel (aria-label), jumpNoun (for announcements) and cancelTouchSettle()
 * (called before each jump, so a pending touch-scroll selection can't override it).
 */
export class JumpButton {
  constructor(config, state, provider) {
    this.config = config;
    this.state = state;
    this.provider = provider;
    this.el = null;
    this.countEl = null;
    this.longPressTimer = null;
    this.pressStart = 0;
    this.suppressNext = false;
    this.suppressTimer = null;
    this.updateFrame = null;

    this.update = this.update.bind(this);
    this.scheduleUpdate = this.scheduleUpdate.bind(this);
    this.onPointerDown = this.onPointerDown.bind(this);
    this.onPointerUp = this.onPointerUp.bind(this);
    this.onPointerCancel = this.onPointerCancel.bind(this);
    this.onClick = this.onClick.bind(this);
  }

  mount() {
    if (this.el) return;
    const button = document.createElement('button');
    button.id = BUTTON_ID;
    button.type = 'button';
    button.setAttribute('aria-label', this.provider.jumpLabel || 'Next unread post');
    button.innerHTML =
      '<svg class="bsky-nav-jump-arrow" viewBox="0 0 24 24" aria-hidden="true">' +
      '<path d="M12 5v14M5 12l7 7 7-7" fill="none" stroke="currentColor" stroke-width="2.5" ' +
      'stroke-linecap="round" stroke-linejoin="round"/></svg>' +
      '<span class="bsky-nav-jump-count" aria-hidden="true"></span>';
    button.hidden = true;
    button.addEventListener('pointerdown', this.onPointerDown);
    button.addEventListener('pointerup', this.onPointerUp);
    button.addEventListener('pointercancel', this.onPointerCancel);
    button.addEventListener('pointerleave', this.onPointerCancel);
    button.addEventListener('click', this.onClick);
    button.addEventListener('contextmenu', (event) => event.preventDefault());
    // Keep the button's touches from the handler's touch-scroll tracking: the jump scrolls the
    // page, and that scroll must not read as a finger scroll that reselects at the focus line
    for (const type of ['touchstart', 'touchend', 'touchcancel']) {
      button.addEventListener(type, (event) => event.stopPropagation(), { passive: true });
    }
    document.body.appendChild(button);
    this.el = button;
    this.countEl = button.querySelector('.bsky-nav-jump-count');

    window.addEventListener('resize', this.scheduleUpdate);
    document.addEventListener(BAR_CHANGED_EVENT, this.scheduleUpdate);
    // Overlays (settings, action sheet, image viewer) come and go as body descendants
    this.overlayObserver = new MutationObserver(this.scheduleUpdate);
    this.overlayObserver.observe(document.body, { childList: true, subtree: true });
    this.update();
  }

  destroy() {
    clearTimeout(this.longPressTimer);
    this.longPressTimer = null;
    clearTimeout(this.suppressTimer);
    this.suppressTimer = null;
    if (this.updateFrame) window.cancelAnimationFrame(this.updateFrame);
    this.updateFrame = null;
    window.removeEventListener('resize', this.scheduleUpdate);
    document.removeEventListener(BAR_CHANGED_EVENT, this.scheduleUpdate);
    if (this.overlayObserver) this.overlayObserver.disconnect();
    this.overlayObserver = null;
    if (this.el) this.el.remove();
    this.el = null;
    this.countEl = null;
  }

  scheduleUpdate() {
    if (this.updateFrame || !this.el) return;
    this.updateFrame = window.requestAnimationFrame(() => {
      this.updateFrame = null;
      this.update();
    });
  }

  overlayOpen() {
    return [...document.querySelectorAll(OVERLAY_SELECTOR)].some(
      (el) => el !== this.el && el.getClientRects().length > 0
    );
  }

  shouldShow() {
    return (
      !!this.state.mobileView &&
      !!this.config.get('mobileJumpButton') &&
      this.provider.canJumpForward() &&
      !this.overlayOpen()
    );
  }

  /** Re-evaluate visibility, the counter and placement. */
  update() {
    if (!this.el) return;
    const show = this.shouldShow();
    this.el.hidden = !show;
    if (!show) return;
    const { index, total } = this.provider.jumpPosition();
    const text = `${index} / ${total}`;
    if (this.countEl.textContent !== text) this.countEl.textContent = text;
    this.place();
  }

  /** Bottom right, above the status bar over Bluesky's tab bar and clear of the compose button. */
  place() {
    let tabBarHeight = FALLBACK_TAB_BAR_HEIGHT;
    const home = [...document.querySelectorAll('a[aria-label="Home"], [aria-label="Home"]')].find(
      (el) => {
        const rect = el.getBoundingClientRect();
        return rect.height > 0 && rect.top > window.innerHeight / 2;
      }
    );
    const tabBar = home?.parentElement;
    if (tabBar) {
      const rect = tabBar.getBoundingClientRect();
      if (rect.height > 0) tabBarHeight = Math.max(0, window.innerHeight - rect.top);
    }
    this.el.style.right = `${EDGE_GAP}px`;
    this.el.style.bottom = `calc(${tabBarHeight + EDGE_GAP}px + var(--bsky-nav-bar-height))`;

    const compose = document.querySelector(COMPOSE_SELECTOR);
    const fab = compose?.getBoundingClientRect();
    if (fab && fab.height > 0) {
      const own = this.el.getBoundingClientRect();
      const overlaps =
        own.left < fab.right &&
        own.right > fab.left &&
        own.top < fab.bottom &&
        own.bottom > fab.top;
      if (overlaps) {
        this.el.style.bottom = `${window.innerHeight - fab.top + EDGE_GAP}px`;
      }
    }
  }

  onPointerDown(event) {
    if (event.button !== undefined && event.button > 0) return;
    this.pressStart = Date.now();
    this.suppressNext = false;
    clearTimeout(this.suppressTimer);
    this.suppressTimer = null;
    clearTimeout(this.longPressTimer);
    this.longPressTimer = setTimeout(() => {
      this.longPressTimer = null;
      // The coming pointerup and click belong to this long press
      this.suppressNext = true;
      this.pressStart = 0;
      this.move(false);
    }, LONG_PRESS_MS);
  }

  onPointerUp(event) {
    event.preventDefault();
    const started = this.pressStart;
    this.pressStart = 0;
    if (this.longPressTimer) {
      clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    }
    if (!this.suppressNext && started && Date.now() - started < LONG_PRESS_MS) {
      // The click that follows is this tap
      this.suppressNext = true;
      this.move(true);
    }
    // A press's click comes right after its pointerup, if at all (none may follow a long
    // press): past that, a click is a new one (keyboard, assistive technology)
    clearTimeout(this.suppressTimer);
    if (this.suppressNext) {
      this.suppressTimer = setTimeout(() => {
        this.suppressTimer = null;
        this.suppressNext = false;
      }, CLICK_WINDOW_MS);
    }
  }

  onPointerCancel() {
    clearTimeout(this.longPressTimer);
    this.longPressTimer = null;
    this.pressStart = 0;
  }

  onClick(event) {
    event.preventDefault();
    event.stopPropagation();
    if (this.suppressNext) {
      this.suppressNext = false;
      clearTimeout(this.suppressTimer);
      this.suppressTimer = null;
      return;
    }
    // A click with no pointer press before it (keyboard, assistive technology): forward
    this.move(true);
  }

  move(forward) {
    if (this.provider.cancelTouchSettle) this.provider.cancelTouchSettle();
    const moved = forward ? this.provider.jumpForward() : this.provider.jumpBack();
    if (moved) {
      const { index, total } = this.provider.jumpPosition();
      const noun = this.provider.jumpNoun || 'Post';
      announceToScreenReader(`${noun} ${index} of ${total}`);
    }
    this.update();
  }
}

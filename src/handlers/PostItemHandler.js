// PostItemHandler.js - Handler for individual post/thread pages

import { ItemHandler, headerRowOf, isHidden, postOfHref } from './ItemHandler.js';
import { pageTopHeight } from '../bar/TopicsBarPlace.js';
import { isUserTyping, isModalOpen, announceToScreenReader } from '../utils.js';
import { PENDING_QUOTE_KEY, PENDING_REPLY_KEY } from '../pendingComposer.js';
import { TIMESTAMP_LINK_SELECTOR } from '../timestampAge.js';
import { showMessageToast } from '../markdownLinks/backupPost.js';
import { watchService, WATCH_CHANGED_EVENT } from '../watch/WatchService.js';
import { adjacentStop, sidecarStops, threadKeys } from '../watch/newReplyTour.js';
import { THREAD_DEPTH, atUriForWatch } from '../watch/replyTree.js';
import { isPathComplete } from '../watch/replyPaths.js';
import { batchesForPage, newReplyKeys, postPathOfUri, rkeyOfUri } from '../watch/seenBatch.js';

const THREAD_SCREEN_SELECTOR = 'div[data-testid="postThreadScreen"]';
const REPLY_BUTTON_WAIT_MS = 5000;
/** How long after arriving on a thread its first new reply may still be focused. */
const NEW_REPLY_FOCUS_WAIT_MS = 5000;
/** How long after arriving to say that every new reply is on another page, if none renders. */
const NEW_REPLY_ELSEWHERE_WAIT_MS = 2500;
/** Tries (this far apart) at showing a new reply in the sidecar while another render runs. */
const SIDECAR_JUMP_TRIES = 15;
const SIDECAR_JUMP_RETRY_MS = 100;
/** Set on a thread item (bsky.app's or the sidecar's) that is a new reply of a watched post. */
export const NEW_REPLY_ATTR = 'data-bsky-nav-new-reply';
const NEW_REPLY_PILL_CLASS = 'bsky-nav-new-reply-pill';

/** The time of a thread page's main post, "10:45 AM · Jun 1, 2026": plain text, no tooltip. */
const MAIN_POST_TIME_REGEX = /\d[:.]\d\d.*·.*\d|\d.*·.*\d[:.]\d\d/;

/** "3 new replies" */
function newRepliesLabel(count) {
  return `${count} new ${count === 1 ? 'reply' : 'replies'}`;
}

/** Add or remove the new-reply mark (attribute plus a "New" pill after `anchor`). */
function setNewReplyMark(element, isNew, anchor) {
  const marked = element.hasAttribute(NEW_REPLY_ATTR);
  if (!isNew) {
    if (marked) {
      element.removeAttribute(NEW_REPLY_ATTR);
      element.querySelectorAll(`.${NEW_REPLY_PILL_CLASS}`).forEach((pill) => pill.remove());
    }
    return;
  }
  if (!marked) element.setAttribute(NEW_REPLY_ATTR, '');
  if (!anchor || element.querySelector(`.${NEW_REPLY_PILL_CLASS}`)) return;
  const pill = document.createElement('span');
  pill.className = NEW_REPLY_PILL_CLASS;
  pill.textContent = 'New';
  pill.title = 'New since you last checked this watched thread, not read yet';
  anchor.after(pill);
}

/** True if the element is in the page and not hidden (e.g. on a screen Bluesky keeps). */
function isShown(element) {
  return !!element?.isConnected && element.offsetParent !== null;
}

/**
 * True if a thread item's first row (above its avatar) draws a thread line, which bsky.app
 * shows when the item replies to the post rendered just above it.
 */
function hasThreadLineAbove(item) {
  const row = [...item.children].find(
    (child) => !/(^|\s)(item-|bsky-nav)/.test(child.className || '')
  );
  return !!row?.querySelector('div[style*="width: 2px"]');
}

/**
 * Handler for viewing individual posts and their thread replies.
 */
export class PostItemHandler extends ItemHandler {
  constructor(name, config, state, api, selector) {
    super(name, config, state, api, selector);
    // Post ID from the URL of the thread the current selection belongs to
    this.threadPostId = null;
    this.stopPinningUrlPost = null;
    // Post last selected on each thread's screens, by the thread's URL post ID (most recent
    // last): a list of { postId, element }, one per screen still in the page (the same thread
    // can be in the history stack twice), with a weak reference to the selected element
    this.threadSelections = new Map();
    // Post to select instead of the URL post when going Back/Forward to a thread seen before
    this.historyRestorePostId = null;
    // Back/Forward: leave the scroll position Bluesky restored if the selection is in view
    this.keepHistoryScroll = false;
    // URL of the last Back/Forward navigation, until a thread change, URL change or leaving
    // post pages uses it
    this.historyNavUrl = null;
    this.urlChangeLoadTimeout = null;
    // Set on leaving post pages, so activate() can tell a return from the composer apart
    this.leftPostPages = false;
    // Watched threads: post ids (rkeys) of the replies the watches list (their batches,
    // src/watch/seenBatch.js; a reply among them shows as new while it is unread), the ones
    // shown as new during this visit (what > / < move through, read or not), this visit's
    // focus request, and, right after arriving, the ones to focus first (oldest first)
    this.newReplyKeys = new Set();
    this.visitNewReplyKeys = new Set();
    this.newReplyVisit = null;
    this.newReplyFocus = null;
    // The ones not on the page, listed during this visit; the watched threads' reply trees
    // (watched post id -> {promise, thread, keys, listed}) to find them in; and the one > / <
    // is opening in the sidecar
    this.visitElsewhereKeys = new Set();
    this.newReplyThreads = new Map();
    this.newReplyJump = null;
    // Whether this visit has asked where the page's replies are in their thread
    this.repliesLookedUp = false;
    // The time element of each thread page's main post -> {text, post} (see mainPostHeader)
    this.mainPosts = new WeakMap();
    window.addEventListener('popstate', () => {
      this.historyNavUrl = window.location.href;
    });
    // New replies can arrive after the page (a poll, remote sync, another tab), and reading
    // one here changes them too
    document.addEventListener(WATCH_CHANGED_EVENT, () => {
      if (!this.isActive() || !this.items) return;
      this.markNewReplies();
      this.lookUpReplies();
      // Once the current code is done: reading a post sends this event in the middle of moving
      // off it, when the selection must not go elsewhere
      window.queueMicrotask(() => {
        if (this.isActive() && this.items) this.focusFirstNewReply();
      });
    });
    this.handleInput = this.handleInput.bind(this);
  }

  deactivate() {
    this.stopPinningUrlPost?.();
    this.cancelPendingReplyWait();
    clearTimeout(this.newRepliesElsewhereTimeout);
    clearTimeout(this.urlChangeLoadTimeout);
    // Leaving post pages (not just focusing the composer)
    if (!this.isActive()) {
      this.rememberThreadSelection();
      // Only a Back/Forward onto the post page being entered counts
      this.historyNavUrl = null;
      this.leftPostPages = true;
    }
    super.deactivate();
  }

  activate() {
    super.activate();
    if (!this.leftPostPages) return; // Back from the composer: still the same page
    this.leftPostPages = false;
    const fromHistory = this.historyNavUrl === window.location.href;
    if (
      fromHistory &&
      this.postIdFromUrl() === this.threadPostId &&
      isShown(this.selectedItem?.[0])
    ) {
      // Back/Forward to the screen Bluesky kept for this thread: its selection still stands.
      // Restore its style, in case the previous page's handler restyled these posts.
      this.historyNavUrl = null;
      this.takePendingComposer();
      $(this.items)
        .not(this.selectedItem)
        .filter('.item-selection-active')
        .each((i, item) => this.applyItemStyle(item, false));
      this.applyItemStyle(this.selectedItem, true);
      return;
    }
    // Any other screen: the next load starts the thread fresh
    this.threadPostId = null;
    // Another thread's kept screen adds no post nodes, so the item observer won't load
    if (fromHistory) this.onUrlChange();
  }

  /**
   * Called when the URL changes while the post context stays active (post → post), and
   * on Back/Forward onto a post page from another page.
   * Back/Forward shows a post screen Bluesky kept hidden without adding post nodes, so
   * the item observer never reloads; reload here instead. A new post page adds its
   * nodes, and the observer's load selects its URL post once they render.
   */
  onUrlChange() {
    super.onUrlChange();
    clearTimeout(this.urlChangeLoadTimeout);
    const fromHistory = this.historyNavUrl === window.location.href;
    if (!this.hasStaleItems() && !(fromHistory && this.postIdFromUrl() !== this.threadPostId)) {
      this.historyNavUrl = null;
      return;
    }
    // Until Bluesky has swapped screens (the old selection removed or hidden), a load
    // would collect the old screen's posts
    let tries = 0;
    const load = () => {
      const old = this.selectedItem?.[0];
      if (old?.isConnected && old.offsetParent !== null && ++tries < 20) {
        this.urlChangeLoadTimeout = setTimeout(load, 100);
        return;
      }
      this.loadItems({ preserveSelection: true });
    };
    load();
  }

  /**
   * True if the items belong to a screen Bluesky removed (or, with includeHidden, one it
   * hid under a newer screen).
   */
  hasStaleItems(includeHidden = false) {
    const first = $(this.items).get(0);
    return !!first && (!first.isConnected || (includeHidden && first.offsetParent === null));
  }

  loadItems(restoreTarget) {
    this.resetSelectionForNewThread();
    super.loadItems(restoreTarget);
  }

  _doLoadItems(restoreTarget) {
    const hadSelection = this._index != null;
    super._doLoadItems(restoreTarget);
    if (!hadSelection && this._index != null) {
      // Only the first selection on a thread is a Back/Forward restore
      this.keepHistoryScroll = false;
      this.historyRestorePostId = null;
      if (this.postId === this.threadPostId) {
        this.pinUrlPost(this.selectedItem[0]);
        this.consumePendingComposer();
      }
    }
    this.markNewReplies();
    this.focusFirstNewReply();
    this.lookUpReplies();
  }

  /**
   * Learn which of the page's replies a watch covers, for their bells: loads the thread, once per
   * visit, only while something is watched and unless what the page shows is known already.
   */
  async lookUpReplies() {
    if (this.repliesLookedUp || !this.api || !watchService.isEnabled()) return;
    const urlPostId = this.postIdFromUrl();
    const shown = this.shownItemIndexes();
    if (!shown.has(urlPostId) || watchService.getWatches().length === 0) return;
    // The thread's first post is one of them always
    const unknown = [...shown.keys()].filter((postId) => !isPathComplete(postId));
    if (unknown.length < 2) return;
    this.repliesLookedUp = true;
    try {
      const info = this.watchInfoForItem(this.items[shown.get(urlPostId)]);
      const uri = info?.uri ?? (await this.api.getAtprotoUri(window.location.href));
      if (uri) await this.api.getThread(uri, { depth: THREAD_DEPTH });
    } catch (error) {
      // Its replies' bells watch them on their own then
      console.warn('[bsky-nav] Failed to load the thread for its bells:', error);
    }
  }

  applyItemStyle(element, selected) {
    super.applyItemStyle(element, selected);
    // Replies rendered later (lazy loads, "show more") get their mark as they're styled
    if (this.newReplyKeys?.size > 0) this.markNewReply(element);
  }

  bindSidecarHandlers(container) {
    super.bindSidecarHandlers(container);
    this.markNewSidecarReplies(container);
  }

  // Watched threads: a reply shows as new while a watch lists it (its record's `unseen`, or
  // the `seenBatch` an older version stored; both sync) and it isn't read, so reading it on any
  // device clears its mark. Opening the thread clears none.

  /**
   * Start a visit to a thread: read which replies the watches list. On a fresh visit, also
   * queue the oldest unread one of this thread's new replies to be focused once it renders (or
   * once it is found, within NEW_REPLY_FOCUS_WAIT_MS).
   * @param {{focus: boolean}} options
   */
  startNewReplyVisit({ focus }) {
    this.newReplyKeys = new Set();
    this.visitNewReplyKeys = new Set();
    this.visitElsewhereKeys = new Set();
    this.newReplyThreads = new Map();
    this.newReplyJump = null;
    this.repliesLookedUp = false;
    this.newReplyFocus = null;
    clearTimeout(this.newRepliesElsewhereTimeout);
    this.newRepliesElsewhereTimeout = null;
    this.newReplyVisit = focus ? { deadline: Date.now() + NEW_REPLY_FOCUS_WAIT_MS } : null;
    this.refreshNewReplyKeys();
  }

  /**
   * Whether a reply is read: by its marks in the watches' records, which know whether it was read
   * or marked unread last (this tab's `seen` read state may be behind another tab's). The read
   * state decides for one that only an older version's `seenBatch` has. While posts are being
   * marked, the watches are told last; the event they send then has the marks redone.
   */
  isReplyRead(postId) {
    if (!postId) return false;
    if (watchService.isListedPost(postId)) return watchService.isReadPost(postId);
    return Boolean(this.state?.seen?.[postId]);
  }

  /** Whether a reply shows as new: listed by a watch and not read. */
  isNewReply(postId) {
    return postId != null && this.newReplyKeys.has(postId) && !this.isReplyRead(postId);
  }

  /**
   * Pick up the replies the watches list now (a poll or remote sync can bring more during the
   * visit), and queue this visit's arrival focus once this thread has unread new replies.
   */
  refreshNewReplyKeys() {
    const batches = watchService.newReplyBatches();
    this.newReplyKeys = new Set(newReplyKeys(Object.values(batches)));
    const visit = this.newReplyVisit;
    if (!visit || this.newReplyFocus) return;
    if (Date.now() > visit.deadline) {
      this.newReplyVisit = null;
      return;
    }
    const pageKeys = newReplyKeys(batchesForPage(batches, this.postIdFromUrl())).filter(
      (key) => !this.isReplyRead(key)
    );
    if (pageKeys.length > 0) this.newReplyFocus = { keys: pageKeys, deadline: visit.deadline };
  }

  /**
   * The main post, by the time below its text. bsky.app gives that no link, so which post it is
   * comes from the page's address when the time is first seen. Not while it is hidden: the address
   * is then that of the page over it.
   */
  mainPostHeader(el, isOwn) {
    const time = [...el.querySelectorAll('div[dir="auto"]')].findLast(
      (node) =>
        MAIN_POST_TIME_REGEX.test(node.textContent) &&
        !node.closest('[data-word-wrap], button') &&
        isOwn(node)
    );
    if (!time) return { post: null, header: null };
    const text = time.textContent;
    let known = this.mainPosts.get(time);
    if (known?.text !== text) {
      if (isHidden(time)) return { post: null, header: null };
      known = { text, post: postOfHref(window.location.pathname) };
      if (known.post) this.mainPosts.set(time, known);
    }
    // The avatar's link comes first, and has no text
    const name = [...el.querySelectorAll('a[href^="/profile/"]')].find(
      (link) => isOwn(link) && link.textContent.trim()
    );
    return { post: known.post, header: name ? headerRowOf(name) : null };
  }

  /** Mark (or unmark) one of bsky.app's thread items. */
  markNewReply(element) {
    const el = element?.jquery ? element[0] : element;
    if (!el?.isConnected || el.closest('.sidecar-replies, .post-view-modal')) return;
    // A quoted post inside the item is never the item's own post
    if (el.parentElement?.closest(this.selector)) return;
    const postId = this.postIdForItem(el);
    const isNew = this.isNewReply(postId);
    if (isNew) this.visitNewReplyKeys?.add(postId);
    const anchor = isNew ? $(el).find(TIMESTAMP_LINK_SELECTOR)[0] : null;
    setNewReplyMark(el, isNew, anchor);
  }

  /** Mark every thread item on the page and in the sidecar. */
  markNewReplies() {
    this.refreshNewReplyKeys();
    $(this.selector).each((i, el) => {
      if (this.newReplyKeys.size > 0 || el.hasAttribute(NEW_REPLY_ATTR)) this.markNewReply(el);
    });
    this.markNewSidecarReplies(document);
    // Ready before the first > needs it
    if (this.newRepliesElsewhere().length > 0) this.loadNewReplyThreads();
  }

  /** Mark the script's own sidecar copies of new replies. */
  markNewSidecarReplies(root) {
    const scope = root?.jquery ? root[0] : root;
    if (!scope?.querySelectorAll) return;
    scope.querySelectorAll('.sidecar-post[data-uri]').forEach((post) => {
      // Its row in the notification bar says whether it is read
      if (post.closest('.bsky-nav-bar-panel, .bsky-nav-bar-hover-post')) return;
      const isNew = this.isNewReply(rkeyOfUri(post.getAttribute('data-uri')));
      const anchor = isNew ? post.querySelector('.sidecar-post-timestamp') : null;
      setNewReplyMark(post, isNew, anchor);
    });
  }

  /**
   * Reading a new reply clears its mark. Thread pages mark posts read only with **Save post
   * state** on (ItemHandler.markItemRead); a reply shown as new on this visit, and any reply or
   * quote a watch lists, is marked read (or unread, with `.`) either way, so that it can clear.
   * It is marked read when the selection leaves it with a move that marks (j / k, > / <), never
   * on arrival.
   */
  markItemRead(index, isRead) {
    const item = this.items ? $(this.items)[index] : null;
    const postId = item ? this.postIdForItem(item) : null;
    const isNews = this.visitNewReplyKeys.has(postId) || watchService.isListedPost(postId);
    if (postId && isNews && !this.config.get('savePostState')) {
      this.markPostRead(postId, isRead);
      this.applyItemStyle(item, index == this.index);
      this.updateInfoIndicator?.();
    } else {
      super.markItemRead(index, isRead);
    }
    if (this.newReplyKeys.size > 0) this.markNewSidecarReplies(document);
  }

  /**
   * Indexes into this.items of the replies shown as new on this visit, read since or not, in
   * page order.
   */
  newReplyIndexes() {
    if (!this.items) return [];
    return $(this.items)
      .get()
      .map((item, i) =>
        this.visitNewReplyKeys.has(this.postIdForItem(item)) && isShown(item) ? i : -1
      )
      .filter((i) => i >= 0);
  }

  /** The batches of new replies this page's thread belongs to, by watched post. */
  pageBatches() {
    const all = watchService.newReplyBatches();
    const onPage = batchesForPage(all, this.postIdFromUrl());
    return Object.fromEntries(Object.entries(all).filter(([, batch]) => onPage.includes(batch)));
  }

  /** Post id -> index into this.items of the posts shown on the page. */
  shownItemIndexes() {
    const indexes = new Map();
    $(this.items || [])
      .get()
      .forEach((item, i) => {
        const postId = isShown(item) ? this.postIdForItem(item) : null;
        if (postId && !indexes.has(postId)) indexes.set(postId, i);
      });
    return indexes;
  }

  /**
   * Unread new replies of this page's watched thread that aren't on the page, oldest first.
   * The poller counts every reply under the post, but bsky.app's thread page loads only 10
   * levels with one response to each nested reply (its default view), hides some replies, and
   * renders long lists as they scroll. Leaves out ones the reply tree no longer has (deleted).
   * @returns {{rkey: string, uri: string}[]}
   */
  newRepliesElsewhere() {
    const urlPostId = this.postIdFromUrl();
    const onPage = this.shownItemIndexes();
    const batches = this.pageBatches();
    const replies = new Map();
    for (const [watchedId, batch] of Object.entries(batches)) {
      const tree = this.newReplyThreads.get(watchedId);
      for (const reply of batch.replies) {
        // The poller found it in this same tree, so if it was listed before the tree was
        // requested and isn't in it, it's gone
        const gone = tree?.keys && tree.listed.has(reply.rkey) && !tree.keys.has(reply.rkey);
        if (!gone) replies.set(reply.rkey, reply);
      }
    }
    return newReplyKeys(Object.values(batches))
      .filter((key) => key !== urlPostId && !onPage.has(key) && !this.isReplyRead(key))
      .map((key) => replies.get(key))
      .filter((reply) => reply && postPathOfUri(reply.uri));
  }

  /** Whether the sidecar can show new replies here (turned on, and there is room for it). */
  canShowNewRepliesInSidecar() {
    return Boolean(
      this.api &&
        this.selectedItem?.length &&
        this.shouldShowSidecar(this.selectedItem) &&
        !this.isSidecarWithoutRoom()
    );
  }

  /**
   * Load the reply trees of this page's watched threads, once per visit: where the replies that
   * aren't on the page are. Null when there is nothing left to load.
   * @returns {Promise<void>|null}
   */
  loadNewReplyThreads() {
    if (!this.canShowNewRepliesInSidecar()) return null;
    const threads = this.newReplyThreads;
    for (const [watchedId, batch] of Object.entries(this.pageBatches())) {
      if (threads.has(watchedId)) continue;
      const uri = atUriForWatch(watchService.getWatch(watchedId) || {});
      if (!uri) continue;
      const listed = new Set(batch.replies.map((reply) => reply.rkey));
      const entry = { promise: null, thread: null, keys: null, listed };
      threads.set(watchedId, entry);
      entry.promise = this.api
        .getThread(uri, { depth: THREAD_DEPTH, parentHeight: 0 })
        .then((thread) => {
          if (!thread?.post) return;
          entry.thread = thread;
          entry.keys = threadKeys(thread);
        })
        .catch((error) => {
          // > opens the replies' own pages instead
          console.warn('[bsky-nav] Failed to load the watched thread:', error);
        })
        .finally(() => {
          entry.promise = null;
        });
    }
    const pending = [...threads.values()].map((entry) => entry.promise).filter(Boolean);
    return pending.length > 0 ? Promise.all(pending).then(() => {}) : null;
  }

  /**
   * What > / < move through: this visit's new replies, read since or not, in page order. Ones
   * not on the page come after what the page shows of their conversation (newReplyTour.js); any
   * the sidecar can't show come last and open on their own page.
   */
  newReplyStops() {
    const stops = this.newReplyIndexes().map((index) => ({
      key: this.postIdForItem(this.items[index]),
      at: index,
      index,
    }));
    const elsewhere = this.newRepliesElsewhere();
    elsewhere.forEach((reply) => this.visitElsewhereKeys.add(reply.rkey));
    const located = new Set();
    if (this.canShowNewRepliesInSidecar()) {
      const shown = this.shownItemIndexes();
      const sortOrder = this.config.get('sidecarReplySortOrder');
      for (const { thread } of this.newReplyThreads.values()) {
        if (!thread) continue;
        for (const stop of sidecarStops(thread, shown, this.visitElsewhereKeys, sortOrder)) {
          if (located.has(stop.key)) continue;
          located.add(stop.key);
          stops.push(stop);
        }
      }
      stops.sort((a, b) => a.at - b.at);
    }
    for (const reply of elsewhere) {
      if (!located.has(reply.rkey)) stops.push({ key: reply.rkey, at: Infinity, reply });
    }
    return stops;
  }

  /** The new reply the focus is on: one opening or focused in the sidecar, else the selection. */
  currentNewReplyKey() {
    if (this.newReplyJump) return this.newReplyJump.key;
    if (this.replyIndex != null) return this.focusedSidecarReplyKey();
    return this.postIdForItem(this.selectedItem);
  }

  /** The post id of the reply focused in the sidecar, or null. */
  focusedSidecarReplyKey() {
    if (this.replyIndex == null) return null;
    return rkeyOfUri(this.getSidecarReplies().eq(this.replyIndex).attr('data-uri'));
  }

  /** Mark read a new reply shown in the sidecar only, clearing its mark. */
  markSidecarReplyRead(postId) {
    if (!this.isNewReply(postId)) return;
    this.markPostRead(postId, true);
    this.markNewReplies();
  }

  /** Say how many unread new replies there are, and how many of them aren't on this page. */
  announceNewReplies(shown, elsewhere) {
    const total = shown + elsewhere;
    if (total === 0) return;
    let message = newRepliesLabel(total);
    if (elsewhere > 0) message += ` · ${elsewhere} not on this page · ] for the next one`;
    else if (shown > 1) message += ' · ] / [ to move between them';
    showMessageToast(document, message);
  }

  /**
   * None of the new replies has rendered: if that is still so shortly, say that they are on
   * other pages (> opens them).
   */
  announceNewRepliesElsewhereSoon() {
    if (this.newRepliesElsewhereTimeout) return;
    this.newRepliesElsewhereTimeout = setTimeout(() => {
      if (!this.newReplyFocus || !this.isActive()) return;
      this.announceNewReplies(0, this.newRepliesElsewhere().length);
    }, NEW_REPLY_ELSEWHERE_WAIT_MS);
  }

  /**
   * Right after arriving on a thread through a watch: once the oldest unread new reply
   * renders, select it (without marking anything read) and say how many unread new replies
   * there are. Gives up when the user has moved the selection off the URL post, or after
   * NEW_REPLY_FOCUS_WAIT_MS.
   */
  focusFirstNewReply() {
    const pending = this.newReplyFocus;
    if (!pending || this._index == null) return;
    const urlPostId = this.postIdFromUrl();
    if (Date.now() > pending.deadline || this.postId !== urlPostId) {
      this.newReplyFocus = null;
      this.newReplyVisit = null;
      return;
    }
    const items = $(this.items).get();
    const target = pending.keys
      .filter((key) => !this.isReplyRead(key))
      .map((key) => items.findIndex((item) => this.postIdForItem(item) === key))
      .find((i) => i >= 0 && isShown(items[i]));
    if (target === undefined) {
      // Not rendered yet, or not on this page
      this.announceNewRepliesElsewhereSoon();
      return;
    }
    this.newReplyFocus = null;
    this.newReplyVisit = null;
    if (this.postIdForItem(items[target]) !== urlPostId) this.setIndex(target, false, true);
    const count = items.filter(
      (item) => isShown(item) && this.isNewReply(this.postIdForItem(item))
    ).length;
    this.announceNewReplies(count, this.newRepliesElsewhere().length);
  }

  /**
   * > / <: go to the next (previous) of this visit's new replies (newReplyStops), on the page or
   * in the sidecar. The new reply being left counts as read, as j / k mark the post they leave.
   * > past the last one goes back for any still unread, then stops, reading the last one too;
   * < stops at the first.
   * @param {1|-1} direction
   */
  jumpToNewReply(direction) {
    this.newReplyFocus = null;
    this.newReplyVisit = null;
    if (this.newRepliesElsewhere().length > 0) {
      const loading = this.loadNewReplyThreads();
      if (loading) {
        // One press waits for the reply tree; more while it loads are dropped
        if (this.newReplyThreadsWait === this.newReplyThreads) return true;
        const threads = this.newReplyThreads;
        this.newReplyThreadsWait = threads;
        loading.then(() => {
          if (this.newReplyThreadsWait === threads) this.newReplyThreadsWait = null;
          if (this.newReplyThreads === threads && this.isActive()) this.jumpToNewReply(direction);
        });
        return true;
      }
    }
    const stops = this.newReplyStops();
    if (stops.length === 0) {
      announceToScreenReader('No new replies on this page');
      return false;
    }
    const key = this.currentNewReplyKey();
    const current = stops.find((stop) => stop.key === key);
    const index = this.index ?? -1;
    let target = adjacentStop(stops, { key: current ? key : null, index }, direction);
    if (!target && direction > 0) {
      target = stops.find((stop) => stop !== current && !this.isReplyRead(stop.key));
    }
    // Staying on the first with < leaves it unread
    if (current && (target || direction > 0)) {
      if (current.index !== undefined) this.markItemRead(current.index, true);
      else this.markSidecarReplyRead(current.key);
    }
    if (!target) {
      const message = direction > 0 ? 'No more new replies' : 'No earlier new replies';
      showMessageToast(document, message);
      announceToScreenReader(message);
      return true;
    }
    this.newReplyJump = null;
    if (target.reply) {
      this.openNewReplyElsewhere(target.reply);
      return true;
    }
    announceToScreenReader(`New reply ${stops.indexOf(target) + 1} of ${stops.length}`);
    if (target.anchorNode) {
      this.openNewReplyInSidecar(target);
    } else {
      this.replyIndex = null;
      this.setIndex(target.index, false, true);
    }
    return true;
  }

  /**
   * Show a new reply that isn't on the page in the replies sidecar: select its closest ancestor
   * on the page, open the sidecar at the reply's level and focus it there. Uses the reply tree
   * already loaded. If it can't be shown, opens the reply's own page.
   */
  async openNewReplyInSidecar(stop) {
    const jump = { key: stop.key };
    this.newReplyJump = jump;
    const item = $(this.items[stop.anchorIndex]);
    const replyPosition = () =>
      this.getSidecarReplies()
        .get()
        .findIndex((reply) => rkeyOfUri(reply.dataset.uri) === stop.key);
    const isCurrent = () => this.newReplyJump === jump && this.isSelectedPost(item);

    if (this.config.get('fixedSidecarVisible') === false) {
      // Hidden with `t`
      this.config.set('fixedSidecarVisible', true);
      this.config.save();
      if (!this.isFixedSidecar()) $('body').removeClass('inline-sidecar-hidden');
    }
    if (this.index !== stop.anchorIndex) {
      this.replyIndex = null;
      this.setIndex(stop.anchorIndex, false, true, true);
    }
    const parent =
      this.sidecarThread?.post?.uri === stop.anchorNode.post.uri
        ? this.sidecarThread.parent
        : undefined;
    const thread = parent ? { ...stop.anchorNode, parent } : stop.anchorNode;
    const setLevel = () => {
      this.setSidecarThread(item, thread).splice(
        0,
        Infinity,
        ...stop.stack.map((node) => ({ node, fromIndex: 0, fromUri: node.post.uri }))
      );
    };

    let shown = false;
    try {
      for (let tries = 0; !shown && tries < SIDECAR_JUMP_TRIES; tries++) {
        // Another render of this sidecar (the selection's own) may be under way: try again
        if (tries > 0) await new Promise((resolve) => setTimeout(resolve, SIDECAR_JUMP_RETRY_MS));
        if (!isCurrent()) break;
        setLevel();
        // Only a sidecar already on this post can just change level. The fixed panel showing
        // another post's replies needs the full update, which records whose they are: else the
        // refresh after the selection settles would draw it again and move the focus
        const onThisPost =
          this.getSidecarContainer().is(':visible') &&
          (!this.isFixedSidecar() || this._currentSidecarPostId === this.postIdForItem(item));
        if (!onThisPost || !(await this.renderSidecarLevel())) {
          await this.showSidecar(item, thread, true);
        }
        if (!isCurrent()) break;
        const index = replyPosition();
        if (index >= 0 && this.getSidecarContainer().is(':visible')) {
          this.focusSidecarReply(index);
          shown = true;
        }
      }
    } catch (error) {
      console.warn('[bsky-nav] Failed to show the new reply in the sidecar:', error);
    }
    const abandoned = !isCurrent();
    if (this.newReplyJump === jump) this.newReplyJump = null;
    if (shown || abandoned) return;
    const reply = this.newRepliesElsewhere().find(({ rkey }) => rkey === stop.key);
    if (reply) this.openNewReplyElsewhere(reply);
  }

  /** Open a new reply that isn't on this page, on its own page (loaded afresh, like a toast). */
  openNewReplyElsewhere(reply) {
    // This page's own post is a new reply that never rendered (deleted, or hidden by bsky.app):
    // count it as read, or > would keep coming back to it. Asks the service, since
    // newReplyKeys is only filled once a page's posts load.
    const urlPostId = this.postIdFromUrl();
    const newKeys = newReplyKeys(Object.values(watchService.newReplyBatches()));
    if (newKeys.includes(urlPostId) && !this.visitNewReplyKeys.has(urlPostId)) {
      this.markPostRead(urlPostId, true);
    }
    announceToScreenReader('Opening the next new reply');
    window.location.assign(postPathOfUri(reply.uri));
  }

  /**
   * Read and remove the pending reply and quote (see openComposerForRenderedPost); returns the
   * one that hasn't expired, with its kind ('reply' or 'quote'), or null.
   */
  takePendingComposer() {
    let found = null;
    for (const [kind, key] of [
      ['reply', PENDING_REPLY_KEY],
      ['quote', PENDING_QUOTE_KEY],
    ]) {
      try {
        const raw = window.sessionStorage.getItem(key);
        if (raw == null) continue;
        window.sessionStorage.removeItem(key);
        const entry = JSON.parse(raw);
        if (!found && entry?.expiresAt > Date.now()) found = { ...entry, kind };
      } catch {
        // Unreadable: dropped
      }
    }
    return found;
  }

  cancelPendingReplyWait() {
    clearTimeout(this.pendingReplyTimeout);
    this.pendingReplyTimeout = null;
  }

  /**
   * After the URL post is selected on a fresh visit: if `r` (or a footer's reply button, or its
   * repost menu's Quote post) on a sidecar reply sent us here, open the reply dialog (the quote dialog) on
   * that post once its reply (repost) button renders. Any other page or an expired entry just
   * drops the entry.
   */
  consumePendingComposer() {
    this.cancelPendingReplyWait();
    const entry = this.takePendingComposer();
    if (!entry || entry.postId !== this.postIdFromUrl()) return;
    const quote = entry.kind === 'quote';
    const buttonSelector = quote
      ? "button[data-testid='repostBtn']"
      : "button[aria-label^='Reply']";
    const post = this.selectedItem[0];
    const deadline = Date.now() + REPLY_BUTTON_WAIT_MS;
    const tryOpen = () => {
      this.pendingReplyTimeout = null;
      // Gone: the user moved on (another post, other page)
      if (
        !post.isConnected ||
        this.selectedItem[0] !== post ||
        this.postIdFromUrl() !== entry.postId
      ) {
        return;
      }
      if ($(post).find(buttonSelector).length) {
        if (quote) {
          this.openQuoteDialog(post);
        } else {
          this.openReplyDialog(post);
        }
      } else if (Date.now() < deadline) {
        this.pendingReplyTimeout = setTimeout(tryOpen, 100);
      }
    };
    tryOpen();
  }

  updateItems() {
    // Back/Forward restore: Bluesky has already put the page back where it was
    if (this.keepHistoryScroll) {
      this.keepHistoryScroll = false;
      if (this.isElementInView(this.selectedItem)) return Promise.resolve();
    }
    return super.updateItems();
  }

  /**
   * True if at least half the element (or half the viewport, for a tall one) shows
   * between the header and status bar.
   * @param {Element|jQuery} element
   */
  isElementInView(element) {
    const el = $(element).get(0);
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    const top = this.getToolbarHeight();
    const bottom = window.innerHeight - this.getStatusBarHeight();
    const shown = Math.min(rect.bottom, bottom) - Math.max(rect.top, top);
    return rect.height > 0 && shown > 0 && shown >= Math.min(rect.height, bottom - top) / 2;
  }

  /**
   * Remember the selected post for the current thread, so Back/Forward can restore it.
   */
  rememberThreadSelection() {
    const element = this.selectedItem?.[0];
    if (!this.threadPostId || !this.postId || !element) return;
    // Replace this screen's entry; drop entries for screens Bluesky removed
    const screen = element.closest(THREAD_SCREEN_SELECTOR);
    const entries = (this.threadSelections.get(this.threadPostId) || []).filter((entry) => {
      const el = entry.element.deref();
      return el?.isConnected && el.closest(THREAD_SCREEN_SELECTOR) !== screen;
    });
    entries.push({ postId: this.postId, element: new window.WeakRef(element) });
    this.threadSelections.delete(this.threadPostId);
    this.threadSelections.set(this.threadPostId, entries);
    if (this.threadSelections.size > 50) {
      this.threadSelections.delete(this.threadSelections.keys().next().value);
    }
  }

  /**
   * Keep the URL's post where it is while parent posts render above it. Bluesky anchors
   * it itself only when it's at the top on the first layout, and browsers don't anchor
   * scrolling at scrollY 0 (or at all, in Safari). Stops on user input, when the
   * selection moves, or after a few seconds.
   * @param {Element} post
   */
  pinUrlPost(post) {
    this.stopPinningUrlPost?.();
    const screen = post?.closest('div[data-testid="postThreadScreen"]');
    if (!screen) return;

    let docTop = post.getBoundingClientRect().top + window.scrollY;
    const keepInPlace = () => {
      if (!document.contains(post) || this.selectedItem[0] !== post) {
        stop();
        return;
      }
      const top = post.getBoundingClientRect().top + window.scrollY;
      if (Math.abs(top - docTop) >= 1) {
        // Content above it changed height: scroll by the same amount
        window.scrollBy(0, top - docTop);
        docTop = top;
      }
    };
    const resizeObserver = new window.ResizeObserver(keepInPlace);
    resizeObserver.observe(screen);
    const userEvents = ['wheel', 'touchstart', 'keydown', 'mousedown'];
    const stop = () => {
      resizeObserver.disconnect();
      clearTimeout(timeout);
      userEvents.forEach((type) => window.removeEventListener(type, stop, true));
      if (this.stopPinningUrlPost === stop) this.stopPinningUrlPost = null;
    };
    const timeout = setTimeout(stop, 10000);
    userEvents.forEach((type) => window.addEventListener(type, stop, true));
    this.stopPinningUrlPost = stop;
  }

  /**
   * The handler outlives the page: clear the selection when a different thread is shown
   * so the first load selects that thread's URL post instead of a stale index.
   */
  resetSelectionForNewThread() {
    const urlPostId = this.postIdFromUrl();
    if (urlPostId === this.threadPostId) return;
    this.rememberThreadSelection();
    // Back/Forward to a screen Bluesky kept (the element selected on it is shown again)
    // restores the post last selected there. A screen it renders again (Forward, or one it
    // dropped) is scrolled to its URL post, as on a new visit, so select that.
    const fromHistory = this.historyNavUrl === window.location.href;
    this.historyNavUrl = null;
    // A Back/Forward visit isn't the one `r` (or `p`) asked for
    this.cancelPendingReplyWait();
    if (fromHistory) this.takePendingComposer();
    const saved = fromHistory
      ? this.threadSelections.get(urlPostId)?.find((entry) => isShown(entry.element.deref()))
      : null;
    const kept = !!saved;
    this.historyRestorePostId = kept ? saved.postId : null;
    this.keepHistoryScroll = kept;
    this.threadPostId = urlPostId;
    this.startNewReplyVisit({ focus: !fromHistory });
    this.stopPinningUrlPost?.();
    if (this._index != null && this.selectedItem.length) {
      this.applyItemStyle(this.selectedItem, false);
    }
    this.initSelection();
  }

  getInitialTargetPostId() {
    const items = $(this.items).get();
    const restoreId = this.historyRestorePostId;
    const restoreItem = restoreId && items.find((item) => this.postIdForItem(item) === restoreId);
    if (this.keepHistoryScroll && window.scrollY > 0 && !this.isElementInView(restoreItem)) {
      // Back/Forward with the scroll position restored: select what's on screen, don't move
      const inView = items.filter((item) => this.isElementInView(item));
      const top = inView.find(
        (item) => item.getBoundingClientRect().top >= this.getToolbarHeight() - 2
      );
      if (top || inView[0]) return this.postIdForItem(top || inView[0]);
    }
    return restoreItem ? restoreId : this.postIdFromUrl();
  }

  isActive() {
    return window.location.pathname.match(/\/post\//);
  }

  // Mobile jump button provider (see JumpButton): moves through the top-level replies

  jumpLabel = 'Next reply';
  jumpNoun = 'Reply';

  /** The thread's top-level replies (direct replies to the URL post), in page order. */
  jumpTargets() {
    return this.jumpTargetIndexes().map((i) => this.items[i]);
  }

  /**
   * Indexes into this.items of the top-level replies. bsky.app's thread page doesn't indent
   * replies on mobile; it marks a reply to the post shown above it with a 2px thread line in
   * the item's first row, and a direct reply to the URL post has an empty spacer there. A
   * reply indented past the shallowest one (tree view) counts as nested too.
   */
  jumpTargetIndexes() {
    if (!this.items) return [];
    const items = $(this.items).get();
    const urlPostId = this.threadPostId || this.postIdFromUrl();
    // The button updates on every selection and DOM change: measure only when the items,
    // the thread or what's filtered changed since last time
    const filteredCount = items.filter(
      (item) => item.classList.contains('filtered') || item.closest('.filtered')
    ).length;
    const cache = this._jumpTargetCache;
    if (
      cache &&
      cache.items === this.items &&
      cache.length === items.length &&
      cache.urlPostId === urlPostId &&
      cache.filteredCount === filteredCount
    ) {
      return cache.indexes;
    }
    const indexes = this.measureJumpTargetIndexes(items, urlPostId);
    this._jumpTargetCache = {
      items: this.items,
      length: items.length,
      urlPostId,
      filteredCount,
      indexes,
    };
    return indexes;
  }

  measureJumpTargetIndexes(items, urlPostId) {
    const anchor = items.findIndex((item) => this.postIdForItem(item) === urlPostId);
    if (anchor < 0) return [];
    const replies = [];
    for (let i = anchor + 1; i < items.length; i++) {
      const item = items[i];
      if (!isShown(item) || item.classList.contains('filtered') || item.closest('.filtered')) {
        continue;
      }
      replies.push({ i, left: item.getBoundingClientRect().left, item });
    }
    if (!replies.length) return [];
    const minLeft = Math.min(...replies.map((r) => r.left));
    return replies
      .filter(({ item, left }) => left <= minLeft + 1 && !hasThreadLineAbove(item))
      .map(({ i }) => i);
  }

  jumpForward() {
    const current = this.index ?? -1;
    const next = this.jumpTargetIndexes().find((i) => i > current);
    if (next === undefined) return false;
    this.setIndex(next, false, true);
    return this.index === next;
  }

  jumpBack() {
    const current = this.index ?? -1;
    const prev = this.jumpTargetIndexes()
      .filter((i) => i < current)
      .pop();
    if (prev === undefined) return false;
    this.setIndex(prev, false, true);
    return this.index === prev;
  }

  jumpPosition() {
    const indexes = this.jumpTargetIndexes();
    const current = this.index ?? -1;
    return { index: indexes.filter((i) => i <= current).length, total: indexes.length };
  }

  canJumpForward() {
    const current = this.index ?? -1;
    return this.jumpTargetIndexes().some((i) => i > current);
  }

  /**
   * Post pages hide the navigator toolbar; Bluesky's sticky post header covers the top
   * instead. Jumps (scroll-margin-top) and the j/k visibility check both use this, so a
   * post a jump lands on counts as fully visible on the next press.
   */
  getToolbarHeight() {
    const header = $('div[data-testid="postThreadScreen"] > div:visible').eq(0);
    if (!header.length) return super.getToolbarHeight();
    // Room for the focus ring, as measureToolbarHeight leaves
    return pageTopHeight() + header.outerHeight() + 4;
  }

  handleInput(event) {
    // Skip processing when user is typing in an input field
    if (isUserTyping()) {
      return true; // Return true to signal callers to also skip
    }

    // Skip processing when a modal dialog is open
    if (isModalOpen()) {
      return true;
    }

    // Safety net: the items went stale (removed, or hidden under a newer screen) before a
    // load caught up; rebuild them first
    if (this.hasStaleItems(true)) {
      this.resetSelectionForNewThread();
      this._doLoadItems({ preserveSelection: true });
    }

    const item = this.selectedItem;
    const sidecarReply = this.focusedSidecarReplyKey();

    if (['o', 'Enter'].includes(event.key) && !(event.altKey || event.metaKey || event.ctrlKey)) {
      const inner = $(item).find("div[aria-label^='Post by']");
      inner.click();
    }

    const handled = super.handleInput(event);
    // j / k off a new reply in the sidecar read it, as they do on the page
    if (
      sidecarReply &&
      ['j', 'k'].includes(event.key) &&
      this.focusedSidecarReplyKey() !== sidecarReply
    ) {
      this.markSidecarReplyRead(sidecarReply);
    }
    if (handled) {
      return;
    }

    if (this.isPopupVisible || event.altKey || event.metaKey || event.ctrlKey) {
      return;
    }

    if (event.key == '>' || event.key == '<') {
      // Not n / N: bsky.app's own `n` opens its composer
      event.preventDefault();
      this.jumpToNewReply(event.key == '>' ? 1 : -1);
    } else if (event.key == 'A') {
      // Go to author's profile
      const handle = $.trim($(item).attr('data-testid').split('postThreadItem-by-')[1]);
      $(item)
        .find('div')
        .filter(
          (i, el) =>
            $.trim($(el).text()).replace(/[\u200E\u200F\u202A-\u202E]/g, '') == `@${handle}`
        )[0]
        .click();
    } else if (event.key == 'a') {
      // Show/hide author hover card by simulating mouse hover
      this.toggleAuthorHoverCard(item);
    }
  }
}

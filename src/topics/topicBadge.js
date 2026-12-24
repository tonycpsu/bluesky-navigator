// The badge that shows which trending topics a post is in, on its own line at the top of the post.
// ItemHandler decides which posts get one; this module owns its view and DOM.

import { TIMESTAMP_LINK_SELECTOR } from '../timestampAge.js';

export const TOPIC_BADGE_CLASS = 'bsky-nav-topic-badge';
// The line that holds the badge
const SLOT_CLASS = 'bsky-nav-topic-slot';
export const TOPIC_SLOT_SELECTOR = `.${SLOT_CLASS}`;
/** Every element that stands for one post. Unrolled posts are inside the item they belong to. */
const POST_SELECTOR = '.item, .unrolled-reply, .proactive-unroll-root, .sidecar-post';

const REASON_TEXT = {
  listed: 'Listed in this topic',
  thread: 'Reply in a listed thread',
  quote: 'Quotes a listed post',
  link: 'Shares a link with the topic',
  continues: 'Continues a tagged thread',
};

let clicksInstalled = false;
let currentOnOpen = null;

/**
 * What a post's badge shows.
 * @param {{topicId: string, name: string, description?: string, reason: string}[]} tags Tag[], most certain first
 * @returns {{text: string, more: string, guessed: boolean, tooltip: string, label: string}|null}
 *   null when the post has no topic
 */
export function badgeView(tags) {
  if (!tags?.length) return null;
  const [first, ...others] = tags;
  const named = tags.map((tag) => `${tag.name} (${REASON_TEXT[tag.reason]})`).join(', ');
  return {
    text: first.name,
    more: others.length > 0 ? `+${others.length}` : '',
    guessed: first.reason !== 'listed',
    tooltip: tags
      .map((tag) => [tag.name, tag.description, REASON_TEXT[tag.reason]].filter(Boolean).join('\n'))
      .join('\n\n'),
    label: `${others.length > 0 ? 'Topics' : 'Topic'}: ${named}`,
  };
}

/**
 * Whether two posts are in the same topics, for whatever reasons.
 * @param {{topicId: string}[]} a Tag[]
 * @param {{topicId: string}[]} b Tag[]
 * @returns {boolean}
 */
export function sameTopics(a, b) {
  const ids = new Set(a.map((tag) => tag.topicId));
  return ids.size === b.length && b.every((tag) => ids.has(tag.topicId));
}

function createSlot() {
  // Not a div: other parts of the script put things in a post's first one, as its counter
  const slot = document.createElement('span');
  slot.className = SLOT_CLASS;
  const badge = document.createElement('button');
  badge.type = 'button';
  badge.className = TOPIC_BADGE_CLASS;
  // Not a tab stop: there can be one on every post
  badge.tabIndex = -1;
  badge.setAttribute('aria-haspopup', 'menu');
  badge.setAttribute('aria-expanded', 'false');
  for (const part of ['name', 'more']) {
    const span = document.createElement('span');
    span.className = `${TOPIC_BADGE_CLASS}-${part}`;
    badge.append(span);
  }
  slot.append(badge);
  return slot;
}

/** Bring a badge up to date, touching nothing when its tags are the ones it shows. */
function fillBadge(badge, tags) {
  // Kept on the element, so that a copy of it (the post view's) opens the menu too
  const data = JSON.stringify(tags);
  if (badge.dataset.topicTags === data) return;
  const view = badgeView(tags);
  badge.dataset.topicTags = data;
  badge.dataset.topicReason = tags[0].reason;
  badge.classList.toggle(`${TOPIC_BADGE_CLASS}-guessed`, view.guessed);
  badge.title = view.tooltip;
  badge.setAttribute('aria-label', view.label);
  badge.querySelector(`.${TOPIC_BADGE_CLASS}-name`).textContent = view.text;
  badge.querySelector(`.${TOPIC_BADGE_CLASS}-more`).textContent = view.more;
}

/** The badge slots of a post, leaving out those of posts inside it. */
function slotsOf(postEl) {
  return [...postEl.querySelectorAll(TOPIC_SLOT_SELECTOR)].filter(
    (slot) => slot.closest(POST_SELECTOR) === postEl
  );
}

/**
 * The badge a post shows, if any.
 * @param {Element} postEl the item, unrolled post or sidecar post
 * @returns {HTMLElement|null}
 */
export function findBadge(postEl) {
  return slotsOf(postEl)[0]?.querySelector(`.${TOPIC_BADGE_CLASS}`) ?? null;
}

/**
 * The place at the top of a column.
 * @param {Element} column
 * @returns {{parent: Element, before: Element|null}}
 */
export function topOf(column) {
  const isOther = (child) => !child.classList.contains(SLOT_CLASS);
  return { parent: column, before: [...column.children].find(isOther) ?? null };
}

/**
 * Give a post the badge for its tags, or none. Safe to repeat: it leaves one badge, in its place
 * as the post is now, and changes nothing that is already right.
 * @param {Element} postEl the item, unrolled post or sidecar post
 * @param {{parent: Element, before: Element|null}|null} place where the badge's line goes: in
 *   `parent`, right before its child `before`, or last if that is null
 * @param {object[]} tags Tag[]
 */
export function placeBadge(postEl, place, tags) {
  const slots = slotsOf(postEl);
  const wanted = Boolean(place) && tags.length > 0;
  slots.slice(wanted ? 1 : 0).forEach((slot) => slot.remove());
  if (!wanted) return;
  const slot = slots[0] ?? createSlot();
  fillBadge(slot.querySelector(`.${TOPIC_BADGE_CLASS}`), tags);
  const isInPlace = slot.parentElement === place.parent && slot.nextElementSibling === place.before;
  if (!isInPlace) place.parent.insertBefore(slot, place.before);
}

/**
 * Remove every badge under `root`.
 * @param {ParentNode} root
 */
export function removeBadges(root) {
  root.querySelectorAll(TOPIC_SLOT_SELECTOR).forEach((slot) => slot.remove());
}

/**
 * Whether a change to the page is one the script makes without a post's badge being affected: a
 * badge placed, moved or removed, or a time's text rewritten.
 * @param {MutationRecord} record
 * @returns {boolean}
 */
export function isOwnMutation(record) {
  if (record.type !== 'childList') return false;
  const added = [...record.addedNodes];
  const isBadge = (node) => Boolean(node.classList?.contains(SLOT_CLASS));
  if ([...added, ...record.removedNodes].every(isBadge)) return true;
  const isText = (node) => node.nodeType === 3;
  return (
    added.length > 0 &&
    added.every(isText) &&
    Boolean(record.target.closest?.(TIMESTAMP_LINK_SELECTOR))
  );
}

function badgeFromTarget(target) {
  return typeof target?.closest === 'function' ? target.closest(`.${TOPIC_BADGE_CLASS}`) : null;
}

function onBadgeEvent(event) {
  const badge = badgeFromTarget(event.target);
  if (!badge) return;
  // Consume the whole press, so that neither bsky.app nor the script opens the post, selects it
  // or marks it read
  event.preventDefault();
  event.stopPropagation();
  if (event.type === 'click') currentOnOpen?.(JSON.parse(badge.dataset.topicTags), badge);
}

// Enter or Space on a focused badge: keep the key from the shortcut handlers but leave its
// default, so that the browser clicks the button
function onBadgeKeydown(event) {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  if (badgeFromTarget(event.target)) event.stopPropagation();
}

/**
 * Listen for badge presses in the capture phase, once per page. Later calls only replace the
 * callback.
 * @param {(tags: object[], badge: HTMLElement) => void} onOpen
 */
export function installTopicBadgeClicks(onOpen) {
  currentOnOpen = onOpen;
  if (clicksInstalled) return;
  clicksInstalled = true;
  for (const type of ['pointerdown', 'mousedown', 'click', 'auxclick']) {
    document.addEventListener(type, onBadgeEvent, true);
  }
  // On window, so it runs before the handlers' document-level capture listener
  window.addEventListener('keydown', onBadgeKeydown, true);
}

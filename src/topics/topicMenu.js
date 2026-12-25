// The menu of a topic badge: for each of the post's topics its name and description, Watch or
// Stop watching, Open topic page, and Mute topic or Unmute topic. src/popupMenu.js has its keys,
// focus and closing.

import { openPopupMenu } from '../popupMenu.js';
import { announceToScreenReader } from '../utils.js';
import { safeAppPath } from '../watch/watchedList.js';
import { muteTopic, unmuteTopic } from './muteTopic.js';
import { tagService } from './TagService.js';
import { topicService, TOPICS_CHANGED_EVENT } from './TopicService.js';
import { LIMIT_MESSAGE, TOPICS_OFF_MESSAGE } from './topicsPanel.js';
import { TRENDING_DID } from './topicTrends.js';

export const TOPIC_MENU_CLASS = 'bsky-nav-topic-menu';
const ITEM_CLASS = `${TOPIC_MENU_CLASS}-item`;

/** The open menu, if any: {popup, anchor, tags, items, notice}. */
let menu = null;
let menuSeq = 0;

/** What the open menu is placed against, if any: a badge, or a post (`#`). */
export function topicMenuAnchor() {
  return menu?.anchor ?? null;
}

/**
 * Close the topic menu, if open.
 * @param {{focus?: boolean}} [options] focus: hand the keyboard back to where it was when the
 *   menu opened
 */
export function closeTopicMenu(options) {
  menu?.popup?.close(options);
}

/**
 * What is known of a tag's topic: from the trending list, else as collected.
 * @param {{topicId: string, name: string}} tag Tag
 * @returns {object} Trend
 */
export function trendOf({ topicId, name }) {
  const trend = topicService.getTrends().find((t) => t.topicId === topicId);
  if (trend) return trend;
  const topic = tagService.topic(topicId);
  return {
    topicId,
    name: topic?.name || name,
    description: topic?.description ?? '',
    category: topic?.category ?? '',
    link: '',
  };
}

function createItem(tagName, action) {
  const item = document.createElement(tagName);
  item.className = ITEM_CLASS;
  item.setAttribute('role', 'menuitem');
  item.tabIndex = -1;
  item.dataset.topicAction = action;
  return item;
}

/** One topic's part of the menu. */
function createGroup(tag, id) {
  const trend = trendOf(tag);
  const group = document.createElement('div');
  group.className = `${TOPIC_MENU_CLASS}-topic`;
  group.setAttribute('role', 'group');
  group.setAttribute('aria-labelledby', `${id}-name`);
  group.dataset.topicId = tag.topicId;
  const name = document.createElement('div');
  name.id = `${id}-name`;
  name.className = `${TOPIC_MENU_CLASS}-name`;
  name.textContent = trend.name;
  group.append(name);
  if (trend.description) {
    const description = document.createElement('div');
    description.id = `${id}-description`;
    description.className = `${TOPIC_MENU_CLASS}-description`;
    description.textContent = trend.description;
    group.setAttribute('aria-describedby', description.id);
    group.append(description);
  }
  group.append(createItem('div', 'watch'));
  const page = createItem('a', 'page');
  page.href = safeAppPath(trend.link || `/profile/${TRENDING_DID}/feed/${tag.topicId}`);
  page.textContent = 'Open topic page';
  group.append(page, createItem('div', 'mute'));
  return group;
}

const topicIdOf = (item) => item.closest('[data-topic-id]').dataset.topicId;

/** Show for each topic whether it is watched or muted (another tab or a sync may change that). */
function syncItems() {
  for (const item of menu?.items ?? []) {
    const topicId = topicIdOf(item);
    if (item.dataset.topicAction === 'watch') {
      item.textContent = topicService.isWatched(topicId) ? 'Stop watching' : 'Watch';
    } else if (item.dataset.topicAction === 'mute') {
      item.textContent = topicService.isMuted(topicId) ? 'Unmute topic' : 'Mute topic';
    }
  }
}

function showNotice(message) {
  menu.notice.textContent = message;
  menu.popup.reposition();
}

/** Start or stop watching an item's topic. The menu stays open and shows the result. */
function toggleWatch(item) {
  const tag = menu.tags.find((t) => t.topicId === topicIdOf(item));
  const trend = trendOf(tag);
  let message = `Stopped watching ${trend.name}`;
  if (topicService.isWatched(tag.topicId)) {
    topicService.unwatch(tag.topicId);
  } else {
    const result = topicService.watch(trend);
    if (!result.ok) {
      showNotice(result.reason === 'limit' ? LIMIT_MESSAGE : TOPICS_OFF_MESSAGE);
      return;
    }
    message = `Watching ${trend.name}`;
  }
  showNotice('');
  syncItems();
  announceToScreenReader(message);
}

/**
 * Mute or unmute an item's topic. That closes the menu, as the badge or the whole post may go; if
 * the mute is refused, the menu says why.
 */
function toggleMute(item) {
  const trend = trendOf(menu.tags.find((t) => t.topicId === topicIdOf(item)));
  if (topicService.isMuted(trend.topicId)) {
    unmuteTopic(trend);
  } else {
    const result = muteTopic(trend);
    if (!result.ok) {
      showNotice(result.message);
      return;
    }
  }
  closeTopicMenu({ focus: true });
}

/**
 * Open the menu for a post's topics.
 * @param {object} options
 * @param {string} options.topicId the topic to start on
 * @param {object[]} options.tags Tag[]: the post's topics, in order
 * @param {HTMLElement} options.anchor the badge, or the post when it shows none
 */
export function openTopicMenu({ topicId, tags, anchor }) {
  if (!tags.length || !anchor.isConnected) return;
  closeTopicMenu();
  const id = `${TOPIC_MENU_CLASS}-${++menuSeq}`;
  const el = document.createElement('div');
  // The look of the script's other popup menus (.bsky-nav-menu-feedback-menu)
  el.className = `bsky-nav-menu-feedback-menu ${TOPIC_MENU_CLASS}`;
  const list = document.createElement('div');
  list.id = id;
  list.setAttribute('role', 'menu');
  list.setAttribute('aria-label', tags.length > 1 ? 'Trending topics' : 'Trending topic');
  list.append(...tags.map((tag, i) => createGroup(tag, `${id}-${i}`)));
  const notice = document.createElement('div');
  notice.className = `${TOPIC_MENU_CLASS}-notice`;
  notice.setAttribute('role', 'status');
  el.append(list, notice);
  const items = [...el.querySelectorAll(`.${ITEM_CLASS}`)];

  menu = { popup: null, anchor, tags, items, notice };
  syncItems();
  document.addEventListener(TOPICS_CHANGED_EVENT, syncItems);
  menu.popup = openPopupMenu({
    el,
    menuId: id,
    items,
    index: items.findIndex((item) => topicIdOf(item) === topicId),
    anchor,
    returnFocus: document.activeElement,
    // A badge closes its menu itself, on the click
    closeOnAnchorPress: !anchor.hasAttribute('aria-haspopup'),
    onUse: (item) => (item.dataset.topicAction === 'mute' ? toggleMute : toggleWatch)(item),
    onClose: () => {
      menu = null;
      document.removeEventListener(TOPICS_CHANGED_EVENT, syncItems);
    },
  });
}

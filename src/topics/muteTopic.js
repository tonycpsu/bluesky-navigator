// Muting a topic as the reader asks for it: the mute itself and the message with Undo.

import { announceToScreenReader } from '../utils.js';
import { showMuteToast } from './muteToast.js';
import { topicService, TOPICS_CHANGED_EVENT } from './TopicService.js';
import { MUTE_LIMIT_MESSAGE, TOPICS_OFF_MESSAGE } from './topicsPanel.js';

/**
 * Dispatched on `document` when the reader has muted or unmuted a topic in this tab, once that is
 * stored and the message shows. `detail` is `{ topicId, action: 'mute' | 'unmute' | 'undo' }`.
 * Mutes that come from another tab or a sync don't dispatch it.
 */
export const READER_MUTES_EVENT = 'bsky-nav-reader-mutes';

function tellPage(topicId, action) {
  const detail = { topicId, action };
  document.dispatchEvent(new window.CustomEvent(READER_MUTES_EVENT, { detail }));
}

/** What the message now shown, or the last one, is about: {topicId, name, toast}. */
let current = null;
let isListening = false;

/** Close the message once its topic isn't muted any more, or topics are off: Undo has no use then. */
function onTopicsChanged() {
  if (!current || (topicService.isEnabled() && topicService.isMuted(current.topicId))) return;
  current.toast.close();
  current = null;
}

/**
 * The message for a topic just muted.
 * @param {string} name
 * @param {{count?: number, collapsed?: boolean}} [posts] how many posts that hid, or collapsed; left
 *   out if none
 * @returns {string}
 */
export function mutedMessage(name, { count = 0, collapsed = false } = {}) {
  if (count === 0) return `Muted ${name}`;
  const posts = `${count} ${count === 1 ? 'post' : 'posts'}`;
  return `Muted ${name}: ${posts} ${collapsed ? 'collapsed' : 'hidden'}`;
}

/**
 * Mute a topic and show "Muted <topic>" with Undo, which screen readers read out. If another tab
 * had muted it already, there is nothing to undo, and no button. A refusal shows
 * nothing here: the caller shows `message` where the reader asked for the mute.
 * @param {object} trend Trend, or anything else with a topic's id, name, description and category
 * @param {{onUndone?: () => void, onFocusLost?: () => void}} [options] onUndone: called after Undo,
 *   whether or not it worked; onFocusLost: see `showMuteToast`
 * @returns {{ok: true} | {ok: false, reason: 'limit' | 'disabled', message: string}}
 */
export function muteTopic(trend, { onUndone, onFocusLost } = {}) {
  const { topicId, name } = trend;
  const result = topicService.mute(trend);
  if (!result.ok) {
    const message = result.reason === 'limit' ? MUTE_LIMIT_MESSAGE : TOPICS_OFF_MESSAGE;
    return { ok: false, reason: result.reason, message };
  }
  if (!isListening) {
    isListening = true;
    document.addEventListener(TOPICS_CHANGED_EVENT, onTopicsChanged);
  }
  const onUndo = () => {
    current = null;
    if (result.undo()) {
      announceToScreenReader(`Unmuted ${name}`);
      tellPage(topicId, 'undo');
    } else {
      showMuteToast({ message: `Couldn't undo: ${name} was changed in another tab` });
    }
    onUndone?.();
  };
  const toast = showMuteToast({
    message: mutedMessage(name),
    onUndo: result.isNew ? onUndo : undefined,
    onFocusLost,
    mayChange: true,
  });
  current = { topicId, name, toast };
  tellPage(topicId, 'mute');
  return { ok: true };
}

/**
 * Add to the message about a topic, if it still shows, how many posts the mute hid. For the feed,
 * once it has been filtered.
 * @param {string} topicId
 * @param {{count: number, collapsed?: boolean}} posts as for `mutedMessage`
 */
export function showMutedPosts(topicId, posts) {
  if (current?.topicId === topicId) current.toast.setMessage(mutedMessage(current.name, posts));
}

/**
 * Unmute a topic and tell screen readers.
 * @param {{topicId: string, name: string}} topic
 */
export function unmuteTopic({ topicId, name }) {
  topicService.unmute(topicId);
  announceToScreenReader(`Unmuted ${name}`);
  tellPage(topicId, 'unmute');
}

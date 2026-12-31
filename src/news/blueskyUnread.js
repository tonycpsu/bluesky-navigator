// The number of unread notifications that bsky.app shows on its own badge. Its tabs tell each other
// through a channel (its src/state/queries/notifications/unread.tsx), so that is how to hear of it and
// to change it: by itself it asks again only now and then while the badge shows, and at 30 not at all.

const CHANNEL = 'NOTIFS_BROADCAST_CHANNEL';
/** From this many on it shows "30+". */
const MAX_COUNT = 30;

/**
 * @param {object} options
 * @param {() => void} options.onAllSeen called when bsky.app, in any tab, says that nothing is unread
 * @returns {{show: (count: number) => void}} `show` sets the badge in every tab
 */
export function connectBlueskyUnread({ onAllSeen }) {
  let channel;
  try {
    channel = new window.BroadcastChannel(CHANNEL);
  } catch {
    // Without it the badge follows when bsky.app asks next
    return { show: () => {} };
  }
  channel.addEventListener('message', ({ data }) => {
    if (data?.event === '') onAllSeen();
  });
  return {
    show: (count) => {
      const event = count >= MAX_COUNT ? `${MAX_COUNT}+` : count > 0 ? String(count) : '';
      channel.postMessage({ event });
    },
  };
}

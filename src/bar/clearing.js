// "Mark all" in the notification bar: what it covers goes at once, and is saved when its message
// with Undo closes, however that happens but for Undo. If the tab goes away first, another one
// saves it (PendingClears.js).

import { SHOW_MS, showMuteToast } from '../topics/muteToast.js';
import { groupId, summarize } from './barModel.js';

/** "Cleared 5 items", counted as the bar counts them; if all were read, by their rows. */
function clearedMessage(groups) {
  const rows = groups.reduce((total, group) => total + group.rows.length, 0);
  const count = summarize(groups).count || rows;
  return `Cleared ${count} ${count === 1 ? 'item' : 'items'}`;
}

/**
 * Clear every item of some groups, with an Undo button for 10 seconds.
 * @param {object[]} groups Group[] as the panel lists them; only their rows are covered
 * @param {object} options
 * @param {object} options.watchService
 * @param {object} options.topicService
 * @param {object} options.newsService
 * @param {boolean} [options.isAll] it is everything: Bluesky is then told too that its notifications
 *   are seen
 * @param {object} options.pendingClears PendingClears
 * @param {(uris: Set<string>) => string[]} options.forgetRead takes topic posts out of those read in
 *   the bar, in every topic, and gives their rows
 * @param {(readRows: string[]) => void} options.onUndone called once they are back, with those rows
 * @returns {{save: () => void}} `save`, for when the page is being left, closes the message and
 *   saves at once, if it still shows
 */
export function clearGroups(
  groups,
  { watchService, topicService, newsService, isAll = false, pendingClears, forgetRead, onUndone }
) {
  const ofKind = (kind) => groups.filter((group) => group.kind === kind);
  const select = (kind, nameOf) =>
    new Map(ofKind(kind).map((group) => [groupId(group), new Set(group.rows.map(nameOf))]));
  const threads = select('thread', (row) => row.key);
  const topics = select('topic', (row) => row.uri);
  const trends = new Set(
    ofKind('trending').flatMap(({ rows }) => rows.map(({ trend }) => trend.topicId))
  );
  const news = groups.flatMap(({ rows }) => rows.filter((row) => row.newsId));
  // Those that are posts for the watches too, which may find them meanwhile
  const newsPosts = news.flatMap(({ uri }) => uri || []);
  const wasRead = forgetRead(new Set([...topics.values()].flatMap((uris) => [...uris])));
  const holds = [];
  if (threads.size > 0 || newsPosts.length > 0) {
    holds.push(watchService.holdDismissal(threads, newsPosts));
  }
  if (topics.size > 0) holds.push(topicService.holdSeen(topics));
  if (trends.size > 0) holds.push(topicService.holdAnnounced(trends));
  if (news.length > 0 || isAll) {
    holds.push(
      newsService.hold(
        news.map(({ newsId }) => newsId),
        { isAll }
      )
    );
  }
  const entry = pendingClears.add(Object.assign({}, ...holds.map((hold) => hold.pending)), SHOW_MS);
  let isLeaving = false;
  const toast = showMuteToast({
    message: clearedMessage(groups),
    onCountdown: entry.closesIn,
    onUndo: () => {
      if (entry.undo()) {
        holds.forEach((hold) => hold.cancel());
        onUndone(wasRead);
        return;
      }
      // This tab was held up for so long that another one has saved it: take that over
      holds.forEach((hold) => hold.commit());
      showMuteToast({ message: 'Already cleared' });
    },
    onClose: ({ undone }) => {
      if (undone) return;
      holds.forEach((hold) => hold.commit());
      if (isLeaving) entry.release();
      else entry.remove();
    },
  });
  return {
    save: () => {
      isLeaving = true;
      toast.close();
    },
  };
}

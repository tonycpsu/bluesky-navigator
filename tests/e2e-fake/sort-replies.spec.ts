/**
 * A reply bsky.app shows under the post it answers stays under it, whichever way the feed is
 * sorted. The order used to rest on numbers that hidden posts didn't get anew, so a read post
 * could land below its reply, and stayed there once it was shown again.
 */

import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';

const POSTS = 10;
const ANSWERED = [2, 4, 6, 8, 10];
const TIME = '2026-06-01T15:00:00.000Z';

// Every second feed post has a reply by another account, so each shows as a post and its reply
const world = worldBuilder()
  .withAccounts()
  .withFeed(POSTS)
  .withEdit((w, refs) => {
    for (const n of ANSWERED) {
      const uri = refs.feed[n - 1];
      const other = [...w.follows].find((did) => did !== w.posts.get(uri)!.authorDid)!;
      w.addPost({
        author: other,
        text: `An answer [to ${n}]`,
        replyTo: uri,
        createdAt: new Date(Date.parse(w.posts.get(uri)!.createdAt) + 60_000).toISOString(),
        timeline: true,
      });
    }
  });
world.build();
const rkey = (n: number) => world.refs().feed[n - 1].split('/').pop()!;

/** The feed's shown posts, in DOM order: `3` for post 3, `to 3` for the reply to it. */
const shown = (feed: FeedPage) => () =>
  feed.page.evaluate(() =>
    [...document.querySelectorAll('[data-testid^="feedItem-by-"]')]
      .filter((el) => !el.closest('.filtered'))
      .map((el) =>
        el.textContent
          ?.match(/\(post (\d+)\)|\[(to \d+)\]/)
          ?.slice(1)
          .find(Boolean)
      )
  );

const answered = (n: number) => (ANSWERED.includes(n) ? [`${n}`, `to ${n}`] : [`${n}`]);
const NUMBERS = [...Array(POSTS).keys()].map((i) => i + 1);
const NEWEST_FIRST = NUMBERS.flatMap(answered);
const OLDEST_FIRST = [...NUMBERS].reverse().flatMap(answered);

for (const reversed of [true, false]) {
  test.describe(`read posts with unread replies, ${reversed ? 'oldest' : 'newest'} first`, () => {
    test.use({
      world,
      settings: { unrollThreads: false, hoverToFocus: false },
      gmValues: {
        bluesky_state: JSON.stringify({
          seen: Object.fromEntries(ANSWERED.map((n) => [rkey(n), TIME])),
          feedHideRead: false,
          feedSortReverse: reversed,
          lastUpdated: TIME,
        }),
      },
    });

    test('are above their replies again once read posts show', async ({ page }) => {
      const feed = new FeedPage(page);
      const all = reversed ? OLDEST_FIRST : NEWEST_FIRST;
      await expect.poll(shown(feed)).toEqual(all);
      await feed.pressKey('"');
      await expect.poll(shown(feed)).not.toContain('4');
      // Sorting numbers the shown posts anew
      await feed.pressKey(':');
      await expect.poll(async () => (await shown(feed)()).includes('to 4')).toBe(true);
      await feed.pressKey(':');
      await feed.pressKey('"');
      await expect.poll(shown(feed)).toEqual(all);
    });
  });
}

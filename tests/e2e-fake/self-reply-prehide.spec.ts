/**
 * Self-replies hidden up front (src/handlers/selfReplyPrehide.js, FeedItemHandler).
 *
 * With "Unroll threads" on, a post that starts a run of its author's own replies unrolls them
 * into its item when selected, and the feed's own items for those replies are hidden then. The
 * script hides them before that, when the thread's first post is an earlier, unread item of the
 * feed: they will show in its unrolled thread anyway.
 *
 * bsky.app's Following feed puts a thread's newest reply in the same slice as its first post
 * (rows of one item group). A custom feed doesn't group by thread, so a thread's replies can
 * show as items of their own, even out of order; the fake's custom feed (withCustomFeed) serves
 * the timeline's posts in the order a test gives.
 */

import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import type { Page } from '@playwright/test';
import { test, expect, type Fake } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { ThreadPage } from '../shared/pages/ThreadPage';
import { selectedNumber } from './helpers';

const STATE_KEY = 'bluesky_state';
const rkey = (uri: string) => uri.split('/').pop()!;
const NO_HOVER = { hoverToFocus: false };
const UNROLL = { unrollThreads: true, ...NO_HOVER };

const seenIn = async (fake: Fake): Promise<Record<string, string>> => {
  const raw = (await fake.gm())[STATE_KEY] as string | undefined;
  return raw ? (JSON.parse(raw).seen ?? {}) : {};
};

const savedState = (extra: Record<string, unknown> = {}, read: string[] = []) => ({
  [STATE_KEY]: JSON.stringify({
    seen: Object.fromEntries(read.map((uri) => [rkey(uri), '2026-06-01T15:00:00.000Z'])),
    lastUpdated: '2026-06-01T15:00:00.000Z',
    ...extra,
  }),
});

/**
 * Each thread post's feed items, in DOM order: `hidden` when the script hides it, `prehidden`
 * when it is hidden up front. Keyed by the "(n/length)" the thread's texts end with.
 */
const threadRows = (page: Page, length: number) =>
  page.evaluate((length) => {
    const rows: Record<string, { hidden: boolean; prehidden: boolean }[]> = {};
    for (const el of document.querySelectorAll<HTMLElement>('[data-testid^="feedItem-by-"]')) {
      const own = el.querySelector('[data-testid="postText"]')?.textContent ?? '';
      const match = own.match(new RegExp(`\\((\\d+)/${length}\\)`));
      if (!match) continue;
      (rows[match[1]] ??= []).push({
        hidden: !!el.closest('.filtered') || el.offsetParent === null,
        prehidden: el.classList.contains('self-reply-prehidden'),
      });
    }
    return rows;
  }, length);

/** The thread posts with a shown item of their own, e.g. [1, 3]. */
const shownThreadPosts = (page: Page, length: number) => async () => {
  const rows = await threadRows(page, length);
  return Object.entries(rows)
    .filter(([, list]) => list.some((row) => !row.hidden))
    .map(([n]) => Number(n))
    .sort((a, b) => a - b);
};

/** The thread posts hidden up front. */
const prehiddenThreadPosts = (page: Page, length: number) => async () => {
  const rows = await threadRows(page, length);
  return Object.entries(rows)
    .filter(([, list]) => list.some((row) => row.prehidden))
    .map(([n]) => Number(n))
    .sort((a, b) => a - b);
};

/** The selected item's "(n/length)" thread post, or null. */
const selectedThreadPost = (page: Page, length: number) => () =>
  page.evaluate((length) => {
    const text =
      document.querySelector('.item-selection-active, .item-selection-child-focused')
        ?.textContent ?? '';
    const match = text.match(new RegExp(`\\((\\d+)/${length}\\)`));
    return match ? Number(match[1]) : null;
  }, length);

// ---------------------------------------------------------------------------------------------
// Following: the thread's newest replies are rows below its first post
// ---------------------------------------------------------------------------------------------

test.describe('Following, a thread whose replies are rows of its item', () => {
  // The thread spreads between the feed's posts; bsky.app shows it once, at its newest post's
  // place (after post 1), with the replies as rows under the first post.
  const WORLD = worldBuilder()
    .withAccounts()
    .withFeed(6)
    .withSelfThread({ length: 3, minutesAgo: [200, 135, 75] });
  test.use({ world: WORLD, settings: UNROLL });

  test('hides the replies before the thread is selected, then unrolls them', async ({
    page,
    fake,
  }) => {
    const feed = new FeedPage(page);
    const thread = new ThreadPage(page);
    await expect.poll(selectedNumber(feed)).toBe(1);
    await expect.poll(prehiddenThreadPosts(page, 3)).toEqual([2, 3]);
    expect(await shownThreadPosts(page, 3)()).toEqual([1]);
    await expect(thread.unrolledPosts).toHaveCount(0);

    // j moves straight to the thread: its replies take no place of their own
    await feed.pressKey('j');
    await expect.poll(selectedThreadPost(page, 3)).toBe(1);
    await expect(thread.unrolledPosts).toHaveCount(2);
    for (let n = 1; n <= 3; n++) {
      await expect(thread.visibleText(`(${n}/3)`)).toHaveCount(1);
    }

    // Reading the thread marks its hidden replies read too
    await feed.pressKey('j');
    await expect.poll(selectedNumber(feed)).toBe(2);
    const threadPosts = fake.refs.selfThread as string[];
    await expect
      .poll(async () => {
        const seen = await seenIn(fake);
        return threadPosts.map((uri) => !!seen[rkey(uri)]);
      })
      .toEqual([true, true, true]);
  });
});

// ---------------------------------------------------------------------------------------------
// A custom feed: the replies as items of their own
// ---------------------------------------------------------------------------------------------

/**
 * A custom feed serving feed post 1, then the thread's posts in `order` (indexes into the
 * thread), then the rest of the timeline.
 */
const customOrder = (builder: ReturnType<typeof worldBuilder>, order: number[]) => {
  const refs = () => builder.refs();
  return (entries: unknown[]) => {
    const thread = refs().selfThread as string[];
    const rest = entries.filter((entry) => !thread.includes(entry as string));
    return [rest[0], ...order.map((i) => thread[i]), ...rest.slice(1)];
  };
};

const threadWorld = (length: number, order: number[], feedPosts = 4) => {
  const builder = worldBuilder().withAccounts().withFeed(feedPosts).withSelfThread({ length });
  return builder.withCustomFeed({ order: customOrder(builder, order) });
};

test.describe('a custom feed showing each reply as an item', () => {
  // bsky.app: post 1, then the thread's first post, then each reply on its own
  const WORLD = threadWorld(3, [0, 1, 2]);

  test.describe('unroll threads on', () => {
    test.use({ world: WORLD, settings: UNROLL });

    test('hides the replies before the thread is selected', async ({ page, fake }) => {
      const feed = new FeedPage(page);
      const thread = new ThreadPage(page);
      // Each reply is an item of its own here
      await expect.poll(async () => Object.keys(await threadRows(page, 3)).length).toBe(3);
      await expect.poll(prehiddenThreadPosts(page, 3)).toEqual([2, 3]);
      expect(await shownThreadPosts(page, 3)()).toEqual([1]);
      await expect(thread.unrolledPosts).toHaveCount(0);

      await feed.pressKey('j');
      await expect.poll(selectedThreadPost(page, 3)).toBe(1);
      await expect(thread.unrolledPosts).toHaveCount(2);
      for (let n = 1; n <= 3; n++) {
        await expect(thread.visibleText(`(${n}/3)`)).toHaveCount(1);
      }
      // The next j leaves the thread for the post after it, not for a hidden reply
      await feed.pressKey('j');
      await expect.poll(selectedNumber(feed)).toBe(2);
      const threadPosts = fake.refs.selfThread as string[];
      await expect
        .poll(async () => {
          const seen = await seenIn(fake);
          return threadPosts.map((uri) => !!seen[rkey(uri)]);
        })
        .toEqual([true, true, true]);
    });
  });

  test.describe('the thread start filtered out later', () => {
    test.use({ world: WORLD, settings: UNROLL });

    // A filter that hides the thread's first post (only it mentions the reading room): its
    // unroll won't happen, so the replies show again
    test('the replies show again', async ({ page }) => {
      const feed = new FeedPage(page);
      await expect.poll(prehiddenThreadPosts(page, 3)).toEqual([2, 3]);
      await feed.pressKey('/');
      await expect(page.locator('#bsky-navigator-search')).toBeFocused();
      await page.keyboard.type('!reading');
      await page.keyboard.press('Enter');
      await expect.poll(shownThreadPosts(page, 3)).toEqual([2, 3]);
      expect(await prehiddenThreadPosts(page, 3)()).toEqual([]);
    });
  });

  test.describe('the thread already read', () => {
    test.use({
      world: WORLD,
      settings: UNROLL,
      gmValues: savedState({}, [WORLD.refs().selfThread[0]]),
    });

    // Replies to a read thread are new: they stay
    test('the replies stay', async ({ page }) => {
      await expect.poll(async () => Object.keys(await threadRows(page, 3)).length).toBe(3);
      // Give the lookup time to run: nothing is hidden after it either
      await page.waitForTimeout(1000);
      expect(await prehiddenThreadPosts(page, 3)()).toEqual([]);
      expect(await shownThreadPosts(page, 3)()).toEqual([1, 2, 3]);
    });
  });

  test.describe('unroll threads off', () => {
    test.use({ world: WORLD, settings: { unrollThreads: false, ...NO_HOVER } });

    test('the replies stay', async ({ page }) => {
      await expect.poll(async () => Object.keys(await threadRows(page, 3)).length).toBe(3);
      await page.waitForTimeout(1000);
      expect(await prehiddenThreadPosts(page, 3)()).toEqual([]);
      expect(await shownThreadPosts(page, 3)()).toEqual([1, 2, 3]);
    });
  });

  test.describe('oldest first', () => {
    // Reversed, the replies come before the thread's first post. The reader hasn't reached
    // it yet, so they are hidden: its unroll shows them, in order, when the reader gets there.
    test.use({ world: WORLD, settings: UNROLL, gmValues: savedState({ feedSortReverse: true }) });

    test('hides the replies ahead of the first post, which then unrolls them', async ({
      page,
      fake,
    }) => {
      const feed = new FeedPage(page);
      const thread = new ThreadPage(page);
      // Oldest first: posts 4, 3, 2, the thread's replies 3 and 2, its first post, post 1
      await expect.poll(selectedNumber(feed)).toBe(4);
      await expect.poll(async () => Object.keys(await threadRows(page, 3)).length).toBe(3);
      await expect.poll(prehiddenThreadPosts(page, 3)).toEqual([2, 3]);
      expect(await shownThreadPosts(page, 3)()).toEqual([1]);
      await expect(thread.unrolledPosts).toHaveCount(0);

      await feed.pressKey('j');
      await expect.poll(selectedNumber(feed)).toBe(3);
      await feed.pressKey('j');
      await expect.poll(selectedNumber(feed)).toBe(2);
      // The next j skips the hidden replies for the thread's first post
      await feed.pressKey('j');
      await expect.poll(selectedThreadPost(page, 3)).toBe(1);
      await expect(thread.unrolledPosts).toHaveCount(2);
      const text = (await thread.unrolledItem.textContent()) ?? '';
      const positions = [1, 2, 3].map((n) => text.indexOf(`(${n}/3)`));
      expect(positions.every((p) => p >= 0)).toBe(true);
      expect(positions).toEqual([...positions].sort((a, b) => a - b));
      for (let n = 1; n <= 3; n++) {
        await expect(thread.visibleText(`(${n}/3)`)).toHaveCount(1);
      }

      await feed.pressKey('j');
      await expect.poll(selectedNumber(feed)).toBe(1);
      const threadPosts = fake.refs.selfThread as string[];
      await expect
        .poll(async () => {
          const seen = await seenIn(fake);
          return threadPosts.map((uri) => !!seen[rkey(uri)]);
        })
        .toEqual([true, true, true]);
    });
  });

  test.describe('oldest first, the reader already past the thread', () => {
    // The feed opens on post 1, after the thread's first post: the reader has passed it, so
    // the replies (before it) stay
    test.use({
      world: WORLD,
      settings: UNROLL,
      gmValues: savedState({
        feedSortReverse: true,
        focusedPostId: rkey(WORLD.refs().feed[0]),
      }),
    });

    test('the replies stay', async ({ page }) => {
      const feed = new FeedPage(page);
      await expect.poll(selectedNumber(feed)).toBe(1);
      await expect.poll(async () => Object.keys(await threadRows(page, 3)).length).toBe(3);
      await page.waitForTimeout(1000);
      expect(await prehiddenThreadPosts(page, 3)()).toEqual([]);
      expect(await shownThreadPosts(page, 3)()).toEqual([1, 2, 3]);
    });
  });
});

test.describe('a custom feed showing the replies out of order', () => {
  // Thread posts 1, 4, 2 in that order, (3) left out: bsky.app shows post 1, then 4 with its
  // parent 3 as a row above it, then 2 alone, after the later replies
  const WORLD = threadWorld(4, [0, 3, 1]);
  test.use({ world: WORLD, settings: UNROLL });

  test('hides every reply, and the unroll shows them in order', async ({ page }) => {
    const feed = new FeedPage(page);
    const thread = new ThreadPage(page);
    await expect.poll(async () => Object.keys(await threadRows(page, 4)).length).toBe(4);
    await expect.poll(prehiddenThreadPosts(page, 4)).toEqual([2, 3, 4]);
    expect(await shownThreadPosts(page, 4)()).toEqual([1]);

    await feed.pressKey('j');
    await expect.poll(selectedThreadPost(page, 4)).toBe(1);
    await expect(thread.unrolledPosts).toHaveCount(3);
    const text = (await thread.unrolledItem.textContent()) ?? '';
    const positions = [1, 2, 3, 4].map((n) => text.indexOf(`(${n}/4)`));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    await feed.pressKey('j');
    await expect.poll(selectedNumber(feed)).toBe(2);
  });
});

test.describe('a reply loaded with U after the thread', () => {
  // The custom feed's first page (30 posts) has the thread's first post; the replies come on
  // the next page, which U loads
  const builder = worldBuilder().withAccounts().withFeed(32).withSelfThread({ length: 3 });
  const WORLD = builder.withCustomFeed({
    order: (entries: unknown[]) => {
      const thread = builder.refs().selfThread as string[];
      const rest = entries.filter((entry) => !thread.includes(entry as string));
      return [rest[0], thread[0], ...rest.slice(1), thread[1], thread[2]];
    },
  });
  test.use({ world: WORLD, settings: { ...UNROLL, disableLoadMoreOnScroll: true } });

  test('is hidden once loaded', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect.poll(async () => Object.keys(await threadRows(page, 3))).toEqual(['1']);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const w = window as unknown as Record<string, (() => unknown) | undefined>;
          return !!(w.__bskyNavGetLoadMoreCallback?.() && w.__bskyNavGetLoadMoreSentinel?.());
        })
      )
      .toBe(true);
    await feed.pressKey('Shift+U');
    await expect.poll(async () => Object.keys(await threadRows(page, 3)).length).toBe(3);
    await expect.poll(prehiddenThreadPosts(page, 3)).toEqual([2, 3]);
    expect(await shownThreadPosts(page, 3)()).toEqual([1]);
  });
});

/**
 * Read marks and hide-read against the fake Bluesky. The script keeps read marks in the GM value
 * `bluesky_state` (JSON, `seen: {postRkey: ISO time}`), which the stand-in store exposes through
 * `fake.gm()`; tests seed it through the `gmValues` option in the same format.
 */

import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect, type Fake } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber, visiblePosts } from './helpers';

const STATE_KEY = 'bluesky_state';

/** The post's record key: what the script uses as its id in `seen`. */
const rkey = (uri: string) => uri.split('/').pop()!;

const seenIn = async (fake: Fake): Promise<Record<string, string>> => {
  const raw = (await fake.gm())[STATE_KEY] as string | undefined;
  return raw ? (JSON.parse(raw).seen ?? {}) : {};
};

/** The saved state with the given posts read, as the script writes it. */
const stateWithRead = (uris: string[], extra: Record<string, unknown> = {}) => ({
  [STATE_KEY]: JSON.stringify({
    ...extra,
    seen: Object.fromEntries(uris.map((uri) => [rkey(uri), '2026-06-01T15:00:00.000Z'])),
    lastUpdated: '2026-06-01T15:00:00.000Z',
  }),
});

test.describe('read marks', () => {
  test.use({ world: worldBuilder().withAccounts().withFeed(5) });

  test('moving past a post marks it read, in the page and in the GM values', async ({
    page,
    fake,
  }) => {
    const feed = new FeedPage(page);
    const selected = selectedNumber(feed);
    await expect.poll(selected).toBe(1);
    expect(await seenIn(fake)).toEqual({});

    await feed.pressKey('j');
    await expect.poll(selected).toBe(2);
    await expect(feed.readPosts).toHaveCount(1);
    await expect(feed.feedItems.nth(0)).toHaveClass(/item-read/);
    await expect(feed.feedItems.nth(1)).not.toHaveClass(/item-read/);

    await feed.pressKey('j');
    await expect.poll(selected).toBe(3);
    await expect(feed.readPosts).toHaveCount(2);

    // The script writes its state shortly after (stateSaveTimeout).
    await expect
      .poll(async () => Object.keys(await seenIn(fake)).sort())
      .toEqual([rkey(fake.refs.feed[0]), rkey(fake.refs.feed[1])].sort());
    const seen = await seenIn(fake);
    expect(Date.parse(seen[rkey(fake.refs.feed[0])])).not.toBeNaN();
  });
});

test.describe('jumping', () => {
  test.use({ world: worldBuilder().withAccounts().withFeed(8) });

  test('Home, End and PageDown do not mark posts read', async ({ page, fake }) => {
    const feed = new FeedPage(page);
    await expect.poll(selectedNumber(feed)).toBe(1);
    for (const key of ['End', 'Home', 'PageDown', 'PageUp']) {
      await feed.pressKey(key);
    }
    await expect(feed.readPosts).toHaveCount(0);
    // Give the script's delayed save time to run: nothing should have been written.
    await page.waitForTimeout(1500);
    expect(await seenIn(fake)).toEqual({});
  });
});

test.describe('hide read', () => {
  test.describe('with posts 1 and 2 already read', () => {
    test.use({
      world: worldBuilder().withAccounts().withFeed(5),
      gmValues: stateWithRead(worldBuilder().withAccounts().withFeed(5).refs().feed.slice(0, 2)),
    });

    test('seeded read marks show as read, and " hides them and selects post 3', async ({
      page,
    }) => {
      const feed = new FeedPage(page);
      const selected = selectedNumber(feed);
      await expect(feed.feedItems).toHaveCount(5);
      await expect(feed.readPosts).toHaveCount(2);
      await expect.poll(visiblePosts(feed)).toEqual([1, 2, 3, 4, 5]);

      await feed.pressKey('Shift+"');
      await expect.poll(visiblePosts(feed)).toEqual([3, 4, 5]);
      await expect.poll(selected).toBe(3);

      // Toggling it off brings them back.
      await feed.pressKey('Shift+"');
      await expect.poll(visiblePosts(feed)).toEqual([1, 2, 3, 4, 5]);
    });
  });

  test.describe('with hide-read already on at load and post 1 read', () => {
    // The original failure: the first feed item is hidden before the page is ready.
    test.use({
      world: worldBuilder().withAccounts().withFeed(5),
      gmValues: stateWithRead(worldBuilder().withAccounts().withFeed(5).refs().feed.slice(0, 2), {
        feedHideRead: true,
      }),
    });

    test('the page starts with posts 1 and 2 hidden and post 3 selected', async ({ page }) => {
      const feed = new FeedPage(page);
      await expect.poll(visiblePosts(feed)).toEqual([3, 4, 5]);
      await expect.poll(selectedNumber(feed)).toBe(3);
    });
  });

  test.describe('with every post read', () => {
    test.use({
      world: worldBuilder().withAccounts().withFeed(3),
      gmValues: stateWithRead(worldBuilder().withAccounts().withFeed(3).refs().feed),
    });

    test('" leaves nothing to show, and the keys do nothing harmful', async ({ page, fake }) => {
      const feed = new FeedPage(page);
      await expect(feed.feedItems).toHaveCount(3);
      await feed.pressKey('Shift+"');
      await expect.poll(visiblePosts(feed)).toEqual([]);
      await expect(page.locator('.feed-map-empty')).toBeVisible();

      for (const key of ['j', 'k', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp']) {
        await feed.pressKey(key);
      }
      await expect.poll(visiblePosts(feed)).toEqual([]);
      // The page is still alive (no page errors, checked by the fixture) and the toggle works.
      await feed.pressKey('Shift+"');
      await expect.poll(visiblePosts(feed)).toEqual([1, 2, 3]);
      expect(fake.problems()).toEqual([]);
    });
  });
});

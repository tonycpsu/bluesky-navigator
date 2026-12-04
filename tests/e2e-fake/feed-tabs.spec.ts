/**
 * Feed tabs, refreshing and loading newer posts against the fake Bluesky.
 *
 * The fake has one pinned feed (Following; tools/fake-bluesky/fake/xrpc.mjs preferences), so
 * bsky.app shows a single feed tab: the digit keys can only be checked against that one.
 * Switching to a second feed needs custom feeds (feed generators) in the fake, which it doesn't
 * have.
 */

import { FAKE_NOW, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber, visiblePosts } from './helpers';

const POSTS = 5;
const ORDER = [...Array(POSTS).keys()].map((i) => i + 1);

test.use({ world: worldBuilder().withAccounts().withFeed(POSTS) });

test.describe('tab switching', () => {
  // With one pinned feed, the second item in bsky.app's tab bar is its link to /feeds (feed
  // discovery), so 2 would leave the timeline for a page the fake doesn't serve.
  test('1 clicks the Following tab and the timeline stays', async ({ page }) => {
    const feed = new FeedPage(page);
    const tab = page.locator('[role="tablist"] [role="tab"]').filter({ hasText: 'Following' });
    await expect(tab.first()).toBeVisible();
    await expect.poll(selectedNumber(feed)).toBe(1);
    await feed.pressKey('j');
    await expect.poll(selectedNumber(feed)).toBe(2);

    await feed.pressKey('1');
    await expect.poll(visiblePosts(feed)).toEqual(ORDER);
    expect(new URL(page.url()).pathname).toBe('/');
    await expect(feed.selectedPost).toHaveCount(1);
  });
});

test.describe('feed refresh', () => {
  // A reload with no target post selects the top again (ItemHandler._doLoadItems).
  test(', reloads the feed items and selects the top post again', async ({ page }) => {
    const feed = new FeedPage(page);
    const selected = selectedNumber(feed);
    await expect.poll(selected).toBe(1);
    await feed.pressKey('j');
    await feed.pressKey('j');
    await expect.poll(selected).toBe(3);
    await feed.pressKey(',');
    await expect.poll(visiblePosts(feed)).toEqual(ORDER);
    await expect.poll(selected).toBe(1);
    // The read marks survive the reload.
    await expect(feed.feedItems.nth(1)).toHaveClass(/item-read/);
  });

  test.describe('loading newer posts', () => {
    const LONG = 12;
    test.use({ world: worldBuilder().withAccounts().withFeed(LONG) });

    // bsky.app shows its "Load new posts" button once the feed is scrolled down (under the fake
    // it doesn't poll for newer posts, so the button is there for the scroll, not a new post);
    // u clicks it, bsky.app refetches the timeline, and the script reloads its items.
    test('u loads a post newer than the feed', async ({ page, fake }) => {
      const feed = new FeedPage(page);
      const order = [...Array(LONG).keys()].map((i) => i + 1);
      await expect.poll(visiblePosts(feed)).toEqual(order);

      const author = fake.world.posts.get(fake.refs.feed[0])!.authorDid;
      fake.world.addPost({
        author,
        createdAt: new Date(Date.parse(FAKE_NOW) + 60_000).toISOString(),
        text: 'Fresh off the press. (post 0)',
      });
      // Not a no-op: the test fails without this clock jump (the new post never surfaces).
      await page.clock.fastForward(120_000);
      await feed.pressKey('End');
      await expect.poll(selectedNumber(feed)).toBe(LONG);
      await expect(page.locator("button[aria-label^='Load new']").first()).toBeAttached();

      await feed.pressKey('u');
      await expect.poll(visiblePosts(feed)).toEqual([0, ...order]);
    });
  });
});

/**
 * Keyboard navigation against the fake Bluesky: which post each key selects, asserted by the
 * post's own text ("(post N)", from the world builder), not just "the selection changed".
 */

import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';

const POSTS = 12;

test.use({ world: worldBuilder().withAccounts().withFeed(POSTS) });

test.describe('post navigation', () => {
  let feed: FeedPage;
  let selected: () => Promise<number | null>;

  test.beforeEach(async ({ page, fake }) => {
    feed = new FeedPage(page);
    selected = selectedNumber(feed);
    await expect(feed.feedItems).toHaveCount(POSTS);
    await expect.poll(selected).toBe(1);
    expect(fake.refs.feed).toHaveLength(POSTS);
  });

  test('j moves down one post at a time and k moves back up', async () => {
    await feed.pressKey('j');
    await expect.poll(selected).toBe(2);
    await feed.pressKey('j');
    await expect.poll(selected).toBe(3);
    await feed.pressKey('k');
    await expect.poll(selected).toBe(2);
    await feed.pressKey('k');
    await expect.poll(selected).toBe(1);
  });

  test('ArrowDown and ArrowUp move between posts that fit the viewport', async () => {
    await feed.pressKey('j');
    await expect.poll(selected).toBe(2);
    await feed.pressKey('ArrowDown');
    await expect.poll(selected).toBe(3);
    await feed.pressKey('ArrowUp');
    await expect.poll(selected).toBe(2);
  });

  test('Home and End jump to the first and last post', async () => {
    await feed.pressKey('End');
    await expect.poll(selected).toBe(POSTS);
    await feed.pressKey('Home');
    await expect.poll(selected).toBe(1);
  });

  test('gg and G jump to the first and last post', async () => {
    await feed.pressKey('Shift+G');
    await expect.poll(selected).toBe(POSTS);
    await feed.pressKey('g');
    await feed.pressKey('g');
    await expect.poll(selected).toBe(1);
  });

  test('PageDown moves forward a page of posts and PageUp moves back', async () => {
    await feed.pressKey('PageDown');
    await expect.poll(selected).toBeGreaterThan(1);
    const afterDown = (await selected())!;
    expect(afterDown).toBeLessThan(POSTS);
    await feed.pressKey('PageUp');
    await expect.poll(selected).toBeLessThan(afterDown);
  });

  test('PageDown from the last post stays on it', async () => {
    await feed.pressKey('End');
    await expect.poll(selected).toBe(POSTS);
    await feed.pressKey('PageDown');
    await expect.poll(selected).toBe(POSTS);
  });
});

// The script's list of posts can hold a post that is no longer on the page: one hidden after
// the list was built (the text-filter enforcement interval and a proactive unroll's duplicates
// add .filtered without rebuilding it) or one whose node bsky.app removed (the item observer
// only reloads on posts added outside a row). ArrowDown used to select it: its box is all zero,
// so the jump scrolled the page up, and every press after that scrolled up again (the post
// "above the viewport") without ever moving on.
test.describe('post navigation past a post no longer on the page', () => {
  let feed: FeedPage;
  let selected: () => Promise<number | null>;
  const scrollY = () => feed.page.evaluate(() => window.scrollY);
  /** Resolves once the page has stopped scrolling (scrollY unchanged for a few frames). */
  const scrollSettled = () =>
    feed.page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          let last = window.scrollY;
          let still = 0;
          const tick = () => {
            still = window.scrollY === last ? still + 1 : 0;
            last = window.scrollY;
            if (still >= 5) resolve();
            else requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        })
    );
  /**
   * Press `key`, wait for post `n` to be selected and for any scroll the move started (or a
   * reload the change set off) to finish. A press while the selected post is still sliding
   * into view is spent bringing it fully into view instead of moving on, by design.
   */
  const step = async (key: string, n: number) => {
    await feed.pressKey(key);
    await expect.poll(selected).toBe(n);
    await scrollSettled();
  };

  test.beforeEach(async ({ page }) => {
    feed = new FeedPage(page);
    selected = selectedNumber(feed);
    await expect(feed.feedItems).toHaveCount(POSTS);
    await expect.poll(selected).toBe(1);
    for (let n = 2; n <= 5; n++) await step('ArrowDown', n);
  });

  const gone = {
    hidden: (item: Element) => {
      item.classList.add('filtered');
      item.closest('.thread')?.classList.add('filtered');
    },
    removed: (item: Element) => item.remove(),
  };

  for (const [how, makeGone] of Object.entries(gone)) {
    test(`ArrowDown and ArrowUp step over a post ${how} after the list was built`, async () => {
      await feed.page.evaluate(`(${makeGone.toString()})(
        [...document.querySelectorAll('[data-testid^="feedItem-by-"]')].find((el) =>
          el.textContent.includes('(post 6)'))
      )`);
      const before = await scrollY();
      await step('ArrowDown', 7);
      // The bug scrolled the page up. Post 7 is usually already in view here, so ArrowDown
      // needn't scroll at all (a reload the change sets off sometimes aligns it to the top):
      // assert only that the page didn't move up and post 7 is on screen.
      expect(await scrollY()).toBeGreaterThanOrEqual(before);
      await expect(feed.page.locator('.item-selection-active')).toBeInViewport();
      await step('ArrowDown', 8);
      await step('ArrowUp', 7);
      await step('ArrowUp', 5);
    });
  }
});

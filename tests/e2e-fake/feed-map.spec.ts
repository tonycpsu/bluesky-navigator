/**
 * The feed map (the position indicator with one segment per post) against the fake Bluesky: a
 * segment for each post of a known ten-post world, and the current segment following the
 * selection.
 */

import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { FeedMapPage } from '../shared/pages/FeedMapPage';
import { selectedNumber } from './helpers';

const POSTS = 10;

test.use({ world: worldBuilder().withAccounts().withFeed(POSTS) });

const MAP = '#feed-map-position-indicator';

/** The index of the current segment among the main map's segments, or -1. */
const currentSegmentIndex = (feed: FeedPage) => () =>
  feed.page.evaluate(
    (map) =>
      [...document.querySelectorAll(`${map} .feed-map-segment`)].findIndex((el) =>
        el.classList.contains('feed-map-segment-current')
      ),
    MAP
  );

test.describe('feed map', () => {
  test('renders one segment per post', async ({ page }) => {
    const feed = new FeedPage(page);
    const map = new FeedMapPage(page);
    await map.waitForVisible();
    await expect(feed.feedItems).toHaveCount(POSTS);
    await expect(page.locator(`${MAP} .feed-map-segment`)).toHaveCount(POSTS);
  });

  test('highlights the segment of the selected post', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect.poll(selectedNumber(feed)).toBe(1);
    await expect(page.locator(`${MAP} .feed-map-segment-current`)).toHaveCount(1);
    await expect.poll(currentSegmentIndex(feed)).toBe(0);
  });

  test('the current segment follows the selection', async ({ page }) => {
    const feed = new FeedPage(page);
    const selected = selectedNumber(feed);
    const current = currentSegmentIndex(feed);
    await expect.poll(current).toBe(0);
    for (let n = 2; n <= 6; n++) {
      await feed.pressKey('j');
      await expect.poll(selected).toBe(n);
    }
    await expect.poll(current).toBe(5);
    await feed.pressKey('End');
    await expect.poll(current).toBe(POSTS - 1);
    await feed.pressKey('Home');
    await expect.poll(current).toBe(0);
  });
});

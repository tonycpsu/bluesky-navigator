/**
 * The loading state on page load (showLoadingIndicator, on by default): no post is shown before
 * the script has filtered and sorted the feed. bsky.app renders the posts after the script has
 * started, so a post the script hides (here: read posts with hide-read on) must never be on
 * screen, not even for a frame.
 */

import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber, visiblePosts } from './helpers';

const WORLD = worldBuilder().withAccounts().withFeed(5);
const rkey = (uri: string) => uri.split('/').pop()!;

/**
 * Records, in every animation frame and on every DOM change, the numbers of the feed posts a
 * user could see: no loading indicator over the page, and the post neither hidden nor at
 * opacity 0. Collected in window.__shownPosts.
 */
const RECORD_SHOWN_POSTS = `
(() => {
  const shown = (window.__shownPosts = new Set());
  const record = () => {
    if (!document.body || document.getElementById('feedLoadingIndicator')) return;
    for (const el of document.querySelectorAll('[data-testid^="feedItem-by-"]')) {
      if (el.closest('.filtered') || el.offsetParent === null) continue;
      if (getComputedStyle(el).opacity === '0') continue;
      const n = (el.textContent || '').match(/[(]post (\\d+)[)]/);
      if (n) shown.add(Number(n[1]));
    }
  };
  const frame = () => { record(); requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
  new MutationObserver(record).observe(document, {
    subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style'],
  });
})();
`;

test.describe('with hide-read on and posts 1 and 2 read', () => {
  test.use({
    world: WORLD,
    gmValues: {
      bluesky_state: JSON.stringify({
        feedHideRead: true,
        seen: Object.fromEntries(
          WORLD.refs()
            .feed.slice(0, 2)
            .map((uri: string) => [rkey(uri), '2026-06-01T15:00:00.000Z'])
        ),
        lastUpdated: '2026-06-01T15:00:00.000Z',
      }),
    },
  });

  // The first load ran before bsky.app had rendered any posts and revealed the feed anyway, so
  // the posts showed unfiltered until the next load hid the read ones.
  test('the read posts are never shown while the page loads', async ({ page }) => {
    const feed = new FeedPage(page);
    await page.addInitScript({ content: RECORD_SHOWN_POSTS });
    await page.reload();
    await expect.poll(visiblePosts(feed)).toEqual([3, 4, 5]);
    await expect(page.locator('#feedLoadingIndicator')).toHaveCount(0);
    const shown = await page.evaluate(() =>
      [...(window as unknown as { __shownPosts: Set<number> }).__shownPosts].sort()
    );
    expect(shown).toEqual([3, 4, 5]);
  });
});

/**
 * Records, in every animation frame and on every DOM change, each feed post that was shown and
 * later went to opacity 0 (window.__droppedPosts), and whether the feed left its ready state
 * after it was first ready (window.__reloaded), i.e. a later load ran.
 */
const RECORD_DROPPED_POSTS = `
(() => {
  const shown = new Set();
  const dropped = (window.__droppedPosts = new Set());
  let ready = false;
  window.__reloaded = false;
  const record = () => {
    if (!document.body) return;
    const isReady = document.body.classList.contains('bsky-nav-feed-ready');
    if (ready && !isReady) window.__reloaded = true;
    ready = ready || isReady;
    if (!ready) return;
    for (const el of document.querySelectorAll('[data-testid^="feedItem-by-"]')) {
      if (el.closest('.filtered') || el.offsetParent === null) continue;
      const n = Number(((el.textContent || '').match(/[(]post (\\d+)[)]/) || [])[1]);
      if (!n) continue;
      if (getComputedStyle(el).opacity === '0') {
        if (shown.has(n)) dropped.add(n);
      } else {
        shown.add(n);
      }
    }
  };
  const frame = () => { record(); requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
  new MutationObserver(record).observe(document, {
    subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style'],
  });
})();
`;

test.describe('with the loading indicator off, hide-read on and posts 1 and 2 read', () => {
  test.use({
    world: WORLD,
    settings: { showLoadingIndicator: false },
    gmValues: {
      bluesky_state: JSON.stringify({
        feedHideRead: true,
        seen: Object.fromEntries(
          WORLD.refs()
            .feed.slice(0, 2)
            .map((uri: string) => [rkey(uri), '2026-06-01T15:00:00.000Z'])
        ),
        lastUpdated: '2026-06-01T15:00:00.000Z',
      }),
    },
  });

  // The setting turned off the spinner and, with it, the hiding of unprocessed posts: they
  // showed unfiltered and unsorted until the first load.
  test('the read posts are still never shown while the page loads', async ({ page }) => {
    const feed = new FeedPage(page);
    await page.addInitScript({ content: RECORD_SHOWN_POSTS });
    await page.reload();
    await expect.poll(visiblePosts(feed)).toEqual([3, 4, 5]);
    await expect(page.locator('#feedLoadingIndicator')).toHaveCount(0);
    const shown = await page.evaluate(() =>
      [...(window as unknown as { __shownPosts: Set<number> }).__shownPosts].sort()
    );
    expect(shown).toEqual([3, 4, 5]);
  });
});

test.describe('loading older posts', () => {
  test.use({ world: WORLD });

  // Loading older posts hid the whole feed (the loading state's CSS hides every post) until the
  // next load finished: up to the 3 s fallback when no older posts came.
  test('the posts already shown stay shown while older posts load', async ({ page }) => {
    const feed = new FeedPage(page);
    await page.addInitScript({ content: RECORD_DROPPED_POSTS });
    await page.reload();
    await expect.poll(visiblePosts(feed)).toEqual([1, 2, 3, 4, 5]);
    await expect(page.locator('body.bsky-nav-feed-ready')).toBeAttached();
    await expect.poll(selectedNumber(feed)).toBe(1);
    // U needs bsky.app's load-more observer, which the script captures (main.js)
    await expect
      .poll(() =>
        page.evaluate(() => {
          const w = window as unknown as Record<string, (() => unknown) | undefined>;
          return !!(w.__bskyNavGetLoadMoreCallback?.() && w.__bskyNavGetLoadMoreSentinel?.());
        })
      )
      .toBe(true);
    await feed.pressKey('Shift+U');
    // A later load ran (the load-older one), and every load since has finished.
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __reloaded: boolean }).__reloaded))
      .toBe(true);
    await expect(page.locator('body.bsky-nav-feed-ready')).toBeAttached({ timeout: 10_000 });
    const dropped = await page.evaluate(() =>
      [...(window as unknown as { __droppedPosts: Set<number> }).__droppedPosts].sort()
    );
    expect(dropped).toEqual([]);
  });
});

for (const { betaChannel, virtualized, name } of [
  { betaChannel: false, virtualized: false, name: 'stable channel' },
  { betaChannel: true, virtualized: false, name: 'beta channel' },
  // The script turns bsky.app's virtualized list off; this runs U with it on all the same
  { betaChannel: true, virtualized: true, name: 'beta channel, virtualized list allowed' },
]) {
  test.describe(`U past a page of read posts, ${name}`, () => {
    // bsky.app's first timeline page (30) all read and hidden; U loads the next page.
    const PAGES = worldBuilder().withAccounts().withFeed(45);
    const FIRST_PAGE = [...Array(30).keys()].map((i) => i + 1);
    const NEXT_PAGE = [...Array(15).keys()].map((i) => i + 31);
    test.use({
      world: PAGES,
      betaChannel,
      // Only U loads more: bsky.app's own infinite scroll would fetch the page by itself
      settings: { disableLoadMoreOnScroll: true, allowBskyListVirtualization: virtualized },
      gmValues: {
        bluesky_state: JSON.stringify({
          feedHideRead: true,
          seen: Object.fromEntries(
            FIRST_PAGE.map((n) => [rkey(PAGES.refs().feed[n - 1]), '2026-06-01T15:00:00.000Z'])
          ),
          lastUpdated: '2026-06-01T15:00:00.000Z',
        }),
      },
    });

    // With its virtualized list (beta channel) bsky.app renders only the rows near the viewport,
    // measuring each to know which; a row the script hid with display:none couldn't be measured
    // and kept its estimated height, so the next page landed below the rendered rows and never
    // showed. The script now turns that list off, and hides rows so they can be measured.
    test('the next page shows', async ({ page }) => {
      const feed = new FeedPage(page);
      await expect(page.locator('#messageContainer')).toContainText('No more unread posts');
      await expect
        .poll(() =>
          page.evaluate(() => {
            const w = window as unknown as Record<string, (() => unknown) | undefined>;
            return !!(w.__bskyNavGetLoadMoreCallback?.() && w.__bskyNavGetLoadMoreSentinel?.());
          })
        )
        .toBe(true);
      await feed.pressKey('Shift+U');
      await expect.poll(visiblePosts(feed)).toEqual(NEXT_PAGE);
    });
  });
}

/** Fire bsky.app's own load-more observer callback, as its infinite scroll does. */
const bskyLoadMore = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as Record<string, (() => unknown) | undefined>;
    const callback = w.__bskyNavGetLoadMoreCallback?.() as (entries: unknown[]) => void;
    const sentinel = w.__bskyNavGetLoadMoreSentinel?.() as Element;
    const rect = sentinel.getBoundingClientRect();
    callback([
      {
        time: performance.now(),
        target: sentinel,
        isIntersecting: true,
        intersectionRatio: 1,
        boundingClientRect: rect,
        intersectionRect: rect,
        rootBounds: document.documentElement.getBoundingClientRect(),
      },
    ]);
  });

test.describe('posts bsky.app appends on its own', () => {
  // More than bsky.app's first timeline page (30), so its load-more fetches the rest
  const LONG = worldBuilder().withAccounts().withFeed(36);
  const LATE_READ = [31, 32, 33, 34, 35, 36];
  test.use({
    world: LONG,
    gmValues: {
      bluesky_state: JSON.stringify({
        feedHideRead: true,
        seen: Object.fromEntries(
          LATE_READ.map((n) => [rkey(LONG.refs().feed[n - 1]), '2026-06-01T15:00:00.000Z'])
        ),
        lastUpdated: '2026-06-01T15:00:00.000Z',
      }),
    },
  });

  // Posts bsky.app appends by itself (its infinite scroll, not the script's U / footer load)
  // showed unfiltered until the debounced onItemAdded() reload hid the read ones.
  test('an appended read post is never shown', async ({ page }) => {
    const feed = new FeedPage(page);
    await page.addInitScript({ content: RECORD_SHOWN_POSTS });
    await page.reload();
    await expect(page.locator('body.bsky-nav-feed-ready')).toBeAttached();
    await expect(feed.feedItems).toHaveCount(30);
    await bskyLoadMore(page);
    await expect(feed.feedItems).toHaveCount(36);
    await expect.poll(async () => (await visiblePosts(feed)()).length).toBe(30);
    const shown = await page.evaluate(() => [
      ...(window as unknown as { __shownPosts: Set<number> }).__shownPosts,
    ]);
    expect(shown.filter((n) => n > 30)).toEqual([]);
  });
});

test.describe('posts bsky.app appends while the user types', () => {
  test.use({ world: worldBuilder().withAccounts().withFeed(36) });

  // New posts are hidden until a load processes them, and the item observer that schedules
  // that load ignores everything while an input has focus: they must still show up.
  test('they still show up', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect(feed.feedItems).toHaveCount(30);
    await page.locator('#bsky-navigator-search').focus();
    await bskyLoadMore(page);
    await expect(feed.feedItems).toHaveCount(36);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            [...document.querySelectorAll('[data-testid^="feedItem-by-"]')].filter(
              (el) => getComputedStyle(el).opacity !== '0'
            ).length
        )
      )
      .toBe(36);
  });
});

for (const { betaChannel, virtualized, name } of [
  { betaChannel: false, virtualized: false, name: 'stable channel' },
  { betaChannel: true, virtualized: false, name: 'beta channel' },
  { betaChannel: true, virtualized: true, name: 'beta channel, virtualized list allowed' },
]) {
  test.describe(`read posts hidden at the top of the feed, ${name}`, () => {
    const TOP = worldBuilder().withAccounts().withFeed(15);
    const READ = 10;
    test.use({
      world: TOP,
      betaChannel,
      settings: { allowBskyListVirtualization: virtualized },
      gmValues: {
        bluesky_state: JSON.stringify({
          feedHideRead: true,
          seen: Object.fromEntries(
            TOP.refs()
              .feed.slice(0, READ)
              .map((uri: string) => [rkey(uri), '2026-06-01T15:00:00.000Z'])
          ),
          lastUpdated: '2026-06-01T15:00:00.000Z',
        }),
      },
    });

    // A hidden row stays a 0-height box (so bsky.app's virtualized list can measure it), but it
    // kept the thread's border and margins (.thread-first / .thread-last): a stack of empty
    // bordered bands above the first post shown.
    test('the hidden rows take no space and the first post follows the feed header', async ({
      page,
    }) => {
      const feed = new FeedPage(page);
      await expect.poll(visiblePosts(feed)).toEqual([11, 12, 13, 14, 15]);
      await expect(page.locator('body.bsky-nav-feed-ready')).toBeAttached();
      const layout = await page.evaluate(() => {
        const rows = [...document.querySelectorAll('[data-list-row]')];
        const shown = (row: Element) =>
          !!row.querySelector('[data-testid^="feedItem-by-"]:not(.filtered)') &&
          !row.matches('.filtered') &&
          getComputedStyle(row).height !== '0px';
        const first = rows.findIndex(shown);
        const hidden = rows.slice(0, first).filter((row) => row.querySelector('.item'));
        const outer = (el: Element) => {
          const cs = getComputedStyle(el);
          return (
            el.getBoundingClientRect().height +
            parseFloat(cs.marginTop) +
            parseFloat(cs.marginBottom)
          );
        };
        // The nearest row above the hidden ones (bsky.app's composer / feed header row)
        const header = rows
          .slice(0, first)
          .filter((row) => !row.querySelector('.item'))
          .pop()!;
        const firstRow = rows[first];
        return {
          hidden: hidden.length,
          hiddenOuterHeights: hidden.map(outer),
          hiddenRects: hidden.map((row) => row.getClientRects().length),
          gap:
            firstRow.getBoundingClientRect().top -
            header.getBoundingClientRect().bottom -
            parseFloat(getComputedStyle(firstRow).marginTop),
        };
      });
      expect(layout.hidden).toBe(READ);
      expect(layout.hiddenOuterHeights).toEqual(Array(READ).fill(0));
      // Still a box, for bsky.app's virtualized list to measure
      expect(layout.hiddenRects).toEqual(Array(READ).fill(1));
      expect(layout.gap).toBe(0);
    });
  });
}

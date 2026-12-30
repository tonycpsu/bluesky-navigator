/**
 * Watched threads against the fake Bluesky: the bell in a post's action row, w and Alt+w, the
 * script's stored watches (GM value `bluesky_navigator_watches`), the Watched tab on the
 * Notifications page, and new replies found by the script's own poller.
 *
 * A new reply is written into the fake's world, then the page's clock jumps past the poller's
 * next round (every 3 minutes by default, src/watch/WatchPoller.js DEFAULT_INTERVAL_MS; the
 * first round runs at start), as in tools/walkthrough/scenes/09-ages-watch.mjs.
 */

import type { Page } from '@playwright/test';
import { FAKE_NOW, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect, type Fake } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { ShortcutsPage } from '../shared/pages/ShortcutsPage';
import { selectedNumber, visiblePosts } from './helpers';

const BELL = '.bsky-nav-watch-btn';
const WATCHES_KEY = 'bluesky_navigator_watches';
const MINUTE = 60_000;
const NOW_MS = Date.parse(FAKE_NOW);

test.use({ world: worldBuilder().withAccounts().withFeed(5) });

const rkey = (uri: string) => uri.split('/').pop()!;

/** The ids of the posts the stored watches say are watched (not tombstoned). */
const watchedIds = (fake: Fake) => async () => {
  const raw = (await fake.gm())[WATCHES_KEY] as string | undefined;
  const watches: Record<string, { removedAt?: string }> = raw
    ? (JSON.parse(raw).watches ?? {})
    : {};
  return Object.entries(watches)
    .filter(([, record]) => !record.removedAt)
    .map(([id]) => id)
    .sort();
};

/** Wait for the first post to be selected and return the feed. */
async function ready(page: Page) {
  const feed = new FeedPage(page);
  await expect.poll(selectedNumber(feed)).toBe(1);
  return feed;
}

/** A reply to `uri` from another account, written after the page's start, then the poll. */
async function replyAndPoll(page: Page, fake: Fake, uri: string, text: string) {
  const parent = fake.world.posts.get(uri)!;
  const other = [...fake.world.follows].find((did) => did !== parent.authorDid)!;
  fake.world.addPost({
    author: other,
    createdAt: new Date(NOW_MS + 2.5 * MINUTE).toISOString(),
    text,
    replyTo: uri,
    timeline: false,
  });
  const pageNow = await page.evaluate(() => Date.now());
  expect(pageNow - NOW_MS, 'the test reached the jump within a minute').toBeLessThan(MINUTE);
  await page.clock.fastForward(NOW_MS + 4 * MINUTE - pageNow);
}

test.describe('the bell', () => {
  test("sits in the post's action row, unpressed", async ({ page }) => {
    const feed = await ready(page);
    const bell = feed.selectedPost.locator(BELL);
    await expect(bell).toHaveCount(1);
    await expect(bell).toBeVisible();
    await expect(bell).toHaveAttribute('aria-pressed', 'false');
    // The bell sits in the same row as bsky.app's own action buttons.
    const sharesRow = await bell.evaluate((el) => {
      const row = el.closest('div')?.parentElement?.parentElement;
      return Boolean(row?.querySelector('button[data-testid="likeBtn"]'));
    });
    expect(sharesRow).toBe(true);
    // Every post has one.
    await expect(feed.feedItems.locator(BELL)).toHaveCount(5);
  });

  test("clicking it on another post watches that post, and doesn't navigate, select or mark read", async ({
    page,
    fake,
  }) => {
    const feed = await ready(page);
    const target = feed.feedItems.nth(2);
    const bell = target.locator(BELL);
    await expect(target).toHaveClass(/item-unread/);
    const url = page.url();

    // A dispatched click, so the pointer doesn't hover (and select) the post on the way.
    await bell.dispatchEvent('click');
    await expect(bell).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(watchedIds(fake)).toEqual([rkey(fake.refs.feed[2])]);
    expect(page.url()).toBe(url);
    expect(await selectedNumber(feed)()).toBe(1);
    await expect(target).toHaveClass(/item-unread/);

    await bell.dispatchEvent('click');
    await expect(bell).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(watchedIds(fake)).toEqual([]);
    expect(page.url()).toBe(url);
  });

  test('w toggles the watch on the selected post, and the store follows', async ({
    page,
    fake,
  }) => {
    const feed = await ready(page);
    const bell = feed.selectedPost.locator(BELL);
    await feed.pressKey('w');
    await expect(bell).toHaveAttribute('aria-pressed', 'true');
    await expect(bell).toHaveAttribute('aria-label', /Stop watching/);
    await expect.poll(watchedIds(fake)).toEqual([rkey(fake.refs.feed[0])]);

    await feed.pressKey('w');
    await expect(bell).toHaveAttribute('aria-pressed', 'false');
    await expect(bell).toHaveAttribute('aria-label', /Watch for new replies/);
    await expect.poll(watchedIds(fake)).toEqual([]);
  });

  test('the shortcuts overlay lists w, W and Alt+w', async ({ page }) => {
    const shortcuts = new ShortcutsPage(page);
    await shortcuts.open();
    await shortcuts.waitForVisible();
    const overlay = page.locator('.shortcut-overlay');
    await expect(
      overlay.getByText('Watch/unwatch thread for new replies and quotes')
    ).toBeVisible();
    await expect(
      overlay.getByText('Watch menu: choose replies, their depth, reposts, quotes')
    ).toBeVisible();
    await expect(overlay.getByText('Watched threads', { exact: true })).toBeVisible();
  });

  test('with hide-read on, a watched post with no unseen replies hides like any read post', async ({
    page,
  }) => {
    const feed = await ready(page);
    const item = feed.feedItems.first();
    await feed.pressKey('w');
    await expect(item.locator(BELL)).toHaveAttribute('aria-pressed', 'true');
    await feed.pressKey('.');
    await expect(item).toHaveClass(/item-read/);
    await feed.pressKey('"');
    await expect(item).toBeHidden();
    await feed.pressKey('"');
    await expect(item).toBeVisible();
  });
});

test.describe('new replies', () => {
  const REPLY = 'Picture books up front, so the kids pull their grown-ups in.';

  test('the poller finds a new reply: toast, count on the bell, badge on Notifications', async ({
    page,
    fake,
  }) => {
    const feed = await ready(page);
    const item = feed.feedItems.first();
    const navBadge = page.locator('.bsky-nav-watch-nav-badge:not([hidden])');
    await feed.pressKey('w');
    await expect(item.locator(BELL)).toHaveAttribute('aria-pressed', 'true');
    await expect(navBadge).toHaveCount(0);

    await replyAndPoll(page, fake, fake.refs.feed[0], REPLY);

    await expect(page.locator('.bsky-nav-toast[data-toast-kind="watch"]')).toBeVisible();
    await expect(item.locator('.bsky-nav-watch-count:not([hidden])')).toHaveText('1');
    await expect(navBadge.first()).toBeVisible();
  });

  test.describe('with toasts for watched threads and topics off', () => {
    test.use({ settings: { watchToasts: false } });

    test('it is counted and listed, without a toast', async ({ page, fake }) => {
      const feed = await ready(page);
      const item = feed.feedItems.first();
      await page.evaluate(() => {
        const seen = ((window as unknown as { toasts: number }).toasts = 0);
        new MutationObserver((changes) => {
          for (const node of changes.flatMap((change) => [...change.addedNodes])) {
            if (
              node instanceof HTMLElement &&
              node.matches('.bsky-nav-toast[data-toast-kind="watch"]')
            )
              (window as unknown as { toasts: number }).toasts += 1;
          }
        }).observe(document.body, { childList: true, subtree: true });
        return seen;
      });
      await feed.pressKey('w');
      await expect(item.locator(BELL)).toHaveAttribute('aria-pressed', 'true');
      await replyAndPoll(page, fake, fake.refs.feed[0], REPLY);
      await expect(item.locator('.bsky-nav-watch-count:not([hidden])')).toHaveText('1');
      await expect(page.locator('.bsky-nav-bar-toggle')).toContainText('1 new');
      expect(await page.evaluate(() => (window as unknown as { toasts: number }).toasts)).toBe(0);
    });
  });

  test('x dismisses the toast', async ({ page, fake }) => {
    const feed = await ready(page);
    await feed.pressKey('w');
    await expect(feed.selectedPost.locator(BELL)).toHaveAttribute('aria-pressed', 'true');
    await replyAndPoll(page, fake, fake.refs.feed[0], REPLY);
    const toast = page.locator('.bsky-nav-toast[data-toast-kind="watch"]');
    await expect(toast).toBeVisible();
    await feed.pressKey('x');
    await expect(toast).toHaveCount(0);
    await expect(feed.selectedPost).toBeVisible();
  });

  test('the Watched tab lists the thread and its new reply', async ({ page, fake }) => {
    const feed = await ready(page);
    await feed.pressKey('w');
    await expect(feed.selectedPost.locator(BELL)).toHaveAttribute('aria-pressed', 'true');
    await replyAndPoll(page, fake, fake.refs.feed[0], REPLY);
    await expect(page.locator('.bsky-nav-toast[data-toast-kind="watch"]')).toBeVisible();

    await feed.pressKey('Alt+w');
    const panel = page.locator(WATCHED_PANEL);
    await expect(panel).toBeVisible();
    const entry = panel.locator(`[data-post-id="${rkey(fake.refs.feed[0])}"]`);
    await expect(entry).toContainText('(post 1)');
    await expect(entry.locator('.bsky-nav-watched-reply-text')).toHaveText(REPLY);
  });
});

// J and K read a whole unrolled thread. Its posts may all be new ones of a watched thread.
test.describe('reading a whole thread with J', () => {
  const LENGTH = 3;
  const world = () => worldBuilder().withAccounts().withFeed(3).withSelfThread({ length: LENGTH });
  const { feed, selfThread } = world().refs() as { feed: string[]; selfThread: string[] };
  test.use({
    world: world(),
    settings: { unrollThreads: true, hoverToFocus: false },
    gmValues: {
      [WATCHES_KEY]: JSON.stringify({
        version: 1,
        watches: {
          [rkey(feed[0])]: {
            postId: rkey(feed[0]),
            uri: feed[0],
            url: `/profile/x/post/${rkey(feed[0])}`,
            watchedAt: FAKE_NOW,
            lastActivityAt: FAKE_NOW,
            removedAt: null,
            updatedAt: FAKE_NOW,
            baselined: true,
            known: selfThread,
            knownBefore: null,
            unseen: selfThread.map((uri) => ({ uri, rkey: rkey(uri), indexedAt: FAKE_NOW })),
          },
        },
      }),
    },
  });

  test('updates the watch once, and goes to the next post', async ({ page, fake }) => {
    const home = new FeedPage(page);
    await expect(page.locator('.unrolled-reply')).toHaveCount(LENGTH - 1);
    const count = page
      .locator('[data-testid^="feedItem-by-"]')
      .filter({ hasText: '(post 1)' })
      .locator('.bsky-nav-watch-count:not([hidden])');
    await expect(count).toHaveText(String(LENGTH));
    // Read on the page itself, so that a check of the watches in between can't add to it
    const changes = await page.evaluate(() => {
      let changed = 0;
      const note = () => changed++;
      document.addEventListener('bsky-nav-watch-changed', note);
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'J', code: 'KeyJ', shiftKey: true, bubbles: true })
      );
      document.removeEventListener('bsky-nav-watch-changed', note);
      return changed;
    });
    expect(changes).toBe(1);
    await expect(count).toHaveCount(0);
    await expect.poll(selectedNumber(home)).toBe(1);
    const raw = (await fake.gm())[WATCHES_KEY] as string;
    const { unseen } = JSON.parse(raw).watches[rkey(feed[0])];
    expect(unseen.map((reply: { readAt?: string }) => Boolean(reply.readAt))).toEqual(
      selfThread.map(() => true)
    );
  });
});

const NOTIF_SCREEN = '[data-testid="notificationsScreen"]';
const WATCHED_PANEL = `${NOTIF_SCREEN} .bsky-nav-watched-panel`;
// bsky.app's list of notifications (one page per tab), hidden while Watched is open
const BLUESKY_LIST = `${NOTIF_SCREEN} [data-testid="notificationsPagerView"]`;
const ACTIVE_ATTR = 'data-bsky-nav-watched-active';
const EMPTY_MESSAGE =
  'No watched threads. Press w on a post, or click its bell, to watch it for new replies and quotes.';

// Under the fake, bsky.app's Notifications page settles without its own tab bar (All,
// Mentions), so the script shows the Watched panel without a tab to sit beside. The tests that
// switch between bsky.app's tabs and the Watched tab stay in tests/e2e/watch-threads.spec.ts.
test.describe('the Watched tab', () => {
  test('Alt+w opens it, over the empty state', async ({ page }) => {
    const feed = await ready(page);
    await feed.pressKey('Alt+w');
    await expect(page).toHaveURL(/\/notifications#watched$/);
    const panel = page.locator(WATCHED_PANEL);
    await expect(panel).toBeVisible();
    await expect(panel).toContainText(EMPTY_MESSAGE);
    await expect(page.locator(NOTIF_SCREEN)).toHaveAttribute(ACTIVE_ATTR, '');
    await expect(page.locator(BLUESKY_LIST)).toBeHidden();
  });

  // The fixture's readiness wait needs a feed, so the page starts on Home and loads the URL.
  test('/notifications#watched opens it, with no watch badge', async ({ page }) => {
    await ready(page);
    await page.goto('https://bsky.app/notifications#watched');
    await expect(page.locator(WATCHED_PANEL)).toBeVisible();
    await expect(page.locator(WATCHED_PANEL)).toContainText(EMPTY_MESSAGE);
    await expect(page.locator(NOTIF_SCREEN)).toHaveAttribute(ACTIVE_ATTR, '');
    // Nothing is watched, so nothing is unseen.
    await expect(page.locator('a[aria-label="Notifications"]').first()).toBeVisible();
    await expect(page.locator('.bsky-nav-watch-nav-badge:not([hidden])')).toHaveCount(0);
  });
});

// With hide-read on, posts read since the last filter stay on screen until the next one. A watch
// notification must not trigger that: the posts just read would all vanish at once, as if the
// feed had reloaded.
test.describe('a new reply with hide-read on', () => {
  const FEED = 12;
  const REPLY = 'A late reply.';
  const world = () => worldBuilder().withAccounts().withFeed(FEED);
  const state = (seen: Record<string, string>) => ({
    bluesky_state: JSON.stringify({
      filter: '',
      feedHideRead: true,
      seen,
      lastUpdated: '2026-06-01T15:00:00.000Z',
    }),
  });

  /** Read on with j until post n is selected. */
  async function readTo(feed: FeedPage, n: number) {
    await expect(async () => {
      if ((await selectedNumber(feed)()) !== n) await feed.pressKey('j');
      expect(await selectedNumber(feed)()).toBe(n);
    }).toPass({ intervals: [150] });
  }

  const selectedTop = (feed: FeedPage) => async () =>
    Math.round((await feed.selectedPost.boundingBox())!.y);

  test.describe('to a post still on screen', () => {
    test.use({ world: world(), gmValues: state({}), settings: { hoverToFocus: false } });

    test('leaves the posts just read, the selection and the scroll alone', async ({
      page,
      fake,
    }) => {
      const feed = await ready(page);
      await feed.pressKey('w');
      await expect.poll(watchedIds(fake)).toHaveLength(1);
      await readTo(feed, 5);
      const all = Array.from({ length: FEED }, (_, i) => i + 1);
      await expect.poll(visiblePosts(feed)).toEqual(all);
      await page.waitForTimeout(500); // the last scroll settles
      const top = await selectedTop(feed)();

      await replyAndPoll(page, fake, fake.refs.feed[0], REPLY);
      await expect(page.locator('.bsky-nav-toast[data-toast-kind="watch"]')).toBeVisible();
      await page.waitForTimeout(600); // past the debounced refilter
      expect(await visiblePosts(feed)()).toEqual(all);
      expect(await selectedNumber(feed)()).toBe(5);
      expect(await selectedTop(feed)()).toBe(top);
    });
  });

  // A read watched post shows while it has new replies. Reading the last one is no reason to
  // take it away either: the next filter does.
  test.describe('read in the feed', () => {
    const { feed: uris } = world().refs();
    const [first, , third] = uris.map(rkey);
    const at = '2026-06-01T15:00:00.000Z';
    test.use({
      world: world(),
      gmValues: {
        ...state({ [first]: at }),
        [WATCHES_KEY]: JSON.stringify({
          version: 1,
          watches: {
            [first]: {
              postId: first,
              uri: uris[0],
              url: `/profile/x/post/${first}`,
              watchedAt: at,
              lastActivityAt: at,
              removedAt: null,
              updatedAt: at,
              baselined: true,
              known: [uris[2]],
              knownBefore: at,
              unseen: [{ uri: uris[2], rkey: third, indexedAt: at }],
            },
          },
        }),
      },
      settings: { hoverToFocus: false },
    });

    test('takes no post away until the next filter', async ({ page }) => {
      const feed = new FeedPage(page);
      const all = Array.from({ length: FEED }, (_, i) => i + 1);
      const count = feed.feedItems.first().locator('.bsky-nav-watch-count:not([hidden])');
      await expect(count).toHaveText('1');
      await expect.poll(visiblePosts(feed)).toEqual(all);
      await readTo(feed, 3);
      await expect(count).toHaveText('1');
      await readTo(feed, 4);
      await expect(count).toHaveCount(0);
      await page.clock.fastForward(1000); // past the debounced refilter
      expect(await visiblePosts(feed)()).toEqual(all);
      expect(await selectedNumber(feed)()).toBe(4);

      await feed.pressKey('"');
      await feed.pressKey('"');
      await expect.poll(visiblePosts(feed)).toEqual(all.slice(3));
    });
  });

  test.describe('to a post hidden as read', () => {
    const [first, second] = world().refs().feed.map(rkey);
    const at = '2026-06-01T15:00:00.000Z';
    test.use({
      world: world(),
      gmValues: {
        ...state({ [first]: at, [second]: at }),
        [WATCHES_KEY]: JSON.stringify({
          version: 1,
          watches: {
            [first]: {
              postId: first,
              uri: world().refs().feed[0],
              url: `/profile/x/post/${first}`,
              watchedAt: at,
              lastActivityAt: at,
              removedAt: null,
              updatedAt: at,
              baselined: true,
              known: [],
              knownBefore: at,
              unseen: [],
            },
          },
        }),
      },
      settings: { hoverToFocus: false },
    });

    test('brings back that post only, without moving the selected one', async ({ page, fake }) => {
      const feed = new FeedPage(page);
      await expect.poll(selectedNumber(feed)).toBe(3);
      const rest = Array.from({ length: FEED - 2 }, (_, i) => i + 3);
      await expect.poll(visiblePosts(feed)).toEqual(rest);
      await readTo(feed, 6);
      await page.waitForTimeout(500);
      const top = await selectedTop(feed)();

      await replyAndPoll(page, fake, fake.refs.feed[0], REPLY);
      await expect.poll(visiblePosts(feed)).toEqual([1, ...rest]);
      await page.waitForTimeout(300);
      expect(await selectedNumber(feed)()).toBe(6);
      expect(Math.abs((await selectedTop(feed)()) - top)).toBeLessThanOrEqual(1);
    });
  });
});

// A new reply read in the feed stays in the Watched tab's list, dimmed, among the ones still new.
test.describe('the Watched tab after reading a new reply', () => {
  const world = () => worldBuilder().withAccounts().withFeed(5);
  const { feed: uris } = world().refs();
  const [first, , third, fourth] = uris.map(rkey);
  const at = '2026-06-01T15:00:00.000Z';
  const unseen = [
    { uri: uris[2], rkey: third, indexedAt: at, authorHandle: 'x.test', text: 'Read this.' },
    { uri: uris[3], rkey: fourth, indexedAt: at, authorHandle: 'y.test', text: 'Not this.' },
  ];
  test.use({
    world: world(),
    settings: { hoverToFocus: false },
    gmValues: {
      [WATCHES_KEY]: JSON.stringify({
        version: 1,
        watches: {
          [first]: {
            postId: first,
            uri: uris[0],
            url: `/profile/x/post/${first}`,
            watchedAt: at,
            lastActivityAt: at,
            removedAt: null,
            updatedAt: at,
            baselined: true,
            known: [uris[2], uris[3]],
            knownBefore: at,
            unseen,
          },
        },
      }),
    },
  });

  test('dims that reply, and leaves the other as it was', async ({ page }) => {
    const feed = await ready(page);
    const count = feed.feedItems.first().locator('.bsky-nav-watch-count:not([hidden])');
    await expect(count).toHaveText('2');
    // Moving off the third post reads it.
    for (const n of [2, 3, 4]) {
      await feed.pressKey('j');
      await expect.poll(selectedNumber(feed)).toBe(n);
    }
    await expect(count).toHaveText('1');

    await feed.pressKey('Alt+w');
    const entry = page.locator(`${WATCHED_PANEL} [data-post-id="${first}"]`);
    const rows = entry.locator('.bsky-nav-watched-reply');
    await expect(rows.locator('.bsky-nav-watched-reply-text')).toHaveText([
      'Read this.',
      'Not this.',
    ]);
    await expect(rows.nth(0)).toHaveClass(/bsky-nav-watched-reply-read/);
    await expect(rows.nth(0).locator('.sr-only')).toHaveText('Read');
    await expect(rows.nth(1)).not.toHaveClass(/bsky-nav-watched-reply-read/);
    await expect(entry.locator('.bsky-nav-watched-summary')).toHaveText('1 new reply');
    const color = (n: number) =>
      rows
        .nth(n)
        .locator('.bsky-nav-watched-reply-text')
        .evaluate((el) => getComputedStyle(el).color);
    expect(await color(0)).not.toBe(await color(1));
  });
});

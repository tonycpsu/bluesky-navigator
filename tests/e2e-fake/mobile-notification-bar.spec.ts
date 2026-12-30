/**
 * The notification bar on a phone, against the fake Bluesky: what is in its row and what moves to
 * the panel, reading by touch, and that touches on the panel do nothing to the feed behind it.
 */

import type { Locator, Page } from '@playwright/test';
import { FAKE_NOW, timeAgo, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';

const BAR = '#bsky-navigator-global-statusbar';
const PANEL = '#bsky-nav-bar-panel';
const JUMP = '#bsky-navigator-jump-button';
const TABS = 'nav[role="navigation"]';
/** The least height of anything to be tapped. */
const TARGET = 40;

type World = ReturnType<ReturnType<typeof worldBuilder>['build']>;

const world = worldBuilder()
  .withAccounts()
  .withFeed(12)
  .withTrends([{ id: 'bridge', name: 'Kerch Bridge attack', category: 'politics', posts: 0 }])
  .withEdit((w: World, made: object) => {
    const { feed } = made as { feed: string[] };
    w.topicFeeds.get('bridge')!.push(feed[2]);
    const replies = (to: string, name: string, count: number) =>
      Array.from({ length: count }, (_, i) =>
        w.addPost({
          author: i % 2 ? 'orla.test' : 'tobias.test',
          minutesAgo: 5 + i,
          text: `${name} ${i + 1}, a reply.`,
          replyTo: to,
          timeline: false,
        })
      );
    return { few: replies(feed[0], 'Few', 3), many: replies(feed[1], 'Many', 25) };
  });
const built = world.build() as World;
const refs = world.refs() as { feed: string[]; few: string[]; many: string[] };
const rkey = (uri: string) => uri.split('/').pop()!;

/** The stored watch of a feed post, with these replies new. */
function watch(uri: string, replies: string[]) {
  const { authorDid } = built.posts.get(uri)!;
  const unseen = replies.map((reply) => {
    const post = built.posts.get(reply)!;
    const author = built.accounts.get(post.authorDid)!;
    return {
      uri: reply,
      rkey: rkey(reply),
      authorDid: post.authorDid,
      authorHandle: author.handle,
      authorName: author.displayName,
      authorAvatar: '',
      text: post.text,
      indexedAt: post.createdAt,
    };
  });
  return {
    postId: rkey(uri),
    uri,
    url: `/profile/${authorDid}/post/${rkey(uri)}`,
    authorDid,
    authorHandle: built.accounts.get(authorDid)!.handle,
    snippet: `Thread ${rkey(uri)}`,
    watchedAt: timeAgo(600),
    updatedAt: timeAgo(5),
    lastActivityAt: timeAgo(5),
    removedAt: null,
    baselined: true,
    known: replies,
    knownBefore: null,
    unseen,
  };
}
const watches = (...records: ReturnType<typeof watch>[]) => ({
  bluesky_navigator_watches: JSON.stringify({
    version: 1,
    watches: Object.fromEntries(records.map((record) => [record.postId, record])),
  }),
});
const FEW = watches(watch(refs.feed[0], refs.few));
const MANY = watches(watch(refs.feed[1], refs.many));
const MUTE = {
  bluesky_navigator_topic_mutes: JSON.stringify({
    version: 1,
    mutes: {
      bridge: {
        topicId: 'bridge',
        name: 'Kerch Bridge attack',
        description: '',
        category: '',
        mutedAt: FAKE_NOW,
        updatedAt: FAKE_NOW,
        removedAt: null,
        clearedAt: null,
        lastActiveAt: null,
      },
    },
  }),
};

test.use({ world, mobile: true, settings: { hoverToFocus: false }, gmValues: FEW });

const panelOf = (page: Page) => page.locator(PANEL);
const listOf = (page: Page) => panelOf(page).locator('.bsky-nav-bar-list');
const summary = (page: Page) => page.locator(`${BAR} .bsky-nav-bar-toggle`);
const rowsOf = (page: Page) => panelOf(page).locator('.bsky-nav-bar-item');
const row = (page: Page, text: string) => rowsOf(page).filter({ hasText: text });
const reading = (page: Page) => panelOf(page).locator('.bsky-nav-bar-post');
const counts = (page: Page) => page.locator(`${BAR} #itemCountStats`);
const box = async (locator: Locator) => (await locator.boundingBox())!;
const heightOf = async (locator: Locator) => (await box(locator)).height;
const scrollY = (page: Page) => page.evaluate(() => Math.round(window.scrollY));

async function openPanel(page: Page) {
  await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
  await summary(page).tap();
  await expect(panelOf(page)).toBeVisible();
}

/**
 * Fire a touch event, its finger moved from the middle of the element. A plain Event with `touches`
 * added, as Firefox has no TouchEvent on the desktop. Tells whether the browser may still scroll.
 */
const touch = (el: Locator, type: string, { dx = 0, dy = 0 } = {}) =>
  el.evaluate(
    (target, { eventType, x, y }) => {
      const rect = target.getBoundingClientRect();
      const finger = {
        clientX: rect.left + rect.width / 2 + x,
        clientY: rect.top + rect.height / 2 + y,
      };
      const touches = eventType === 'touchend' ? [] : [finger];
      const event = new Event(eventType, { bubbles: true, cancelable: true });
      return target.dispatchEvent(Object.assign(event, { touches }));
    },
    { eventType: type, x: dx, y: dy }
  );

/** Whether the element focused brings up the keyboard. */
const isTyping = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    return el.matches('input, textarea') || el.isContentEditable;
  });

test.describe('the row', () => {
  test.use({ gmValues: { ...FEW, ...MUTE } });

  test('has the count and the gear; the post counts, dates and muted topics are in the panel', async ({
    page,
  }) => {
    const muted = page.locator(`${BAR} .bsky-nav-muted-count`);
    const dates = page.locator(`${BAR} .bsky-nav-bar-dates`);
    await expect(summary(page)).toContainText('3 new');
    await expect
      .poll(
        async () => {
          await page.clock.fastForward(1000);
          return muted.count();
        },
        { timeout: 30_000, intervals: [100] }
      )
      .toBe(1);
    const bar = await box(page.locator(BAR));
    const tabs = await box(page.locator(TABS).filter({ visible: true }));
    expect(bar.y + bar.height).toBeCloseTo(tabs.y, 0);
    await expect(page.locator(`${BAR} #globalPreferencesIndicator`)).toBeInViewport({ ratio: 1 });
    for (const hidden of [counts(page), dates, muted]) await expect(hidden).toBeHidden();

    await openPanel(page);
    await expect(panelOf(page).locator('#itemCountStats')).toHaveText(/1\/11 \(\d+ new\)/);
    await expect(dates).toHaveText(/^\w{3} \d+ \d+:\d\d[ap]m - \w{3} \d+ \d+:\d\d[ap]m$/);
    const middles = [];
    for (const el of [counts(page), dates, muted]) {
      await expect(el).toBeInViewport({ ratio: 1 });
      const { y, height } = await box(el);
      expect(y).toBeGreaterThan((await box(rowsOf(page).last())).y);
      middles.push(y + height / 2);
    }
    expect(Math.max(...middles) - Math.min(...middles)).toBeLessThan(5);
    // Pressing it is no press on the panel's list
    await muted.tap();
    await expect(muted).toHaveAttribute('aria-pressed', 'true');
    await expect(panelOf(page)).toBeVisible();
    await expect(rowsOf(page).locator('.bsky-nav-bar-post')).toHaveCount(0);
  });

  test('the counts go to the toolbar in a wider window, and back', async ({ page }) => {
    await expect(counts(page)).toHaveCount(1);
    await expect(counts(page)).toBeHidden();
    await page.setViewportSize({ width: 1000, height: 844 });
    await expect(page.locator('#bsky-navigator-toolbar #itemCountStats')).toBeVisible();
    await expect(page.locator('.bsky-nav-bar-dates')).toBeHidden();
    await expect(counts(page)).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(counts(page)).toHaveCount(1);
  });
});

test.describe('the panel', () => {
  test.use({ gmValues: MANY });

  test('is at most 70% high, above the bar, and the tabs below still work', async ({ page }) => {
    await openPanel(page);
    await expect(rowsOf(page)).toHaveCount(10);
    const panel = await box(panelOf(page));
    const height = page.viewportSize()!.height;
    expect(panel.height).toBeLessThanOrEqual(height * 0.7 + 1);
    expect(panel.height).toBeGreaterThan(height * 0.5);
    expect(panel.y).toBeGreaterThanOrEqual(0);
    await page.locator(TABS).getByRole('link', { name: 'Notifications' }).tap();
    await expect(page).toHaveURL(/\/notifications$/);
    await expect(panelOf(page)).toBeVisible();
    // No post counts there, and so no empty row for them
    await expect(page.locator(`${BAR} .bsky-nav-bar-info`)).toBeHidden();
    await expect(summary(page)).toHaveAttribute('aria-expanded', 'true');
  });

  test('has nothing to tap that is under 40px high', async ({ page }) => {
    await openPanel(page);
    await row(page, 'Many 2,').locator('.bsky-nav-bar-main').tap();
    await expect(reading(page).locator('.sidecar-post')).toBeVisible();
    const targets = page.locator(
      `${BAR} :is(button, a, [role="button"], #globalPreferencesIndicator)`
    );
    // A link within the text of a post is as high as its line
    const low = await targets.evaluateAll(
      (els, least) =>
        els
          .filter((el) => el.getClientRects().length > 0 && !el.closest('.sidecar-post-content'))
          .filter((el) => el.getBoundingClientRect().height < least)
          .map((el) => `${el.outerHTML.slice(0, 120)} ${el.getBoundingClientRect().height}`),
      TARGET
    );
    expect(low).toEqual([]);
    expect(await targets.count()).toBeGreaterThan(20);
  });
});

test('a tap reads a reply, and the jump button is away while the panel is open', async ({
  page,
}) => {
  await expect(page.locator(JUMP)).toBeVisible();
  await openPanel(page);
  await expect(page.locator(JUMP)).toBeHidden();
  await row(page, 'Few 2,').locator('.bsky-nav-bar-main').tap();
  await expect(reading(page).locator('.sidecar-post-content')).toHaveText('Few 2, a reply.');
  await expect(summary(page)).toHaveText('2 new');
  await expect(page).toHaveURL('https://bsky.app/');
  await summary(page).tap();
  await expect(panelOf(page)).toBeHidden();
  await expect(page.locator(JUMP)).toBeVisible();
});

test.describe('with nothing new', () => {
  test.use({ gmValues: {} });

  test('the jump button goes and comes back too', async ({ page }) => {
    await expect(page.locator(JUMP)).toBeVisible();
    await openPanel(page);
    await expect(page.locator(JUMP)).toBeHidden();
    await summary(page).tap();
    await expect(page.locator(JUMP)).toBeVisible();
  });
});

test('opening and closing by touch brings up no keyboard, also from the search box', async ({
  page,
}) => {
  await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
  await page.locator('#bsky-navigator-search').focus();
  expect(await isTyping(page)).toBe(true);
  await summary(page).tap();
  await expect(panelOf(page)).toBeVisible();
  expect(await isTyping(page)).toBe(false);
  await summary(page).tap();
  await expect(panelOf(page)).toBeHidden();
  expect(await isTyping(page)).toBe(false);
});

test.describe('touches on the panel', () => {
  test('a swipe and a long press do nothing to the feed', async ({ page }) => {
    const feed = new FeedPage(page);
    await openPanel(page);
    const main = row(page, 'Few 1,').locator('.bsky-nav-bar-main');
    for (const side of [-1, 1]) {
      await touch(main, 'touchstart');
      await touch(main, 'touchmove', { dx: 60 * side });
      await touch(main, 'touchmove', { dx: 180 * side });
      await touch(main, 'touchend');
    }
    await touch(main, 'touchstart');
    await page.clock.fastForward(2000);
    await touch(main, 'touchend');
    await expect(page.locator('.bottom-sheet, .swipe-indicator')).toHaveCount(0);
    await expect(page.getByTestId('drawer')).not.toBeInViewport();
    await expect(feed.readPosts).toHaveCount(0);
    expect(await selectedNumber(feed)()).toBe(1);
    await expect(panelOf(page)).toBeVisible();
  });

  test('scrolling it neither scrolls the page nor selects a post', async ({ page }) => {
    const feed = new FeedPage(page);
    await openPanel(page);
    const main = row(page, 'Few 1,').locator('.bsky-nav-bar-main');
    // A list that is all in view has nothing to scroll: the browser would scroll the page
    await touch(main, 'touchstart');
    expect(await touch(main, 'touchmove', { dy: -80 })).toBe(false);
    // Nor is the page's own scrolling meanwhile the finger's
    await page.evaluate(() => window.scrollBy(0, 1500));
    await touch(main, 'touchend');
    await page.clock.fastForward(2000);
    expect(await selectedNumber(feed)()).toBe(1);
  });

  test.describe('with more than fits', () => {
    test.use({ gmValues: MANY });

    test('the list scrolls, its heading does not, nor the page at the end', async ({
      page,
      browserName,
    }) => {
      await openPanel(page);
      await panelOf(page).getByRole('button', { name: 'Show 10 more' }).tap();
      await expect(rowsOf(page)).toHaveCount(20);
      const main = row(page, 'Many 13,').locator('.bsky-nav-bar-main');
      await touch(main, 'touchstart');
      expect(await touch(main, 'touchmove', { dy: -80 })).toBe(true);
      await touch(main, 'touchend');
      const title = panelOf(page).locator('.bsky-nav-bar-panel-title');
      await touch(title, 'touchstart');
      expect(await touch(title, 'touchmove', { dy: -80 })).toBe(false);
      await touch(title, 'touchend');

      // A real finger, which only Chromium's protocol has
      if (browserName !== 'chromium') return;
      const before = await scrollY(page);
      const cdp = await page.context().newCDPSession(page);
      const drag = async (el: Locator, dy: number) => {
        const { x, y, width, height } = await box(el);
        // Move by move: on Linux `synthesizeScrollGesture` lifts the finger without moving it
        const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', by?: number) =>
          cdp.send('Input.dispatchTouchEvent', {
            type,
            touchPoints: by === undefined ? [] : [{ x: x + width / 2, y: y + height / 2 + by }],
          });
        await send('touchStart', 0);
        for (let step = 1; step <= 10; step++) await send('touchMove', (dy * step) / 10);
        await send('touchEnd');
      };
      for (let i = 0; i < 4; i++) await drag(listOf(page), -200);
      const leftToScroll = () =>
        listOf(page).evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
      await expect.poll(leftToScroll).toBeLessThan(2);
      await drag(listOf(page), -200);
      await drag(title, -200);
      expect(await scrollY(page)).toBe(before);
      expect(await selectedNumber(new FeedPage(page))()).toBe(1);
    });
  });

  test('a tap elsewhere lets the panel take the height it needs', async ({ page }) => {
    await openPanel(page);
    const full = await heightOf(panelOf(page));
    for (const left of [2, 1]) {
      await rowsOf(page)
        .first()
        .getByRole('button', { name: /^Remove/ })
        .tap();
      await expect(rowsOf(page)).toHaveCount(left);
    }
    // As it was, so that the next row came to where the one removed had been
    expect(await heightOf(panelOf(page))).toBeGreaterThanOrEqual(full);
    const post = page.locator('[data-testid^="feedItem-by-"]').first();
    const { x, y } = await box(post);
    await page.touchscreen.tap(x + 5, Math.max(y, 0) + 5);
    await expect.poll(() => heightOf(panelOf(page))).toBeLessThan(full - TARGET);
  });
});

/**
 * Mobile navigation against the fake Bluesky: in mobile view, a touch scroll that settles
 * selects the post crossing the focus line (one third of the way down the visible area),
 * without moving the page.
 */

import type { Page } from '@playwright/test';
import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';

const POSTS = 20;

/**
 * A finger-down, scroll, finger-up sequence: touch events dispatched on the document around a
 * window scroll. Plain Events, not TouchEvents (Firefox desktop has no TouchEvent constructor):
 * the script's document-level touch listeners don't read the event.
 */
async function touchScroll(page: Page, dy: number) {
  await page.evaluate(async (delta) => {
    const fire = (type: string) => document.dispatchEvent(new Event(type, { bubbles: true }));
    fire('touchstart');
    for (let i = 1; i <= 5; i++) {
      window.scrollBy(0, delta / 5);
      fire('touchmove');
      await new Promise((r) => setTimeout(r, 20));
    }
    fire('touchend');
  }, dy);
}

/** A tap: touchstart then touchend with no scroll in between (see touchScroll). */
const touchTap = (page: Page) =>
  page.evaluate(() => {
    for (const type of ['touchstart', 'touchend']) {
      document.dispatchEvent(new Event(type, { bubbles: true }));
    }
  });

/** The selected post's rect plus the focus line (in viewport coordinates). */
const selectedGeometry = (page: Page) =>
  page.evaluate(() => {
    const el = document.querySelector('.item-selection-active');
    const rect = el?.getBoundingClientRect();
    return rect ? { top: rect.top, bottom: rect.bottom, innerHeight: window.innerHeight } : null;
  });

test.describe('mobile view', () => {
  test.use({ mobile: true, world: worldBuilder().withAccounts().withFeed(POSTS) });

  let feed: FeedPage;
  let selected: () => Promise<number | null>;

  test.beforeEach(async ({ page }) => {
    feed = new FeedPage(page);
    selected = selectedNumber(feed);
    await expect(feed.feedItems).toHaveCount(POSTS);
    await expect.poll(selected).toBe(1);
  });

  test('a touch scroll then a pause selects the post at the focus line', async ({ page }) => {
    await touchScroll(page, 1500);
    await expect.poll(selected).not.toBe(1);
    const geo = await selectedGeometry(page);
    expect(geo).not.toBeNull();
    // The selected post crosses (or is the nearest to) a line about a third of the way down
    const line = geo!.innerHeight / 3;
    expect(geo!.top).toBeLessThanOrEqual(line + 60);
    expect(geo!.bottom).toBeGreaterThanOrEqual(line - 60);
  });

  test('selecting from a touch scroll does not move the page', async ({ page }) => {
    await touchScroll(page, 1500);
    await expect.poll(selected).not.toBe(1);
    const before = await page.evaluate(() => window.scrollY);
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => window.scrollY)).toBe(before);
  });

  test('tapping a post after a scroll does not change selection to another post', async ({
    page,
  }) => {
    await touchScroll(page, 1500);
    await expect.poll(selected).not.toBe(1);
    const chosen = await selected();
    const before = await page.evaluate(() => window.scrollY);
    // A tap: touchstart/touchend with no scroll in between
    await touchTap(page);
    await page.waitForTimeout(400);
    expect(await selected()).toBe(chosen);
    expect(await page.evaluate(() => window.scrollY)).toBe(before);
  });

  test('a script scroll right after a tap does not select', async ({ page }) => {
    await touchTap(page);
    await page.evaluate(() => window.scrollBy(0, 1500));
    await page.waitForTimeout(500);
    expect(await selected()).toBe(1);
  });
});

// The replies panel is hidden on mobile, so its connector line would point at nothing.
test.describe('mobile view, replies sidecar on', () => {
  test.use({
    mobile: true,
    world: worldBuilder().withAccounts().withFeed(POSTS),
    settings: { showReplySidecar: true },
  });

  test('the replies panel connector line is not drawn', async ({ page }) => {
    const feed = new FeedPage(page);
    const selected = selectedNumber(feed);
    await expect.poll(selected).toBe(1);
    await expect(page.locator('#fixed-sidecar-panel')).toBeAttached();
    await touchScroll(page, 600);
    await expect.poll(selected).not.toBe(1);
    const connector = page.locator('#fixed-sidecar-connector');
    // One connector: setting the panel up again must replace it, not add another
    await expect(connector).toHaveCount(1);
    await expect(connector).toBeHidden();
  });
});

test.describe('mobile view, scroll-to-focus off', () => {
  test.use({
    mobile: true,
    world: worldBuilder().withAccounts().withFeed(POSTS),
    settings: { scrollToFocus: false },
  });

  test('a touch scroll does not change the selection', async ({ page }) => {
    const feed = new FeedPage(page);
    const selected = selectedNumber(feed);
    await expect(feed.feedItems).toHaveCount(POSTS);
    await expect.poll(selected).toBe(1);
    await touchScroll(page, 1500);
    await page.waitForTimeout(500);
    expect(await selected()).toBe(1);
  });
});

test.describe('desktop view', () => {
  test.use({ world: worldBuilder().withAccounts().withFeed(POSTS) });

  test('touch events do not select', async ({ page }) => {
    const feed = new FeedPage(page);
    const selected = selectedNumber(feed);
    await expect(feed.feedItems).toHaveCount(POSTS);
    await expect.poll(selected).toBe(1);
    await touchScroll(page, 1500);
    await page.waitForTimeout(500);
    expect(await selected()).toBe(1);
  });
});

for (const mobile of [false, true]) {
  test.describe(`old floating arrows, ${mobile ? 'mobile' : 'desktop'} view`, () => {
    test.use({ mobile, world: worldBuilder().withAccounts().withFeed(POSTS) });

    test('the old arrows are gone', async ({ page }) => {
      const feed = new FeedPage(page);
      await expect(feed.feedItems).toHaveCount(POSTS);
      await expect.poll(() => selectedNumber(feed)()).toBe(1);
      await expect(page.locator('#prevButton')).toHaveCount(0);
      await expect(page.locator('#nextButton')).toHaveCount(0);
    });
  });
}

// ---- The jump button ----

const STATE_KEY = 'bluesky_state';
const JUMP_WORLD = () => worldBuilder().withAccounts().withFeed(POSTS);
const feedRefs = () => JUMP_WORLD().refs().feed;
const rkey = (uri: string) => uri.split('/').pop()!;

/** The saved state with the given posts (1-based numbers) read, as the script writes it. */
const stateWithRead = (numbers: number[], extra: Record<string, unknown> = {}) => {
  const refs = feedRefs();
  return {
    [STATE_KEY]: JSON.stringify({
      ...extra,
      seen: Object.fromEntries(numbers.map((n) => [rkey(refs[n - 1]), '2026-06-01T15:00:00.000Z'])),
      lastUpdated: '2026-06-01T15:00:00.000Z',
    }),
  };
};

const jumpButton = (page: Page) => page.locator('#bsky-navigator-jump-button');
const jumpCount = (page: Page) => page.locator('#bsky-navigator-jump-button .bsky-nav-jump-count');

/** Press the button with pointer events for `ms`, then release (and click, as browsers do). */
async function press(page: Page, ms: number) {
  await page.evaluate(async (duration) => {
    const button = document.getElementById('bsky-navigator-jump-button')!;
    const rect = button.getBoundingClientRect();
    const init = {
      bubbles: true,
      cancelable: true,
      pointerId: 7,
      pointerType: 'touch',
      isPrimary: true,
      button: 0,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
    };
    button.dispatchEvent(new PointerEvent('pointerdown', init));
    await new Promise((r) => setTimeout(r, duration));
    button.dispatchEvent(new PointerEvent('pointerup', init));
    button.dispatchEvent(new MouseEvent('click', init));
  }, ms);
}

/** A long press with no click after it (some browsers send none after a long touch). */
async function longPressNoClick(page: Page) {
  await page.evaluate(async () => {
    const button = document.getElementById('bsky-navigator-jump-button')!;
    const init = { bubbles: true, cancelable: true, pointerId: 8, pointerType: 'touch', button: 0 };
    button.dispatchEvent(new PointerEvent('pointerdown', init));
    await new Promise((r) => setTimeout(r, 750));
    button.dispatchEvent(new PointerEvent('pointerup', init));
  });
}

const intersects = (
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number }
) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

test.describe('jump button, posts 2 to 4 read', () => {
  test.use({ mobile: true, world: JUMP_WORLD(), gmValues: stateWithRead([2, 3, 4]) });

  let feed: FeedPage;
  let selected: () => Promise<number | null>;

  test.beforeEach(async ({ page }) => {
    feed = new FeedPage(page);
    selected = selectedNumber(feed);
    await expect(feed.feedItems).toHaveCount(POSTS);
    await expect.poll(selected).toBe(1);
  });

  test('the button appears on mobile and not on desktop', async ({ page }) => {
    await expect(jumpButton(page)).toBeVisible();
    await expect(jumpButton(page)).toHaveAttribute('aria-label', 'Next unread post');
    await expect(jumpCount(page)).toHaveText(`1 / ${POSTS}`);
  });

  test('tap jumps to the next unread post', async ({ page }) => {
    await jumpButton(page).tap();
    await expect.poll(selected).toBe(5);
    await expect(jumpCount(page)).toHaveText(`5 / ${POSTS}`);
  });

  test('long-press goes back and does not also go forward', async ({ page }) => {
    await press(page, 50);
    await expect.poll(selected).toBe(5);
    await press(page, 750);
    await expect.poll(selected).toBe(4);
    await page.waitForTimeout(300);
    expect(await selected()).toBe(4);
    await expect(jumpCount(page)).toHaveText(`4 / ${POSTS}`);
  });

  test('the button hides while the settings modal is open', async ({ page }) => {
    await expect(jumpButton(page)).toBeVisible();
    await feed.pressKey('Alt+.');
    await expect(page.locator('.config-modal')).toBeVisible();
    await expect(jumpButton(page)).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(page.locator('.config-modal')).toHaveCount(0);
    await expect(jumpButton(page)).toBeVisible();
  });

  test('the button goes away when the viewport grows past mobile width', async ({ page }) => {
    await expect(jumpButton(page)).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(jumpButton(page)).toBeHidden();
  });

  test('past mobile width the button is removed from the page', async ({ page }) => {
    await expect(jumpButton(page)).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(jumpButton(page)).toHaveCount(0);
  });

  test('a jump right after a flick is not overridden by the flick settling', async ({ page }) => {
    await touchScroll(page, 1500);
    await press(page, 10);
    await expect.poll(selected).toBe(5);
    await page.waitForTimeout(500);
    expect(await selected()).toBe(5);
  });

  test('a click after a long press with no click of its own still jumps', async ({ page }) => {
    await press(page, 50);
    await expect.poll(selected).toBe(5);
    await longPressNoClick(page);
    await expect.poll(selected).toBe(4);
    await page.waitForTimeout(600);
    // A keyboard or assistive technology activation: a click with no pointer press
    await page.evaluate(() => document.getElementById('bsky-navigator-jump-button')!.click());
    await expect.poll(selected).toBe(5);
  });

  test('the button does not cover the bottom tab bar or compose button', async ({ page }) => {
    await expect(jumpButton(page)).toBeVisible();
    const own = (await jumpButton(page).boundingBox())!;
    expect(own.width).toBeGreaterThanOrEqual(44);
    const compose = await page.locator('[data-testid="composeFAB"]').boundingBox();
    if (compose) expect(intersects(own, compose)).toBe(false);
    const tabBar = await page
      .getByRole('link', { name: 'Home', exact: true })
      .last()
      .locator('..')
      .boundingBox();
    expect(tabBar).not.toBeNull();
    expect(intersects(own, tabBar!)).toBe(false);
  });
});

test.describe('jump button on desktop', () => {
  test.use({ world: JUMP_WORLD(), gmValues: stateWithRead([2, 3, 4]) });

  test('the button appears on mobile and not on desktop', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect(feed.feedItems).toHaveCount(POSTS);
    await expect.poll(selectedNumber(feed)).toBe(1);
    await expect(jumpButton(page)).toBeHidden();
  });

  test('desktop view has no button in the page', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect(feed.feedItems).toHaveCount(POSTS);
    await expect.poll(selectedNumber(feed)).toBe(1);
    await page.waitForTimeout(300);
    await expect(jumpButton(page)).toHaveCount(0);
  });
});

test.describe('jump button, a rule filters out unread posts 5 and 13, 6 and 7 read', () => {
  // Posts 5 and 13 share the bookshelf text; hide-read is off, so read 6 and 7 stay shown
  test.use({
    mobile: true,
    world: JUMP_WORLD(),
    settings: { rulesConfig: '[shelf]\nallow content bookshelf\n' },
    gmValues: stateWithRead([2, 3, 4, 6, 7], { filter: '!$shelf' }),
  });

  test('tap skips the filtered unread post', async ({ page }) => {
    const feed = new FeedPage(page);
    const selected = selectedNumber(feed);
    await expect.poll(selected).toBe(1);
    await expect(page.locator('.item.filtered')).not.toHaveCount(0);
    await jumpButton(page).tap();
    await expect.poll(selected).toBe(8);
  });

  test('tap skips a post filtered after the page loaded', async ({ page }) => {
    const feed = new FeedPage(page);
    const selected = selectedNumber(feed);
    await expect.poll(selected).toBe(1);
    // A post filtered in place (as filterItems does) before the item list is rebuilt
    await page.evaluate(() => {
      const items = [...document.querySelectorAll('[data-testid^="feedItem-by-"]')];
      items.find((el) => el.textContent?.includes('(post 8)'))?.classList.add('filtered');
    });
    await jumpButton(page).tap();
    await expect.poll(selected).toBe(9);
  });
});

test.describe('jump button, hide-read on with posts 2 and 3 read', () => {
  test.use({
    mobile: true,
    world: JUMP_WORLD(),
    gmValues: stateWithRead([2, 3], { feedHideRead: true }),
  });

  test('hidden posts are skipped and not counted', async ({ page }) => {
    const feed = new FeedPage(page);
    const selected = selectedNumber(feed);
    await expect.poll(selected).toBe(1);
    await expect(jumpCount(page)).toHaveText(`1 / ${POSTS - 2}`);
    await jumpButton(page).tap();
    await expect.poll(selected).toBe(4);
    await expect(jumpCount(page)).toHaveText(`2 / ${POSTS - 2}`);
  });
});

test.describe('jump button, every post after the first read', () => {
  test.use({
    mobile: true,
    world: JUMP_WORLD(),
    gmValues: stateWithRead(Array.from({ length: POSTS - 1 }, (_, i) => i + 2)),
  });

  test('the button hides with no unread posts after the selection', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect(feed.feedItems).toHaveCount(POSTS);
    await expect.poll(selectedNumber(feed)).toBe(1);
    await page.waitForTimeout(300);
    await expect(jumpButton(page)).toBeHidden();
  });
});

test.describe('jump button, setting off', () => {
  test.use({
    mobile: true,
    world: JUMP_WORLD(),
    gmValues: stateWithRead([2, 3, 4]),
    settings: { mobileJumpButton: false },
  });

  test('setting off: no button', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect(feed.feedItems).toHaveCount(POSTS);
    await expect.poll(selectedNumber(feed)).toBe(1);
    await page.waitForTimeout(300);
    await expect(jumpButton(page)).toBeHidden();
  });
});

// ---- The jump button on a thread page: top-level replies ----

const THREAD_WORLD = (replies: number, nested: number) =>
  worldBuilder().withAccounts().withFeed(3).withReplies(0, replies, { nested });

/** Open a post's thread page (the fixture starts on the home feed). */
const openThread = async (page: Page, uri: string) => {
  const [, , did, , postRkey] = uri.split('/');
  await page.goto(`https://bsky.app/profile/${did}/post/${postRkey}`);
  await expect(page.locator('.item-selection-active')).toContainText('(post 1)');
};

/** The rkeys of the posts the selected item links to (its own post among them). */
const selectedLinks = (page: Page) =>
  page.evaluate(() =>
    [
      ...(document
        .querySelector('.item-selection-active')
        ?.querySelectorAll<HTMLAnchorElement>('a[href*="/post/"]') ?? []),
    ].map((a) => a.pathname.split('/')[4])
  );

/** The top-level reply rkeys in page order (bsky.app sorts replies by likes). */
const topLevelInPageOrder = (page: Page, rkeys: string[]) =>
  page.evaluate(
    (keys) =>
      [...document.querySelectorAll<HTMLElement>('div[data-testid^="postThreadItem-by-"]')]
        .map((el) =>
          keys.find((k) => el.querySelector(`a[href$="/post/${k}"]`) && !!el.offsetParent)
        )
        .filter((k): k is string => !!k),
    rkeys
  );

test.describe('jump button on a thread', () => {
  const world = THREAD_WORLD(4, 2);
  const refs = world.refs();
  test.use({ mobile: true, world });

  const topLevel = refs.topLevelReplies[0].map(rkey);

  test.beforeEach(async ({ page }) => {
    await openThread(page, refs.feed[0]);
    await expect(page.getByText('(reply 1.1)').filter({ visible: true }).first()).toBeAttached();
  });

  test('tap goes to each top-level reply in turn, skipping nested ones', async ({ page }) => {
    const order = await topLevelInPageOrder(page, topLevel);
    expect([...order].sort()).toEqual([...topLevel].sort());
    await expect(jumpButton(page)).toHaveAttribute('aria-label', 'Next reply');
    for (let i = 0; i < order.length; i++) {
      await jumpButton(page).tap();
      await expect.poll(() => selectedLinks(page)).toContain(order[i]);
      await expect(page.locator('.item-selection-active')).toContainText(/\(reply \d+\)/);
    }
  });

  test('long-press goes back to the previous top-level reply', async ({ page }) => {
    const order = await topLevelInPageOrder(page, topLevel);
    await press(page, 50);
    await expect.poll(() => selectedLinks(page)).toContain(order[0]);
    await press(page, 50);
    await expect.poll(() => selectedLinks(page)).toContain(order[1]);
    // Back past the nested reply between them, to the first top-level reply
    await press(page, 750);
    await expect.poll(() => selectedLinks(page)).toContain(order[0]);
    await expect(jumpCount(page)).toHaveText('1 / 4');
  });

  // Canary: PostItemHandler.jumpTargetIndexes tells nested replies by this marker
  test('nested replies carry the 2px thread-line marker in their first row', async ({ page }) => {
    const markers = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('div[data-testid^="postThreadItem-by-"]')]
        .filter((el) => /\(reply \d+\.\d+\)/.test(el.textContent ?? '') && !!el.offsetParent)
        .map((el) => {
          const row = [...el.children].find(
            (child) => !/(^|\s)(item-|bsky-nav)/.test((child as HTMLElement).className || '')
          );
          return !!row?.querySelector('div[style*="width: 2px"]');
        })
    );
    expect(markers.length).toBeGreaterThan(0);
    expect(markers.every(Boolean)).toBe(true);
  });

  test('the counter shows the top-level reply position', async ({ page }) => {
    await expect(jumpCount(page)).toHaveText('0 / 4');
    await jumpButton(page).tap();
    await expect(jumpCount(page)).toHaveText('1 / 4');
    await jumpButton(page).tap();
    await expect(jumpCount(page)).toHaveText('2 / 4');
  });
});

test.describe('jump button on a thread with one top-level reply', () => {
  const world = THREAD_WORLD(1, 3);
  test.use({ mobile: true, world });

  test('a thread with one top-level reply hides the button once it is selected', async ({
    page,
  }) => {
    await openThread(page, world.refs().feed[0]);
    await expect(jumpButton(page)).toBeVisible();
    await jumpButton(page).tap();
    await expect(page.locator('.item-selection-active')).toContainText('(reply 1)');
    await expect(jumpButton(page)).toBeHidden();
  });
});

/**
 * Choosing per post what a watch reports (Replies / Reposts / Quotes) against the fake Bluesky:
 * the watch menu (right-click or long press on the bell, or W on the focused post) and the
 * checkboxes in the Watched tab. A new watch takes its defaults from "Watch reposts by default"
 * (`watchReposts`, off) and "Watch quotes by default" (`watchQuotes`, on). How deep the replies go is
 * in watch-depth.spec.ts.
 *
 * As in watch-reposts-quotes.spec.ts, activity is written into the fake's world, then the
 * page's clock jumps past the poller's next round.
 */

import type { Page } from '@playwright/test';
import { FAKE_NOW, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect, type Fake } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';

const BELL = '.bsky-nav-watch-btn';
const MENU = '.bsky-nav-watch-menu';
const TOAST = '.bsky-nav-toast[data-toast-kind="watch"]';
const WATCHED_PANEL = '[data-testid="notificationsScreen"] .bsky-nav-watched-panel';
const MINUTE = 60_000;
const NOW_MS = Date.parse(FAKE_NOW);
const AFTER_START = new Date(NOW_MS + 2.5 * MINUTE).toISOString();
const REPLY = 'Agreed, and the second half is even better.';

test.use({ world: worldBuilder().withAccounts().withFeed(5) });

const rkey = (uri: string) => uri.split('/').pop()!;

/** The menu's item for a kind. */
const item = (page: Page, label: string) =>
  page.locator(MENU).getByRole('menuitemcheckbox', { name: label });

async function firstSelected(page: Page) {
  const feed = new FeedPage(page);
  await expect.poll(selectedNumber(feed)).toBe(1);
  return feed;
}

/** The stored watch record for a post, or undefined. */
async function storedWatch(fake: Fake, uri: string) {
  const raw = (await fake.gm())['bluesky_navigator_watches'] as string | undefined;
  return raw ? JSON.parse(raw).watches?.[rkey(uri)] : undefined;
}

/** Wait until the watch's baseline (and, for `kinds`, theirs) is stored. */
async function baselined(fake: Fake, uri: string, kinds: string[] = []) {
  await expect
    .poll(async () => {
      const record = await storedWatch(fake, uri);
      return Boolean(record?.baselined) && kinds.every((kind) => record?.[kind]);
    })
    .toBe(true);
}

/** Another followed account than the post's author. */
function otherAccount(fake: Fake, uri: string) {
  const author = fake.world.posts.get(uri)!.authorDid;
  return [...fake.world.follows].find((did) => did !== author)!;
}

/** Jump the page's clock past the poller's next round. */
async function poll(page: Page) {
  const pageNow = await page.evaluate(() => Date.now());
  expect(pageNow - NOW_MS, 'the test reached the jump within a minute').toBeLessThan(MINUTE);
  await page.clock.fastForward(NOW_MS + 4 * MINUTE - pageNow);
}

test('right-click on the bell opens the menu, starting a watch with the defaults', async ({
  page,
  fake,
}) => {
  const feed = await firstSelected(page);
  const bell = feed.feedItems.first().locator(BELL);
  await expect(bell).toHaveAttribute('aria-pressed', 'false');
  await bell.click({ button: 'right' });

  await expect(page.locator(MENU)).toBeVisible();
  await expect(item(page, 'Replies')).toHaveAttribute('aria-checked', 'true');
  await expect(item(page, 'Reposts')).toHaveAttribute('aria-checked', 'false');
  await expect(item(page, 'Quotes')).toHaveAttribute('aria-checked', 'true');
  await expect(bell).toHaveAttribute('aria-pressed', 'true');
  await expect(bell).toHaveAttribute('aria-expanded', 'true');
  const record = await storedWatch(fake, fake.refs.feed[0]);
  expect(record.kinds).toEqual({ replies: true, reposts: false, quotes: true });

  // A click toggles a kind; the menu stays open
  await item(page, 'Quotes').click();
  await expect(item(page, 'Quotes')).toHaveAttribute('aria-checked', 'false');
  await expect(page.locator(MENU)).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page.locator(MENU)).toHaveCount(0);
  await expect(bell).toHaveAttribute('aria-expanded', 'false');
  // A plain click still just toggles the watch
  await bell.click();
  await expect(bell).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator(MENU)).toHaveCount(0);
});

test('a key held after it closed the menu is kept from the page until let go', async ({ page }) => {
  const feed = await firstSelected(page);
  // The keys that get past the script's window listeners, as the shortcuts' ones do
  await page.evaluate(() => {
    const keys: string[] = [];
    (window as unknown as { keysSeen: string[] }).keysSeen = keys;
    document.addEventListener('keydown', (event) => keys.push(event.key), true);
  });
  const keysSeen = () =>
    page.evaluate(() => (window as unknown as { keysSeen: string[] }).keysSeen.splice(0));
  for (const key of ['Escape', 'Tab']) {
    await feed.feedItems.first().locator(BELL).click({ button: 'right' });
    await expect(page.locator(MENU)).toBeVisible();
    await page.keyboard.down(key);
    await expect(page.locator(MENU)).toHaveCount(0);
    for (let i = 0; i < 3; i++) await page.keyboard.down(key);
    await page.keyboard.up(key);
    expect(await keysSeen()).toEqual([]);
    await page.keyboard.press(key);
    expect(await keysSeen()).toEqual([key]);
  }
});

test('a long press on the bell opens the menu without toggling the watch', async ({ page }) => {
  const feed = await firstSelected(page);
  const bell = feed.feedItems.first().locator(BELL);
  await bell.hover();
  await page.mouse.down();
  await expect(page.locator(MENU)).toBeVisible();
  await page.mouse.up();
  await expect(page.locator(MENU)).toBeVisible();
  // Opening the menu started the watch; the click ending the press didn't stop it
  await expect(bell).toHaveAttribute('aria-pressed', 'true');
});

test('W turns reposts on for one post: a new repost is reported for it only', async ({
  page,
  fake,
}) => {
  const feed = await firstSelected(page);
  const [first, second] = fake.refs.feed;
  // The second post is watched with the defaults (no reposts)
  await feed.feedItems.nth(1).locator(BELL).click();
  await expect(feed.feedItems.nth(1).locator(BELL)).toHaveAttribute('aria-pressed', 'true');
  // The pointer over the second post can select it; move it off and select the first again
  await page.mouse.move(0, 0);
  await feed.pressKey('Home');
  await expect.poll(selectedNumber(feed)).toBe(1);

  // The keyboard: W, then down over the depth to Reposts and Space
  await feed.pressKey('W');
  await expect(page.locator(MENU)).toBeVisible();
  await expect(item(page, 'Replies')).toBeFocused();
  await page.keyboard.press('j');
  await page.keyboard.press('j');
  await expect(item(page, 'Reposts')).toBeFocused();
  await page.keyboard.press(' ');
  await expect(item(page, 'Reposts')).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await expect(page.locator(MENU)).toHaveCount(0);
  // Escape didn't reach the script or bsky.app: the selection stays
  await expect.poll(selectedNumber(feed)).toBe(1);

  await baselined(fake, first, ['reposts']);
  await baselined(fake, second);
  for (const uri of [first, second]) {
    fake.world.addReposter({ uri, by: otherAccount(fake, uri), createdAt: AFTER_START });
  }
  await poll(page);

  const toast = page.locator(TOAST);
  await expect(toast).toBeVisible();
  await expect(toast).toContainText("reposted a post you're watching");
  await expect(feed.feedItems.first().locator('.bsky-nav-watch-count:not([hidden])')).toHaveText(
    '1'
  );
  await expect(feed.feedItems.nth(1).locator('.bsky-nav-watch-count:not([hidden])')).toHaveCount(0);
  expect((await storedWatch(fake, second)).reposts).toBeUndefined();
});

test('unchecking Replies suppresses reply alerts for that post', async ({ page, fake }) => {
  const feed = await firstSelected(page);
  const uri = fake.refs.feed[0];
  await feed.pressKey('W');
  await item(page, 'Reposts').click();
  await item(page, 'Replies').click();
  await expect(item(page, 'Replies')).toHaveAttribute('aria-checked', 'false');
  await page.keyboard.press('Escape');
  await baselined(fake, uri, ['reposts']);
  expect((await storedWatch(fake, uri)).kinds).toEqual({
    replies: false,
    reposts: true,
    quotes: true,
  });

  const other = otherAccount(fake, uri);
  fake.world.addPost({
    author: other,
    createdAt: AFTER_START,
    text: REPLY,
    replyTo: uri,
    timeline: false,
  });
  // A repost too, so the round is seen to run
  fake.world.addReposter({ uri, by: other, createdAt: AFTER_START });
  await poll(page);

  const toast = page.locator(TOAST);
  await expect(toast).toBeVisible();
  await expect(toast).toContainText("reposted a post you're watching");
  await expect(toast).not.toContainText('replied');
  await expect(feed.feedItems.first().locator('.bsky-nav-watch-count:not([hidden])')).toHaveText(
    '1'
  );
  const record = await storedWatch(fake, uri);
  expect(record.unseen).toEqual([]);
  expect(record.known.length).toBeGreaterThan(0);
});

test('unchecking the last kind in the menu stops watching', async ({ page }) => {
  const feed = await firstSelected(page);
  const bell = feed.feedItems.first().locator(BELL);
  await feed.pressKey('W');
  await expect(bell).toHaveAttribute('aria-pressed', 'true');
  await item(page, 'Quotes').click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await expect(item(page, 'Replies')).toHaveAttribute('aria-checked', 'false');
  await expect(bell).toHaveAttribute('aria-pressed', 'false');
  // Checking one again watches the post with just that kind
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(item(page, 'Reposts')).toHaveAttribute('aria-checked', 'true');
  await expect(item(page, 'Replies')).toHaveAttribute('aria-checked', 'false');
  await expect(bell).toHaveAttribute('aria-pressed', 'true');
});

test('the Watched tab shows and changes what each watch reports', async ({ page, fake }) => {
  const feed = await firstSelected(page);
  const uri = fake.refs.feed[0];
  await feed.pressKey('w');
  await expect(feed.feedItems.first().locator(BELL)).toHaveAttribute('aria-pressed', 'true');

  await feed.pressKey('Alt+w');
  const entry = page.locator(WATCHED_PANEL).locator(`[data-post-id="${rkey(uri)}"]`);
  const box = (label: string) => entry.getByRole('checkbox', { name: label });
  await expect(box('Replies')).toBeChecked();
  await expect(box('Reposts')).not.toBeChecked();
  await expect(box('Quotes')).toBeChecked();

  await box('Quotes').uncheck();
  await box('Reposts').check();
  await expect(box('Reposts')).toBeChecked();
  await expect(box('Reposts')).toBeFocused();
  await box('Replies').uncheck();
  await expect(box('Replies')).not.toBeChecked();
  await expect
    .poll(async () => (await storedWatch(fake, uri))?.kinds)
    .toEqual({ replies: false, reposts: true, quotes: false });

  // The last one off stops watching (click: the entry goes away, so there is no state to wait on)
  await box('Reposts').click();
  await expect(entry).toHaveCount(0);
  expect((await storedWatch(fake, uri)).removedAt).toBeTruthy();
});

/**
 * New reposts and quotes of watched posts against the fake Bluesky: the "Watch reposts by default"
 * (`watchReposts`, off by default) and "Watch quotes by default" (`watchQuotes`, on) settings. The poller lists reposters (app.bsky.feed.getRepostedBy) or quotes
 * (app.bsky.feed.getQuotes) only when the post's count from getPostThread grew, after a silent
 * baseline when the post is watched.
 *
 * As in watch-threads.spec.ts, the activity is written into the fake's world, then the page's
 * clock jumps past the poller's next round (every 3 minutes by default).
 */

import type { Page } from '@playwright/test';
import { FAKE_NOW, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect, type Fake } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';

const BELL = '.bsky-nav-watch-btn';
const TOAST = '.bsky-nav-toast[data-toast-kind="watch"]';
const WATCHED_PANEL = '[data-testid="notificationsScreen"] .bsky-nav-watched-panel';
const MINUTE = 60_000;
const NOW_MS = Date.parse(FAKE_NOW);
const AFTER_START = new Date(NOW_MS + 2.5 * MINUTE).toISOString();
const QUOTE = 'This is the take of the week.';
const REPLY = 'Agreed, and the second half is even better.';

test.use({ world: worldBuilder().withAccounts().withFeed(5) });

const rkey = (uri: string) => uri.split('/').pop()!;

/** Wait for the first post to be selected, watch it, and wait for the bell. */
async function watchFirst(page: Page) {
  const feed = new FeedPage(page);
  await expect.poll(selectedNumber(feed)).toBe(1);
  await feed.pressKey('w');
  await expect(feed.selectedPost.locator(BELL)).toHaveAttribute('aria-pressed', 'true');
  return feed;
}

/** The stored watch record for a post, or undefined. */
async function storedWatch(fake: Fake, uri: string) {
  const raw = (await fake.gm())['bluesky_navigator_watches'] as string | undefined;
  return raw ? JSON.parse(raw).watches?.[rkey(uri)] : undefined;
}

/**
 * Wait until the watch's baseline for `kinds` is stored. Activity added to the world before
 * then would land in the baseline (the listing runs a moment after the thread fetch).
 */
async function baselined(fake: Fake, uri: string, kinds: string[]) {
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

/** Count the script's thread and listing requests (getRepostedBy, getQuotes). */
function countListings(page: Page) {
  const counts = { threads: 0, reposts: 0, quotes: 0 };
  page.context().on('request', (request) => {
    const url = request.url();
    if (url.includes('/xrpc/app.bsky.feed.getPostThread')) counts.threads++;
    if (url.includes('/xrpc/app.bsky.feed.getRepostedBy')) counts.reposts++;
    if (url.includes('/xrpc/app.bsky.feed.getQuotes')) counts.quotes++;
  });
  return counts;
}

test.describe('with both settings on', () => {
  test.use({ settings: { watchReposts: true, watchQuotes: true } });

  test('a new repost: toast, count on the bell, and the reposter in the Watched tab', async ({
    page,
    fake,
  }) => {
    const feed = await watchFirst(page);
    const uri = fake.refs.feed[0];
    await baselined(fake, uri, ['reposts', 'quotes']);
    const reposter = fake.world.accounts.get(otherAccount(fake, uri))!;
    fake.world.addReposter({ uri, by: reposter.did, createdAt: AFTER_START });
    await poll(page);

    const toast = page.locator(TOAST);
    await expect(toast).toBeVisible();
    await expect(toast).toContainText("reposted a post you're watching");
    await expect(toast).toContainText(reposter.displayName);
    const item = feed.feedItems.first();
    await expect(item.locator('.bsky-nav-watch-count:not([hidden])')).toHaveText('1');
    await expect(item.locator(BELL)).toHaveAttribute('aria-label', /1 new repost/);

    await feed.pressKey('Alt+w');
    const entry = page.locator(WATCHED_PANEL).locator(`[data-post-id="${rkey(uri)}"]`);
    await expect(entry.locator('.bsky-nav-watched-reposts')).toContainText(reposter.displayName);
    await expect(entry.locator('.bsky-nav-watched-summary')).toHaveText('1 new repost');

    // Mark seen clears it
    await entry.locator('[data-watched-action="mark-seen"]').click();
    await expect(entry.locator('.bsky-nav-watched-reposts')).toHaveCount(0);
    await expect(page.locator('.bsky-nav-watch-nav-badge:not([hidden])')).toHaveCount(0);
  });

  test('a new quote: toast with its text, and the quote in the Watched tab', async ({
    page,
    fake,
  }) => {
    const feed = await watchFirst(page);
    const uri = fake.refs.feed[0];
    await baselined(fake, uri, ['reposts', 'quotes']);
    fake.world.addQuote({
      uri,
      author: otherAccount(fake, uri),
      text: QUOTE,
      createdAt: AFTER_START,
    });
    await poll(page);

    const toast = page.locator(TOAST);
    await expect(toast).toBeVisible();
    await expect(toast).toContainText("quoted a post you're watching");
    await expect(toast).toContainText(QUOTE);
    await expect(feed.feedItems.first().locator('.bsky-nav-watch-count:not([hidden])')).toHaveText(
      '1'
    );

    await feed.pressKey('Alt+w');
    const entry = page.locator(WATCHED_PANEL).locator(`[data-post-id="${rkey(uri)}"]`);
    await expect(entry.locator('.bsky-nav-watched-quotes .bsky-nav-watched-reply-text')).toHaveText(
      QUOTE
    );
  });

  test.describe('opened', () => {
    // Opening a post from the Watched tab loads its page afresh
    test.use({
      settings: {
        watchReposts: true,
        watchQuotes: true,
        savePostState: false,
        hoverToFocus: false,
      },
      persistGm: true,
    });

    /** Watch the first feed post, and have the poller find a repost and a quote of it. */
    async function getRepostAndQuote(page: Page, fake: Fake) {
      const feed = await watchFirst(page);
      const uri = fake.refs.feed[0];
      await baselined(fake, uri, ['reposts', 'quotes']);
      const other = otherAccount(fake, uri);
      fake.world.addReposter({ uri, by: other, createdAt: AFTER_START });
      const quote: string = fake.world.addQuote({
        uri,
        author: other,
        text: QUOTE,
        createdAt: AFTER_START,
      });
      await poll(page);
      await expect.poll(unseen(fake, uri)).toEqual({ reposts: 1, quotes: 1, readQuotes: 0 });
      await feed.pressKey('Alt+w');
      const entry = page.locator(WATCHED_PANEL).locator(`[data-post-id="${rkey(uri)}"]`);
      return { uri, quote, entry };
    }

    /** What the stored watch lists, and how many of its quotes are read. */
    const unseen = (fake: Fake, uri: string) => async () => {
      const record = await storedWatch(fake, uri);
      const quotes: { readAt?: string }[] = record.quotes.unseen;
      return {
        reposts: record.reposts.unseen.length,
        quotes: quotes.length,
        readQuotes: quotes.filter((entry) => entry.readAt).length,
      };
    };

    const selectedText = (page: Page) => () =>
      page.evaluate(() => document.querySelector('.item-selection-active')?.textContent ?? '');
    const navBadge = (page: Page) =>
      page.locator('.bsky-nav-watch-nav-badge:not([hidden])').first();

    test('opening the watched post clears its repost, not its quote', async ({ page, fake }) => {
      const { uri, entry } = await getRepostAndQuote(page, fake);
      await expect(navBadge(page)).toHaveText('2');
      await entry.locator('.bsky-nav-watched-entry-link').click();
      await expect(page).toHaveURL(new RegExp(`/post/${rkey(uri)}$`));
      await expect.poll(selectedText(page)).toContain('(post 1)');
      await expect(navBadge(page)).toHaveText('1');
      expect(await unseen(fake, uri)()).toEqual({ reposts: 0, quotes: 1, readQuotes: 0 });
    });

    test('a quote opened on its own page is read on moving off it', async ({ page, fake }) => {
      const { uri, quote, entry } = await getRepostAndQuote(page, fake);
      fake.world.addPost({
        author: fake.world.posts.get(uri)!.authorDid,
        createdAt: AFTER_START,
        text: REPLY,
        replyTo: quote,
        timeline: false,
      });
      await entry
        .locator('.bsky-nav-watched-quotes .bsky-nav-watched-reply-link')
        .filter({ hasText: QUOTE })
        .click();
      await expect(page).toHaveURL(new RegExp(`/post/${rkey(quote)}$`));
      await expect.poll(selectedText(page)).toContain(QUOTE);
      await expect(page.locator('[data-testid^="postThreadItem-by-"]')).toHaveCount(2);
      // Opening it clears nothing: neither the quote nor the watched post's repost
      await expect(navBadge(page)).toHaveText('2');
      expect(await unseen(fake, uri)()).toEqual({ reposts: 1, quotes: 1, readQuotes: 0 });

      await page.keyboard.press('j');
      await expect.poll(selectedText(page)).toContain(REPLY);
      await expect(navBadge(page)).toHaveText('1');
      expect(await unseen(fake, uri)()).toEqual({ reposts: 1, quotes: 1, readQuotes: 1 });
    });
  });

  test('no new activity: no listing requests after the baseline, and no toast', async ({
    page,
    fake,
  }) => {
    const counts = countListings(page);
    await watchFirst(page);
    await baselined(fake, fake.refs.feed[0], ['reposts', 'quotes']);
    // The baseline lists at most one page of each kind (none for a zero count)
    expect(counts.reposts).toBeLessThanOrEqual(1);
    expect(counts.quotes).toBeLessThanOrEqual(1);
    const afterBaseline = { ...counts };
    await poll(page);
    // The round fetches the thread; a listing would follow it within a second
    await expect.poll(() => counts.threads).toBeGreaterThan(afterBaseline.threads);
    await page.waitForTimeout(2500);
    expect({ reposts: counts.reposts, quotes: counts.quotes }).toEqual({
      reposts: afterBaseline.reposts,
      quotes: afterBaseline.quotes,
    });
    await expect(page.locator(TOAST)).toHaveCount(0);
  });
});

test.describe('with the settings off', () => {
  test.use({ settings: { watchReposts: false, watchQuotes: false } });

  test('reposts and quotes are not reported or requested; replies still are', async ({
    page,
    fake,
  }) => {
    const counts = countListings(page);
    const feed = await watchFirst(page);
    const uri = fake.refs.feed[0];
    await baselined(fake, uri, []);
    const other = otherAccount(fake, uri);
    fake.world.addReposter({ uri, by: other, createdAt: AFTER_START });
    fake.world.addQuote({ uri, author: other, text: QUOTE, createdAt: AFTER_START });
    fake.world.addPost({
      author: other,
      createdAt: AFTER_START,
      text: REPLY,
      replyTo: uri,
      timeline: false,
    });
    await poll(page);

    const toast = page.locator(TOAST);
    await expect(toast).toBeVisible();
    await expect(toast).toContainText("replied in a thread you're watching");
    await expect(feed.feedItems.first().locator('.bsky-nav-watch-count:not([hidden])')).toHaveText(
      '1'
    );
    expect({ reposts: counts.reposts, quotes: counts.quotes }).toEqual({ reposts: 0, quotes: 0 });
    const record = await storedWatch(fake, uri);
    expect(record.reposts).toBeUndefined();
    expect(record.quotes).toBeUndefined();
  });
});

/**
 * Marking a post read on touch, against the fake Bluesky in mobile view: swiping it left, and
 * "Mark as read" in the sheet a long press opens. Each marks the post touched, not the selected
 * one; on a watched thread that clears that new reply only, even with "Save post state" off.
 */

import type { Locator, Page } from '@playwright/test';
import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect, type Fake } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';

const STATE_KEY = 'bluesky_state';
const WATCHES_KEY = 'bluesky_navigator_watches';
const SHEET = '.bottom-sheet-visible';
const THREAD_ITEM = '[data-testid^="postThreadItem-by-"]';
const NEW_ITEM = `${THREAD_ITEM}[data-bsky-nav-new-reply]`;
const WATCHED_AT = '2026-06-01T10:00:00.000Z';

const rkey = (uri: string) => uri.split('/').pop()!;

/**
 * Fire a touch event on a post, its finger `dx` pixels right of the middle. A plain Event with
 * `touches` added, not a TouchEvent (Firefox desktop has no TouchEvent constructor).
 */
const touch = (item: Locator, type: string, dx = 0) =>
  item.evaluate(
    (el, { eventType, offset }) => {
      const rect = el.getBoundingClientRect();
      const finger = {
        clientX: rect.left + rect.width / 2 + offset,
        clientY: rect.top + rect.height / 2,
      };
      const touches = eventType === 'touchend' ? [] : [finger];
      const event = new Event(eventType, { bubbles: true, cancelable: true });
      el.dispatchEvent(Object.assign(event, { touches }));
    },
    { eventType: type, offset: dx }
  );

async function swipeLeft(item: Locator) {
  await touch(item, 'touchstart');
  await touch(item, 'touchmove', -60);
  await touch(item, 'touchmove', -180);
  await touch(item, 'touchend');
}

/** Long-press a post and pick "Mark as read". Any scrolling cancels a long press, so try again. */
async function markReadInSheet(page: Page, item: Locator) {
  const sheet = page.locator(SHEET);
  await expect(async () => {
    await touch(item, 'touchend');
    await touch(item, 'touchstart');
    await expect(sheet).toBeVisible({ timeout: 2000 });
  }).toPass();
  await touch(item, 'touchend');
  await sheet.getByRole('button', { name: 'Mark as read' }).click();
  await expect(page.locator('.bottom-sheet')).toHaveCount(0);
}

/** The post ids marked read in the stored state, once a pending save is done. */
async function readIds(page: Page, fake: Fake): Promise<string[]> {
  await page.clock.fastForward(5_000); // the read state is saved a second after a change
  const raw = (await fake.gm())[STATE_KEY] as string | undefined;
  return Object.keys((raw && JSON.parse(raw).seen) || {});
}

test.describe('on Home', () => {
  test.use({ mobile: true, world: worldBuilder().withAccounts().withFeed(5) });

  test('swiping a post left marks it read, and no other', async ({ page, fake }) => {
    const feed = new FeedPage(page);
    await expect(feed.feedItems).toHaveCount(5);
    await expect.poll(selectedNumber(feed)).toBe(1);

    await swipeLeft(feed.feedItems.nth(1));
    await expect(feed.feedItems.nth(1)).toHaveClass(/item-read/);
    // The selection goes on to the next unread post, without marking the one it leaves
    await expect.poll(selectedNumber(feed)).toBe(3);
    await expect(feed.readPosts).toHaveCount(1);
    expect(await readIds(page, fake)).toEqual([rkey(fake.refs.feed[1])]);
  });
});

test.describe('on a watched thread, with "Save post state" off', () => {
  const world = () => worldBuilder().withAccounts().withFeed(3).withReplies(0, 3);
  const refs = world().refs();
  const [post] = refs.feed as string[];
  const replies = refs.replies[0] as string[];
  const pageUrl = `https://bsky.app/profile/${post.split('/')[2]}/post/${rkey(post)}`;
  const watch = {
    postId: rkey(post),
    url: new URL(pageUrl).pathname,
    uri: post,
    authorDid: post.split('/')[2],
    authorHandle: null,
    snippet: '',
    watchedAt: WATCHED_AT,
    updatedAt: WATCHED_AT,
    lastActivityAt: WATCHED_AT,
    removedAt: null,
    baselined: true,
    knownBefore: null,
    known: replies,
    unseen: replies.map((uri, i) => ({
      uri,
      rkey: rkey(uri),
      authorDid: uri.split('/')[2],
      text: '',
      indexedAt: `2026-06-01T09:0${9 - i}:00.000Z`,
    })),
    unavailable: false,
  };
  test.use({
    mobile: true,
    world: world(),
    gmValues: {
      [WATCHES_KEY]: JSON.stringify({ version: 1, watches: { [watch.postId]: watch } }),
    },
    // Without the login the script doesn't look for new replies itself
    settings: { savePostState: false, atprotoIdentifier: '', atprotoPassword: '' },
  });

  const replyItem = (page: Page, n: number) =>
    page.locator(THREAD_ITEM).filter({ hasText: `(reply ${n})` });
  const selectedText = (page: Page) => async () =>
    page.evaluate(() => document.querySelector('.item-selection-active')?.textContent ?? '');

  test.beforeEach(async ({ page }) => {
    await page.goto(pageUrl);
    await expect(page.locator(NEW_ITEM)).toHaveCount(3);
    // Arriving selects the oldest new reply, here the first of the three on the page
    await expect.poll(selectedText(page)).toContain('(reply 3)');
  });

  /** Only reply 2 has been read, in the page, in the watch and in the read state. */
  async function expectOnlyReply2Read(page: Page, fake: Fake) {
    await expect(page.locator(NEW_ITEM)).toHaveCount(2);
    await expect(replyItem(page, 2)).toHaveClass(/item-read/);
    await expect(replyItem(page, 2)).not.toHaveAttribute('data-bsky-nav-new-reply', '');
    expect(await readIds(page, fake)).toEqual([rkey(replies[1])]);
    const stored = JSON.parse((await fake.gm())[WATCHES_KEY] as string);
    const { unseen } = stored.watches[watch.postId] as typeof watch;
    expect(unseen.map((entry) => 'readAt' in entry)).toEqual([false, true, false]);
  }

  test('swiping a new reply left clears it only', async ({ page, fake }) => {
    await swipeLeft(replyItem(page, 2));
    // The selection goes on to the next unread one, without marking the one it leaves
    await expect.poll(selectedText(page)).toContain('(reply 1)');
    await expectOnlyReply2Read(page, fake);
  });

  test('"Mark as read" in the sheet clears that new reply only', async ({ page, fake }) => {
    await markReadInSheet(page, replyItem(page, 2));
    await expectOnlyReply2Read(page, fake);
    expect(await selectedText(page)()).toContain('(reply 3)');
  });

  test("the page's own post stays unread, as it isn't one of them", async ({ page, fake }) => {
    const own = page.locator(THREAD_ITEM).filter({ hasText: '(post 1)' }).first();
    await swipeLeft(own);
    await expect.poll(selectedText(page)).toContain('(reply 2)');
    await expect(own).not.toHaveClass(/item-read/);
    await expect(page.locator(NEW_ITEM)).toHaveCount(3);
    expect(await readIds(page, fake)).toEqual([]);
  });
});

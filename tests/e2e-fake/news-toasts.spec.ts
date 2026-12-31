/**
 * Toasts for Bluesky's own notifications: they come from what the script stores of those, once each,
 * and dismissing one tells Bluesky nothing.
 */

import type { Page, Request } from '@playwright/test';
import { timeAgo, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect, type Fake } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const TOAST = '.bsky-nav-toast';
const NEWS_KEY = /^bluesky_navigator_news_did:/;
/** Toasts stay until dismissed, so a jump of the clock can't time one out unseen. */
const KEEP_TOASTS = { toastDuration: 10, hoverToFocus: false };
const MY_POST = 'What I wrote about sourdough.';

const world = worldBuilder().withAccounts().withFeed(5);
const { feed } = (world.build(), world.refs()) as { feed: string[] };

test.use({ world, settings: KEEP_TOASTS, persistGm: true });

type Item = { uri: string; shown?: boolean; readAt?: string; unreadAt?: string };

const rkey = (uri: string) => uri.split('/').pop()!;
const toasts = (page: Page) => page.locator(TOAST);

/** What the script has stored of the account's notifications. */
async function storedItems(page: Page): Promise<Item[]> {
  const values = await page.evaluate(() =>
    (window as unknown as { __fakeGm: { dump(): Record<string, string> } }).__fakeGm.dump()
  );
  const key = Object.keys(values).find((name) => NEWS_KEY.test(name));
  return key ? JSON.parse(values[key]).items : [];
}

/** Whether a request is one of the script's for notifications; bsky.app asks for fewer. */
const isScriptFetch = (request: Request) =>
  /notification\.listNotifications\?.*limit=100\b/.test(request.url());

/** Count what the tabs send from now on. */
function watchRequests(page: Page) {
  const sent = { fetches: 0, seen: [] as string[] };
  page.context().on('request', (request) => {
    if (isScriptFetch(request)) sent.fetches += 1;
    if (request.method() === 'POST' && request.url().includes('notification.updateSeen')) {
      sent.seen.push(request.postDataJSON().seenAt);
    }
  });
  return sent;
}

async function ready(page: Page) {
  await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
  // Its first fetch, which finds nothing yet
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          Object.keys(
            (window as unknown as { __fakeGm: { dump(): object } }).__fakeGm.dump()
          ).filter((name) => name.startsWith('bluesky_navigator_news_did:')).length
      )
    )
    .toBe(1);
}

const nextFetch = (page: Page) => page.clock.fastForward(31 * SECOND);

/** Somebody did something, a while before the page was opened unless told. */
function notify(fake: Fake, reason: string, author: string, options: Record<string, unknown> = {}) {
  const collection = { like: 'feed.like', follow: 'graph.follow' }[reason] ?? 'feed.post';
  const did = fake.world.resolve(author);
  const uri = `at://${did}/app.bsky.${collection}/n${fake.world.notifications.length}`;
  fake.world.notifications.push({ uri, author, reason, indexedAt: timeAgo(5), ...options });
}

const myPost = (fake: Fake): string =>
  fake.world.addPost({
    author: 'demo.test',
    createdAt: timeAgo(60),
    text: MY_POST,
    timeline: false,
  });

test('a like shows the post that was liked, and is not told again after a reload', async ({
  page,
  fake,
}) => {
  await ready(page);
  notify(fake, 'like', 'orla.test', { reasonSubject: myPost(fake) });
  notify(fake, 'follow', 'tobias.test');
  await nextFetch(page);
  await expect(toasts(page)).toHaveCount(2);
  const like = toasts(page).filter({ hasText: 'liked your post' });
  await expect(like.locator('.bsky-nav-toast-preview')).toHaveText(MY_POST);
  await expect(toasts(page).filter({ hasText: 'followed you' })).toHaveCount(1);

  await page.reload();
  await ready(page);
  const sent = watchRequests(page);
  await nextFetch(page);
  await expect.poll(() => sent.fetches).toBeGreaterThan(0);
  notify(fake, 'follow', 'orla.test');
  await page.clock.fastForward(MINUTE);
  await expect(toasts(page)).toHaveCount(1);
  await expect(toasts(page)).toContainText('followed you');
});

test.describe('two tabs', () => {
  test.use({ sharedGm: true });

  test('make one request in 30 seconds between them, and show one toast', async ({
    page,
    fake,
  }) => {
    await ready(page);
    const other = await fake.openTab('/');
    await ready(other);
    const sent = watchRequests(page);
    notify(fake, 'mention', 'orla.test');
    await nextFetch(page);
    const counts = async () => (await toasts(page).count()) + (await toasts(other).count());
    await expect.poll(counts).toBe(1);
    expect(sent.fetches).toBe(1);
    await nextFetch(page);
    await expect.poll(() => sent.fetches).toBe(2);
    expect(await counts()).toBe(1);
  });
});

for (const [name, dismiss] of [
  ['x', (page: Page) => page.keyboard.press('x')],
  ['X', (page: Page) => page.keyboard.press('Shift+X')],
  ['its ×', (page: Page) => toasts(page).locator('.bsky-nav-toast-close').click()],
] as const) {
  test(`${name} hides a toast and tells Bluesky nothing`, async ({ page, fake }) => {
    await ready(page);
    const sent = watchRequests(page);
    notify(fake, 'mention', 'orla.test');
    await nextFetch(page);
    await expect(toasts(page)).toHaveCount(1);
    await dismiss(page);
    await expect(toasts(page)).toHaveCount(0);
    await nextFetch(page);
    await expect.poll(() => sent.fetches).toBe(2);
    expect(sent.seen).toEqual([]);
    expect(await storedItems(page)).toHaveLength(1);
  });
}

test('a click on a toast opens Notifications, and only that page tells Bluesky', async ({
  page,
  fake,
}) => {
  await ready(page);
  const sent = watchRequests(page);
  notify(fake, 'mention', 'orla.test');
  await nextFetch(page);
  await toasts(page).locator('.bsky-nav-toast-author').click();
  await expect(page).toHaveURL(/\/notifications$/);
  // bsky.app's own request has the time of opening the page; the script's had the toast's
  await expect.poll(() => sent.seen.length).toBeGreaterThan(0);
  const opened = Date.parse(timeAgo(0));
  expect(sent.seen.filter((at) => Date.parse(at) < opened)).toEqual([]);
});

test.describe('with toasts off', () => {
  test.use({ settings: { ...KEEP_TOASTS, toastNotifications: false } });

  test('notifications are still fetched', async ({ page, fake }) => {
    await ready(page);
    notify(fake, 'mention', 'orla.test');
    await nextFetch(page);
    await expect.poll(async () => (await storedItems(page)).map((i) => i.shown)).toEqual([true]);
    await expect(toasts(page)).toHaveCount(0);
  });

  test.describe('and both kinds off', () => {
    test.use({
      settings: { toastNotifications: false, newsReplies: false, newsLikes: false },
    });

    test('nothing is fetched', async ({ page }) => {
      await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
      const sent = watchRequests(page);
      await page.clock.fastForward(2 * MINUTE);
      await page.clock.runFor(5 * SECOND);
      expect(sent.fetches).toBe(0);
      expect(await storedItems(page)).toEqual([]);
    });
  });
});

test.describe('in test mode', () => {
  test.use({ settings: { ...KEEP_TOASTS, toastTestMode: true } });

  test('the newest notification shows on every load, seen or not', async ({ page, fake }) => {
    await ready(page);
    notify(fake, 'like', 'orla.test', { reasonSubject: myPost(fake) });
    for (let load = 0; load < 2; load += 1) {
      await page.reload();
      await ready(page);
      await page.clock.fastForward(3 * SECOND);
      await expect(toasts(page).filter({ hasText: MY_POST })).toHaveCount(1);
    }
  });
});

test.describe('a reply that a watched thread lists', () => {
  const reply = 'at://did:plc:someone/app.bsky.feed.post/listed';
  const watch = {
    postId: rkey(feed[0]),
    uri: feed[0],
    url: `/profile/${feed[0].split('/')[2]}/post/${rkey(feed[0])}`,
    authorDid: feed[0].split('/')[2],
    authorHandle: 'tobias.test',
    snippet: 'A watched thread',
    watchedAt: timeAgo(600),
    updatedAt: timeAgo(5),
    lastActivityAt: timeAgo(5),
    removedAt: null,
    baselined: true,
    known: [reply],
    knownBefore: null,
    unseen: [
      {
        ...{ uri: reply, rkey: 'listed', authorDid: 'did:plc:someone' },
        ...{ authorHandle: 'someone.test', authorName: 'Someone', authorAvatar: '' },
        ...{ text: 'A reply', indexedAt: timeAgo(5) },
      },
    ],
  };
  test.use({
    gmValues: {
      bluesky_navigator_watches: JSON.stringify({
        version: 1,
        watches: { [watch.postId]: watch },
      }),
    },
  });

  test('gets no second toast, nor once the watch is stopped', async ({ page, fake }) => {
    await ready(page);
    notify(fake, 'reply', 'orla.test', { uri: reply, reasonSubject: feed[0] });
    notify(fake, 'follow', 'orla.test');
    await nextFetch(page);
    await expect(toasts(page)).toHaveCount(1);
    await expect(toasts(page)).toContainText('followed you');
    await page.keyboard.press('w');
    await expect(new FeedPage(page).selectedPost.locator('[aria-pressed="true"]')).toHaveCount(0);
    const sent = watchRequests(page);
    await nextFetch(page);
    await expect.poll(() => sent.fetches).toBe(1);
    await expect(toasts(page)).toHaveCount(1);
  });
});

test('a watch gives no second toast for a reply that had one as a notification', async ({
  page,
  fake,
}) => {
  await ready(page);
  await page.keyboard.press('w');
  const watch = async () => {
    const stored = (await fake.gm()).bluesky_navigator_watches as string | undefined;
    return stored && JSON.parse(stored).watches[rkey(feed[0])];
  };
  await expect.poll(async () => (await watch())?.baselined).toBe(true);
  const createdAt = new Date(await page.evaluate(() => Date.now())).toISOString();
  const spec = { author: 'orla.test', createdAt, text: 'Told once.', timeline: false };
  const uri = fake.world.addPost({ ...spec, replyTo: feed[0] });
  notify(fake, 'reply', 'orla.test', { uri, reasonSubject: feed[0], indexedAt: createdAt });
  await nextFetch(page);
  await expect(toasts(page)).toContainText('replied to your post');
  await page.clock.fastForward(4 * MINUTE);
  await expect.poll(async () => (await watch())?.unseen.length).toBe(1);
  // What the watch tells comes at the end of its round
  await page.clock.runFor(5 * SECOND);
  await expect(toasts(page)).toHaveCount(1);
});

test('reading a post in a feed, and marking it unread, are noted', async ({ page, fake }) => {
  await ready(page);
  notify(fake, 'mention', 'tobias.test', { uri: feed[0] });
  await nextFetch(page);
  await expect(toasts(page)).toHaveCount(1);
  const marks = async () => {
    const [item] = await storedItems(page);
    return [Boolean(item?.readAt), Boolean(item?.unreadAt)];
  };
  expect(await marks()).toEqual([false, false]);
  await page.keyboard.press('.');
  await expect.poll(marks).toEqual([true, false]);
  await page.keyboard.press('.');
  await expect.poll(marks).toEqual([true, true]);
});

test('the settings are in the dialog, on by default', async ({ page }) => {
  await ready(page);
  await page.keyboard.press('Alt+.');
  const modal = page.locator('.config-modal');
  await modal.getByRole('tab', { name: 'Notifications' }).click();
  for (const label of [
    "Replies, mentions and quotes in What's new",
    "Likes, reposts and follows in What's new",
  ]) {
    await expect(modal.getByLabel(label)).toBeChecked();
  }
});

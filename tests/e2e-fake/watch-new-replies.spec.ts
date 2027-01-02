/**
 * Opening a watched thread marks the replies that were new: against the fake Bluesky, a watched
 * post with two older replies gets three new ones, found by the script's poller. Opening the
 * thread (the Watched tab's link, or the watch toast) clears none of them: the thread page marks
 * each of the three (`data-bsky-nav-new-reply` plus a "New" pill), focuses the oldest and lets
 * > / < move between them. Each clears on its own once read, on whatever page, or all at once
 * with the Watched tab's "Mark seen". The replies are kept in the watch record (`unseen`, with
 * read marks, src/watch/readMarks.js), which syncs. Both the Watched tab's links and the toast
 * load the thread page afresh, so these tests keep the GM values across page loads (`persistGm`),
 * as a script manager does.
 * Remote sync itself isn't faked: a second device is a new browser context seeded with the
 * first one's watch record and read state, which is what sync would bring it.
 *
 * As in watch-threads.spec.ts, the replies are written into the fake's world, then the page's
 * clock jumps past the poller's next round.
 */

import type { Page } from '@playwright/test';
import { FAKE_NOW, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect, type Fake } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { ThreadPage } from '../shared/pages/ThreadPage';
import { selectedNumber } from './helpers';
import { trending } from './topics-bar-helpers';

const BELL = '.bsky-nav-watch-btn';
const TOAST = '.bsky-nav-toast[data-toast-kind="watch"]';
const WATCHED_PANEL = '[data-testid="notificationsScreen"] .bsky-nav-watched-panel';
const THREAD_ITEM = '[data-testid^="postThreadItem-by-"]';
const NEW_ATTR = 'data-bsky-nav-new-reply';
const NEW_ITEM = `${THREAD_ITEM}[${NEW_ATTR}]`;
const MINUTE = 60_000;
const NOW_MS = Date.parse(FAKE_NOW);
const OLD_REPLIES = 2;
const NEW_TEXTS = [
  'First new reply: the oldest of the three.',
  'Second new reply, a little later.',
  'Third new reply, the newest.',
];

test.use({
  world: worldBuilder().withAccounts().withFeed(5).withReplies(0, OLD_REPLIES),
  // Selection is checked after clicks; a hover must not move it
  settings: { hoverToFocus: false },
  persistGm: true,
});

const STATE_KEY = 'bluesky_state';
const WATCHES_KEY = 'bluesky_navigator_watches';

const rkey = (uri: string) => uri.split('/').pop()!;

/** The stored watch record for a post, or undefined. */
async function storedWatch(fake: Fake, uri: string) {
  const raw = (await fake.gm())[WATCHES_KEY] as string | undefined;
  return raw ? JSON.parse(raw).watches?.[rkey(uri)] : undefined;
}

/** Watch the first feed post, add three replies from another account, and run a poll. */
async function watchAndGetNewReplies(page: Page, fake: Fake) {
  const feed = new FeedPage(page);
  await expect.poll(selectedNumber(feed)).toBe(1);
  const uri = fake.refs.feed[0];
  await feed.pressKey('w');
  await expect(feed.selectedPost.locator(BELL)).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => Boolean((await storedWatch(fake, uri))?.baselined)).toBe(true);

  const author = fake.world.posts.get(uri)!.authorDid;
  const other = [...fake.world.follows].find((did) => did !== author)!;
  const newUris: string[] = NEW_TEXTS.map((text, i) =>
    fake.world.addPost({
      author: other,
      createdAt: new Date(NOW_MS + 2 * MINUTE + i * 10_000).toISOString(),
      text,
      replyTo: uri,
      timeline: false,
    })
  );
  const pageNow = await page.evaluate(() => Date.now());
  expect(pageNow - NOW_MS, 'the test reached the jump within a minute').toBeLessThan(MINUTE);
  await page.clock.fastForward(NOW_MS + 4 * MINUTE - pageNow);
  await expect.poll(async () => (await storedWatch(fake, uri))?.unseen?.length).toBe(3);
  return { feed, uri, newUris };
}

/** Watch the selected post with replies to its replies, which a new watch leaves out. */
async function watchThreeLevels(feed: FeedPage) {
  await feed.pressKey('W');
  for (const key of ['ArrowDown', 'ArrowRight', 'ArrowRight', 'Escape']) {
    await feed.page.keyboard.press(key);
  }
}

/** The new replies stored for a post that have a read mark, by post id. */
async function storedReads(fake: Fake, uri: string): Promise<string[]> {
  const { unseen } = await storedWatch(fake, uri);
  return unseen
    .filter((reply: { readAt?: string }) => reply.readAt)
    .map((reply: { rkey: string }) => reply.rkey);
}

/** Check how many replies count as unread: on the watched post's bell, and on Notifications. */
async function expectUnread(page: Page, count: number) {
  const post = page
    .locator(`[data-testid^="feedItem-by-"], ${THREAD_ITEM}`)
    .filter({ hasText: '(post 1)' })
    .first();
  const counts = [
    post.locator('.bsky-nav-watch-count:not([hidden])'),
    page.locator('.bsky-nav-watch-nav-badge:not([hidden])'),
  ];
  await expect(post.locator(BELL)).toHaveAttribute('aria-pressed', 'true');
  for (const shown of counts) {
    if (count === 0) await expect(shown).toHaveCount(0);
    else await expect(shown.first()).toHaveText(String(count));
  }
}

/** Load Home afresh. */
async function reloadHome(page: Page) {
  await page.goto('https://bsky.app/');
  const feed = new FeedPage(page);
  await expect.poll(selectedNumber(feed)).toBe(1);
  return feed;
}

/** Open the watched post's thread from the Watched tab. */
async function openFromWatchedTab(page: Page, feed: FeedPage, uri: string) {
  await feed.pressKey('Alt+w');
  const entry = page.locator(WATCHED_PANEL).locator(`[data-post-id="${rkey(uri)}"]`);
  await expect(entry.locator('.bsky-nav-watched-reply')).toHaveCount(3);
  await entry.locator('.bsky-nav-watched-entry-link').click();
  await expect(page).toHaveURL(new RegExp(`/post/${rkey(uri)}$`));
}

/** The post ids the script has marked read so far. */
async function readIds(fake: Fake): Promise<string[]> {
  const raw = (await fake.gm())[STATE_KEY] as string | undefined;
  return Object.keys((raw && JSON.parse(raw).seen) || {});
}

const newItem = (page: Page, n: number) =>
  page.locator(THREAD_ITEM).filter({ hasText: NEW_TEXTS[n] });

const newItemWith = (page: Page, text: string) => page.locator(NEW_ITEM).filter({ hasText: text });

/** The text of the selected thread item. */
const selectedText = (page: Page) => async () =>
  page.evaluate(() => document.querySelector('.item-selection-active')?.textContent ?? '');

/** Check the three new replies are marked, the root and the older replies aren't. */
async function expectNewRepliesMarked(page: Page) {
  // Root post + two older replies + three new ones
  await expect(page.locator(THREAD_ITEM)).toHaveCount(1 + OLD_REPLIES + NEW_TEXTS.length);
  await expect(page.locator(NEW_ITEM)).toHaveCount(NEW_TEXTS.length);
  for (const text of NEW_TEXTS) {
    const item = page.locator(THREAD_ITEM).filter({ hasText: text });
    await expect(item).toHaveAttribute(NEW_ATTR, '');
    await expect(item.locator('.bsky-nav-new-reply-pill')).toHaveText('New');
  }
  for (let n = 1; n <= OLD_REPLIES; n++) {
    const item = page.locator(THREAD_ITEM).filter({ hasText: `(reply ${n})` });
    await expect(item).not.toHaveAttribute(NEW_ATTR, '');
    await expect(item.locator('.bsky-nav-new-reply-pill')).toHaveCount(0);
  }
  await expect(
    page.locator(THREAD_ITEM).filter({ hasText: '(post 1)' }).first()
  ).not.toHaveAttribute(NEW_ATTR, '');
}

test.describe('with the topics bar on', () => {
  const COMET = { id: 'comet', name: 'Comet' };
  const RAIL = { id: 'rail', name: 'Rail strike' };
  test.use({
    world: worldBuilder()
      .withAccounts()
      .withFeed(5)
      .withReplies(0, OLD_REPLIES)
      .withTrends([COMET, RAIL]),
    settings: { hoverToFocus: false, topicsBar: true, topicsBarSeconds: 60 },
    gmValues: trending(COMET, RAIL),
  });

  test('> and < still go through the new replies, and } and { through the topics', async ({
    page,
    fake,
  }) => {
    const { feed, uri } = await watchAndGetNewReplies(page, fake);
    await openFromWatchedTab(page, feed, uri);
    await expect.poll(selectedText(page)).toContain(NEW_TEXTS[0]);
    const topic = page.locator(
      '.bsky-nav-bar-topics .bsky-nav-bar-topic-item:not(.bsky-nav-bar-topic-leaving) strong'
    );
    const before = (await topic.textContent())!;
    await page.keyboard.press('}');
    await expect(topic).not.toHaveText(before);
    await page.keyboard.press('{');
    await expect(topic).toHaveText(before);
    expect(await selectedText(page)()).toContain(NEW_TEXTS[0]);

    await page.keyboard.press('>');
    await expect.poll(selectedText(page)).not.toContain(NEW_TEXTS[0]);
    await page.keyboard.press('<');
    await expect.poll(selectedText(page)).toContain(NEW_TEXTS[0]);
    await expect(topic).toHaveText(before);
  });
});

test('opening the thread from the Watched tab marks all three new replies; > / < move between them', async ({
  page,
  fake,
}) => {
  const { feed, uri } = await watchAndGetNewReplies(page, fake);
  await feed.pressKey('Alt+w');
  const entry = page.locator(WATCHED_PANEL).locator(`[data-post-id="${rkey(uri)}"]`);
  await expect(entry.locator('.bsky-nav-watched-reply')).toHaveCount(3);
  await entry.locator('.bsky-nav-watched-entry-link').click();

  await expect(page).toHaveURL(new RegExp(`/post/${rkey(uri)}$`));
  await expectNewRepliesMarked(page);
  // Opening it cleared none of them
  const record = await storedWatch(fake, uri);
  expect(record.unseen).toHaveLength(3);
  expect(await storedReads(fake, uri)).toEqual([]);
  expect(record.seenBatch).toBeUndefined();

  // Arriving focuses the oldest new reply and says how many there are
  await expect.poll(selectedText(page)).toContain(NEW_TEXTS[0]);
  await expect(page.locator('.sync-toast').filter({ hasText: '3 new replies' })).toBeVisible();

  // > moves forward in page order and stops at the last new reply; < goes back and stops at
  // the first. The fake lists replies oldest first, and arriving selects the oldest.
  const order = await page
    .locator(NEW_ITEM)
    .evaluateAll(
      (els, texts) => els.map((el) => texts.find((t) => el.textContent?.includes(t))),
      NEW_TEXTS
    );
  expect(order.filter(Boolean)).toHaveLength(3);
  const indexOf = async () => {
    const text = await selectedText(page)();
    return order.findIndex((t) => !!t && text.includes(t));
  };
  await expect.poll(indexOf).toBe(0);
  // The topics bar, whose keys these are, is off
  for (const key of [']', '}']) await page.keyboard.press(key);
  await page.keyboard.press('>');
  await expect.poll(indexOf).toBe(1);
  await page.keyboard.press('>');
  await expect.poll(indexOf).toBe(2);

  // > on the last one stays there, says so, and reads it: every new reply has now been read
  await page.keyboard.press('>');
  await expect(
    page.locator('.sync-toast').filter({ hasText: 'No more new replies' })
  ).toBeVisible();
  await expect.poll(indexOf).toBe(2);
  await expect(page.locator(NEW_ITEM)).toHaveCount(0);

  // < still moves back through this visit's new replies and stops at the first
  await page.keyboard.press('<');
  await expect.poll(indexOf).toBe(1);
  await page.keyboard.press('<');
  await expect.poll(indexOf).toBe(0);
  await page.keyboard.press('<');
  await expect(
    page.locator('.sync-toast').filter({ hasText: 'No earlier new replies' })
  ).toBeVisible();
  await expect.poll(indexOf).toBe(0);
});

test('the watch toast opens the thread with the three new replies marked', async ({
  page,
  fake,
}) => {
  const { uri } = await watchAndGetNewReplies(page, fake);
  const toast = page.locator(TOAST);
  await expect(toast).toBeVisible();
  await expect(toast).toContainText('3 new replies');
  await toast.click();

  await expect(page).toHaveURL(new RegExp(`/post/${rkey(uri)}$`));
  await expectNewRepliesMarked(page);
  await expect.poll(selectedText(page)).toContain(NEW_TEXTS[0]);
});

test.describe('with the replies sidecar', () => {
  test.use({ settings: { hoverToFocus: false, showReplySidecar: true } });

  test("the sidecar's copies of the new replies are marked too", async ({ page, fake }) => {
    const { feed, uri } = await watchAndGetNewReplies(page, fake);
    await feed.pressKey('Alt+w');
    const entry = page.locator(WATCHED_PANEL).locator(`[data-post-id="${rkey(uri)}"]`);
    await entry.locator('.bsky-nav-watched-entry-link').click();
    await expect(page).toHaveURL(new RegExp(`/post/${rkey(uri)}$`));
    await expect(page.locator(NEW_ITEM)).toHaveCount(3);

    // Back on the root post, the sidecar lists its replies
    await page.keyboard.press('g');
    await page.keyboard.press('g');
    await expect.poll(selectedText(page)).toContain('(post 1)');
    const replies = new ThreadPage(page).replies;
    await expect(replies).toHaveCount(OLD_REPLIES + NEW_TEXTS.length);
    await expect(replies.and(page.locator(`[${NEW_ATTR}]`))).toHaveCount(3);
    for (const text of NEW_TEXTS) {
      await expect(
        replies.filter({ hasText: text }).locator('.bsky-nav-new-reply-pill')
      ).toHaveText('New');
    }
  });
});

test('a later visit, once the watch is seen and nothing was new, marks nothing', async ({
  page,
  fake,
}) => {
  const feed = new FeedPage(page);
  await expect.poll(selectedNumber(feed)).toBe(1);
  const uri = fake.refs.feed[0];
  await feed.pressKey('w');
  await expect(feed.selectedPost.locator(BELL)).toHaveAttribute('aria-pressed', 'true');
  await feed.pressKey('o');
  await expect(page).toHaveURL(new RegExp(`/post/${rkey(uri)}$`));
  await expect(page.locator(THREAD_ITEM)).toHaveCount(1 + OLD_REPLIES);
  await expect(page.locator(NEW_ITEM)).toHaveCount(0);
  await expect.poll(selectedText(page)).toContain('(post 1)');
});

test("a reply's own link in the Watched tab opens that reply, marked new and focused", async ({
  page,
  fake,
}) => {
  const { feed, uri } = await watchAndGetNewReplies(page, fake);
  await feed.pressKey('Alt+w');
  const entry = page.locator(WATCHED_PANEL).locator(`[data-post-id="${rkey(uri)}"]`);
  await entry.locator('.bsky-nav-watched-reply-link').filter({ hasText: NEW_TEXTS[1] }).click();

  await expect(page).toHaveURL(/\/post\//);
  expect(page.url()).not.toContain(rkey(uri));
  const reply = page.locator(THREAD_ITEM).filter({ hasText: NEW_TEXTS[1] });
  await expect(reply).toHaveAttribute(NEW_ATTR, '');
  await expect.poll(selectedText(page)).toContain(NEW_TEXTS[1]);
  // The watched post shows above it as its parent, unmarked
  await expect(
    page.locator(THREAD_ITEM).filter({ hasText: '(post 1)' }).first()
  ).not.toHaveAttribute(NEW_ATTR, '');
});

test('arriving leaves the focused reply new; leaving it with j reads it and clears its mark', async ({
  page,
  fake,
}) => {
  const { feed, uri, newUris } = await watchAndGetNewReplies(page, fake);
  await openFromWatchedTab(page, feed, uri);
  await expect.poll(selectedText(page)).toContain(NEW_TEXTS[0]);
  await expect(page.locator('.sync-toast').filter({ hasText: '3 new replies' })).toBeVisible();
  // Focused on arrival, still new and still unread
  await expect(newItem(page, 0)).toHaveAttribute(NEW_ATTR, '');
  await expect(page.locator(NEW_ITEM)).toHaveCount(3);
  expect(await readIds(fake)).not.toContain(rkey(newUris[0]));

  // j moves to the next item on the page (bsky.app's order, not necessarily the next new one)
  await page.keyboard.press('j');
  await expect.poll(selectedText(page)).not.toContain(NEW_TEXTS[0]);
  await expect(newItem(page, 0)).not.toHaveAttribute(NEW_ATTR, '');
  await expect(newItem(page, 0).locator('.bsky-nav-new-reply-pill')).toHaveCount(0);
  await expect(page.locator(NEW_ITEM)).toHaveCount(2);
  await expect.poll(() => readIds(fake)).toContain(rkey(newUris[0]));
  // The other two are still unread
  const ids = await readIds(fake);
  expect(ids).not.toContain(rkey(newUris[1]));
  expect(ids).not.toContain(rkey(newUris[2]));

  // > / < still reach the one just read: it is one of this visit's new replies. They stop at
  // the ends, so go back with < and then forward with > to cover all three.
  const reached = new Set<string>();
  for (const key of ['<', '<', '<', '>', '>', '>']) {
    await page.keyboard.press(key);
    await expect
      .poll(async () => page.locator(`${THREAD_ITEM}.item-selection-active`).count())
      .toBe(1);
    const text = await selectedText(page)();
    reached.add(NEW_TEXTS.find((t) => text.includes(t)) ?? '');
  }
  expect([...reached].sort()).toEqual([...NEW_TEXTS].sort());
});

test('a new reply read before arriving gets no mark', async ({ page, fake }) => {
  const { feed, uri, newUris } = await watchAndGetNewReplies(page, fake);
  await openFromWatchedTab(page, feed, uri);
  const threadUrl = page.url();
  await expect.poll(selectedText(page)).toContain(NEW_TEXTS[0]);
  await page.keyboard.press('j');
  await expect.poll(() => readIds(fake)).toContain(rkey(newUris[0]));

  // Back later: the two unread ones are still new, the read one isn't
  await page.goto('https://bsky.app/');
  await page.locator('[data-testid^="feedItem-by-"]').first().waitFor({ state: 'attached' });
  await page.goto(threadUrl);
  await expect(page.locator(THREAD_ITEM)).toHaveCount(1 + OLD_REPLIES + NEW_TEXTS.length);
  await expect(page.locator(NEW_ITEM)).toHaveCount(2);
  await expect(newItem(page, 0)).not.toHaveAttribute(NEW_ATTR, '');
  await expect.poll(selectedText(page)).toContain(NEW_TEXTS[1]);
  await expect(page.locator('.sync-toast').filter({ hasText: '2 new replies' })).toBeVisible();
  expect((await storedWatch(fake, uri)).unseen).toHaveLength(3);
  expect(await storedReads(fake, uri)).toEqual([rkey(newUris[0])]);
});

test('another device shows the same new replies, minus the ones read on the first', async ({
  page,
  fake,
}) => {
  const { feed, uri, newUris } = await watchAndGetNewReplies(page, fake);
  await openFromWatchedTab(page, feed, uri);
  const threadPath = new URL(page.url()).pathname;
  await expect.poll(selectedText(page)).toContain(NEW_TEXTS[0]);
  await page.keyboard.press('j');
  await expect.poll(() => readIds(fake)).toContain(rkey(newUris[0]));

  // What remote sync would bring the other device: the watch record and the read state
  const synced = await fake.gm();
  const phone = await fake.openDevice({
    path: threadPath,
    gmValues: { [WATCHES_KEY]: synced[WATCHES_KEY], [STATE_KEY]: synced[STATE_KEY] },
  });
  await expect(phone.locator(THREAD_ITEM)).toHaveCount(1 + OLD_REPLIES + NEW_TEXTS.length);
  await expect(phone.locator(NEW_ITEM)).toHaveCount(2);
  await expect(newItem(phone, 0)).not.toHaveAttribute(NEW_ATTR, '');
  for (const n of [1, 2]) {
    await expect(newItem(phone, n).locator('.bsky-nav-new-reply-pill')).toHaveText('New');
  }
  await expect.poll(selectedText(phone)).toContain(NEW_TEXTS[1]);
  await expect(phone.locator('.sync-toast').filter({ hasText: '2 new replies' })).toBeVisible();
  // Opening it there cleared nothing
  const phoneWatches = await phone.evaluate(
    (key) =>
      (window as unknown as { __fakeGm: { dump(): Record<string, unknown> } }).__fakeGm.dump()[
        key
      ] as string,
    WATCHES_KEY
  );
  expect(JSON.parse(phoneWatches).watches[rkey(uri)].unseen).toHaveLength(3);
});

test('opening the thread keeps its new replies; reading one leaves the other two', async ({
  page,
  fake,
}) => {
  const { feed, uri, newUris } = await watchAndGetNewReplies(page, fake);
  await expectUnread(page, 3);
  await openFromWatchedTab(page, feed, uri);
  await expect.poll(selectedText(page)).toContain(NEW_TEXTS[0]);
  await expectUnread(page, 3);

  await page.keyboard.press('j');
  await expect.poll(selectedText(page)).not.toContain(NEW_TEXTS[0]);
  await expectUnread(page, 2);
  expect(await storedReads(fake, uri)).toEqual([rkey(newUris[0])]);
  expect((await storedWatch(fake, uri)).unseen).toHaveLength(3);

  await reloadHome(page);
  await expectUnread(page, 2);
});

test('clicking the toast clears nothing', async ({ page, fake }) => {
  const { uri } = await watchAndGetNewReplies(page, fake);
  await page.locator(TOAST).click();
  await expect(page).toHaveURL(new RegExp(`/post/${rkey(uri)}$`));
  await expect.poll(selectedText(page)).toContain(NEW_TEXTS[0]);
  await expectUnread(page, 3);
  expect(await storedReads(fake, uri)).toEqual([]);
});

test('reading a new reply in the feed clears it', async ({ page, fake }) => {
  const { uri, newUris } = await watchAndGetNewReplies(page, fake);
  // It gets to Home as well, as a reply from an account the reader follows does
  fake.world.timeline.push(newUris[1]);
  fake.world.sortTimeline();
  const feed = await reloadHome(page);
  await expectUnread(page, 3);

  await expect(async () => {
    if (!(await selectedText(page)()).includes(NEW_TEXTS[1])) await feed.pressKey('j');
    expect(await selectedText(page)()).toContain(NEW_TEXTS[1]);
  }).toPass({ intervals: [150] });
  await expectUnread(page, 3);
  const before = await selectedNumber(feed)();
  await feed.pressKey('j');
  await expect.poll(selectedText(page)).not.toContain(NEW_TEXTS[1]);
  await expectUnread(page, 2);
  expect(await storedReads(fake, uri)).toEqual([rkey(newUris[1])]);
  // One post is selected, and it's another one
  await expect(page.locator('.item-selection-active')).toHaveCount(1);
  expect(await selectedNumber(feed)()).not.toBe(before);
});

test('. on a read reply makes it new again', async ({ page, fake }) => {
  const { feed, uri } = await watchAndGetNewReplies(page, fake);
  await openFromWatchedTab(page, feed, uri);
  await expect.poll(selectedText(page)).toContain(NEW_TEXTS[0]);
  await expectUnread(page, 3);

  await page.keyboard.press('.');
  await expectUnread(page, 2);
  await expect(newItem(page, 0)).not.toHaveAttribute(NEW_ATTR, '');
  await page.keyboard.press('.');
  await expectUnread(page, 3);
  await expect(newItem(page, 0)).toHaveAttribute(NEW_ATTR, '');
  await expect(newItem(page, 0).locator('.bsky-nav-new-reply-pill')).toHaveText('New');
  // Still the selected one
  expect(await selectedText(page)()).toContain(NEW_TEXTS[0]);

  await page.reload();
  await expect(page.locator(NEW_ITEM)).toHaveCount(3);
  await expectUnread(page, 3);
});

test('A on the thread page reads every new reply at once', async ({ page, fake }) => {
  const { feed, uri, newUris } = await watchAndGetNewReplies(page, fake);
  await openFromWatchedTab(page, feed, uri);
  await expectNewRepliesMarked(page);
  await expect.poll(selectedText(page)).toContain(NEW_TEXTS[0]);
  await page.keyboard.press('A');
  await expectUnread(page, 0);
  await expect(page.locator(NEW_ITEM)).toHaveCount(0);
  const { unseen } = await storedWatch(fake, uri);
  expect(unseen.map((reply: { rkey: string }) => reply.rkey).sort()).toEqual(
    newUris.map(rkey).sort()
  );
  // Saved together, so they have one time
  expect(new Set(unseen.map((reply: { readAt?: string }) => reply.readAt)).size).toBe(1);
  expect(unseen[0].readAt).toBeTruthy();
});

test('Mark seen clears the thread', async ({ page, fake }) => {
  const { feed, uri } = await watchAndGetNewReplies(page, fake);
  await feed.pressKey('Alt+w');
  const entry = page.locator(WATCHED_PANEL).locator(`[data-post-id="${rkey(uri)}"]`);
  await expect(entry.locator('.bsky-nav-watched-reply')).toHaveCount(3);
  await entry.locator('[data-watched-action="mark-seen"]').click();
  await expect(entry.locator('.bsky-nav-watched-reply')).toHaveCount(0);

  await entry.locator('.bsky-nav-watched-entry-link').click();
  await expect(page).toHaveURL(new RegExp(`/post/${rkey(uri)}$`));
  await expect(page.locator(THREAD_ITEM)).toHaveCount(1 + OLD_REPLIES + NEW_TEXTS.length);
  await expect.poll(selectedText(page)).toContain('(post 1)');
  await expect(page.locator(NEW_ITEM)).toHaveCount(0);
  await expectUnread(page, 0);
});

// Watches seeded in the script's storage
const REFS = worldBuilder().withAccounts().withFeed(5).withReplies(0, OLD_REPLIES).refs();
const entry = (uri: string, more = {}) => ({ uri, rkey: rkey(uri), indexedAt: FAKE_NOW, ...more });
const watch = (uri: string, more: Record<string, unknown>) => ({
  postId: rkey(uri),
  uri,
  url: `/profile/${uri.split('/')[2]}/post/${rkey(uri)}`,
  watchedAt: FAKE_NOW,
  updatedAt: FAKE_NOW,
  lastActivityAt: FAKE_NOW,
  removedAt: null,
  baselined: true,
  known: [],
  knownBefore: null,
  unseen: [],
  ...more,
});
const storedValue = (...records: ReturnType<typeof watch>[]) =>
  JSON.stringify({
    version: 1,
    watches: Object.fromEntries(records.map((record) => [record.postId, record])),
  });
const pageOf = (uri: string) => `https://bsky.app/profile/${uri.split('/')[2]}/post/${rkey(uri)}`;
/** Without the login the script doesn't look for new replies itself. */
const NO_CHECKS = { hoverToFocus: false, atprotoIdentifier: '', atprotoPassword: '' };

test.describe('with Watch threads off', () => {
  const [post] = REFS.feed as string[];
  const reply = REFS.replies[0][1] as string;
  test.use({
    gmValues: {
      [WATCHES_KEY]: storedValue(watch(post, { known: [reply], unseen: [entry(reply)] })),
    },
    settings: { ...NO_CHECKS, watchThreads: false, savePostState: false },
  });

  test('a stored new reply is not marked, selected or announced', async ({ page, fake }) => {
    // Every message the script shows from the start of the page
    await page.addInitScript(() => {
      const shown: string[] = [];
      (window as unknown as { __messages: string[] }).__messages = shown;
      new MutationObserver((records) => {
        for (const { addedNodes } of records)
          for (const node of addedNodes)
            if (node instanceof HTMLElement && node.matches('.sync-toast'))
              shown.push(node.textContent ?? '');
      }).observe(document, { childList: true, subtree: true });
    });
    await page.goto(pageOf(post));
    await expect(page.locator(THREAD_ITEM)).toHaveCount(1 + OLD_REPLIES);
    await expect.poll(selectedText(page)).toContain('(post 1)');
    await page.clock.fastForward(10_000); // past the time in which arriving may select it
    expect(await selectedText(page)()).toContain('(post 1)');
    await expect(page.locator(`[${NEW_ATTR}]`)).toHaveCount(0);

    // Nor does reading it count, with "Save post state" off
    await expect(async () => {
      if (!(await selectedText(page)()).includes('(reply 2)')) await page.keyboard.press('j');
      expect(await selectedText(page)()).toContain('(reply 2)');
    }).toPass({ intervals: [150] });
    await page.keyboard.press('k');
    await expect.poll(selectedText(page)).not.toContain('(reply 2)');
    await page.clock.fastForward(5_000); // the read state is saved a second after a change
    expect(await readIds(fake)).toEqual([]);
    expect(
      await page.evaluate(() => (window as unknown as { __messages: string[] }).__messages)
    ).toEqual([]);
  });
});

test.describe('a reply marked unread again in another tab', () => {
  const [post] = REFS.feed as string[];
  const reply = REFS.replies[0][1] as string;
  const readAt = '2026-06-01T10:00:00.000Z';
  const unreadAt = '2026-06-01T11:00:00.000Z';
  test.use({
    gmValues: {
      [WATCHES_KEY]: storedValue(
        watch(post, { known: [reply], unseen: [entry(reply, { readAt, unreadAt })] })
      ),
      // This tab still has it as read
      [STATE_KEY]: JSON.stringify({ seen: { [rkey(reply)]: readAt }, lastUpdated: readAt }),
    },
    settings: NO_CHECKS,
  });

  test('is new here, as the count says', async ({ page }) => {
    await page.goto(pageOf(post));
    await expectUnread(page, 1);
    await expect(newItemWith(page, '(reply 2)')).toHaveCount(1);
    await expect.poll(selectedText(page)).toContain('(reply 2)');
    // Moving off it reads it
    await page.keyboard.press('k');
    await expect(page.locator(NEW_ITEM)).toHaveCount(0);
    await expectUnread(page, 0);
  });
});

test.describe('a reply read more than a day ago', () => {
  const [post] = REFS.feed as string[];
  const reply = REFS.replies[0][1] as string;
  const readAt = new Date(NOW_MS - 2 * 24 * 60 * MINUTE).toISOString();
  test.use({
    gmValues: {
      [WATCHES_KEY]: storedValue(
        watch(post, { known: [reply], unseen: [entry(reply, { readAt })] })
      ),
      [STATE_KEY]: JSON.stringify({ seen: { [rkey(reply)]: readAt }, lastUpdated: readAt }),
    },
    settings: NO_CHECKS,
  });

  test('is not new, until . marks it unread again', async ({ page, fake }) => {
    await page.goto(pageOf(post));
    await expect(page.locator(THREAD_ITEM)).toHaveCount(1 + OLD_REPLIES);
    await expect.poll(selectedText(page)).toContain('(post 1)');
    const moveTo = (text: string, key: string) =>
      expect(async () => {
        if (!(await selectedText(page)()).includes(text)) await page.keyboard.press(key);
        expect(await selectedText(page)()).toContain(text);
      }).toPass({ intervals: [150] });
    // Watching another post saves the watches, which removes what is due
    await moveTo('(reply 1)', 'j');
    await page.keyboard.press('w');
    await expect.poll(() => storedWatch(fake, REFS.replies[0][0])).toBeTruthy();
    await page.keyboard.press('g');
    await page.keyboard.press('g');
    await moveTo('(reply 2)', 'j');
    await expect(page.locator(NEW_ITEM)).toHaveCount(0);
    await expectUnread(page, 0);

    await page.keyboard.press('.');
    await expect(newItemWith(page, '(reply 2)')).toHaveCount(1);
    await expectUnread(page, 1);
    const [stored] = (await storedWatch(fake, post)).unseen;
    expect(stored.readAt).toBe(readAt);
    expect(Date.parse(stored.unreadAt)).toBeGreaterThan(Date.parse(readAt));
  });
});

// Arriving may still select a new reply that is found a moment later, unless the reader has moved
// on. Reading a post that a watch lists looks for new replies in the middle of moving off it.
test.describe('a post that is a new quote itself, with a new reply found on arriving', () => {
  const [post, other] = REFS.feed as string[];
  const replies = REFS.replies[0] as string[];
  const quotes = { count: 1, known: [post], knownBefore: null, unseen: [entry(post)] };
  const watchesValue = (unseen: string[]) => {
    const kinds = { replies: true, reposts: false, quotes: true };
    return storedValue(
      watch(post, { known: unseen, unseen: unseen.map(entry) }),
      watch(other, { quotes, kinds, kindsUpdatedAt: FAKE_NOW })
    );
  };
  test.use({
    gmValues: { [WATCHES_KEY]: watchesValue([]) },
    persistGm: false,
    sharedGm: true,
    settings: NO_CHECKS,
  });

  test('j goes to the next post, not to the new reply', async ({ page, fake }) => {
    await page.goto(pageOf(post));
    await expect(page.locator(THREAD_ITEM)).toHaveCount(1 + OLD_REPLIES);
    await expect.poll(selectedText(page)).toContain('(post 1)');
    const order = await page
      .locator(THREAD_ITEM)
      .evaluateAll((els) => els.map((el) => el.textContent));
    const last = order[2]!.includes('(reply 1)') ? 1 : 2;
    // Another tab found it
    await page.evaluate(
      ([key, json]) => localStorage.setItem(`__fakeGm:${key}`, JSON.stringify(json)),
      [WATCHES_KEY, watchesValue([replies[last - 1]])]
    );
    await expect(async () => {
      if ((await selectedText(page)()).includes('(post 1)')) await page.keyboard.press('j');
      expect(await selectedText(page)()).toContain(`(reply ${3 - last})`);
    }).toPass({ intervals: [100] });
    // Selecting the new reply on the way would say so (read once: the message goes by itself)
    expect(await page.locator('.sync-toast').allTextContents()).toEqual([]);
    await expect(page.locator('.item-selection-active')).toHaveCount(1);
    await expect(newItemWith(page, `(reply ${last})`)).toHaveCount(1);
    await expect.poll(() => readIds(fake)).toContain(rkey(post));
  });
});

// The poller counts every reply under the watched post, but bsky.app's thread page shows only
// one response to each nested reply (it asks for branchingFactor=1, below=10): > opens the
// others on their own pages.
test.describe('new replies the thread page leaves out', () => {
  const text = (n: number) => `Nested new reply number ${n}.`;
  const toastWith = (page: Page, message: string) =>
    page.locator('.sync-toast').filter({ hasText: message });

  /**
   * Watch the first feed post, add four new replies to one of its old replies, and open the
   * thread from the toast. The page shows only the most liked, number 4.
   */
  async function openWithNestedReplies(page: Page, fake: Fake) {
    const feed = new FeedPage(page);
    await expect.poll(selectedNumber(feed)).toBe(1);
    const uri = fake.refs.feed[0];
    await watchThreeLevels(feed);
    await expect.poll(async () => Boolean((await storedWatch(fake, uri))?.baselined)).toBe(true);
    const author = fake.world.posts.get(uri)!.authorDid;
    const other = [...fake.world.follows].find((did) => did !== author)!;
    const uris: string[] = [1, 2, 3, 4].map((n) =>
      fake.world.addPost({
        author: other,
        createdAt: new Date(NOW_MS + 2 * MINUTE + n * 5_000).toISOString(),
        text: text(n),
        replyTo: fake.refs.replies[0][0],
        timeline: false,
      })
    );
    // Sorted by likes: the one shown
    fake.world.posts.get(uris[3])!.likeCount = 1000;
    const pageNow = await page.evaluate(() => Date.now());
    await page.clock.fastForward(NOW_MS + 4 * MINUTE - pageNow);
    await expect.poll(async () => (await storedWatch(fake, uri))?.unseen?.length).toBe(4);
    await expect(page.locator(TOAST)).toContainText('4 new replies');
    await page.locator(TOAST).click();
    await expect(page).toHaveURL(new RegExp(`/post/${rkey(uri)}$`));
    await expect.poll(selectedText(page)).toContain(text(4));
    return uris;
  }

  /** Press > and wait for the given new reply's own page, with that reply selected. */
  async function expectNextPage(page: Page, uri: string, n: number) {
    await page.keyboard.press('>');
    await expect(page).toHaveURL(new RegExp(`/post/${rkey(uri)}$`));
    await expect.poll(selectedText(page)).toContain(text(n));
  }

  test('> visits every reply the notification counted, then stops', async ({ page, fake }) => {
    const uris = await openWithNestedReplies(page, fake);
    await expect(page.locator(NEW_ITEM)).toHaveCount(1);
    await expect(toastWith(page, '4 new replies · 3 not on this page')).toBeVisible();

    // The rest, oldest first
    for (const n of [1, 2, 3]) await expectNextPage(page, uris[n - 1], n);
    await page.keyboard.press('>');
    await expect(toastWith(page, 'No more new replies')).toBeVisible();
    expect(page.url()).toContain(rkey(uris[2]));
    await expect
      .poll(async () => (await readIds(fake)).sort())
      .toEqual(expect.arrayContaining(uris.map(rkey)));
  });

  test.describe('one deleted since', () => {
    // Its thread request is answered 400, as bsky.app's is
    test.use({ expectHarnessFailure: 'getPostThreadV2' });

    test('> passes over a new reply deleted since, without coming back to it', async ({
      page,
      fake,
    }) => {
      const uris = await openWithNestedReplies(page, fake);
      // Deleted after the poll: its page shows no post
      fake.world.posts.delete(uris[0]);
      await page.keyboard.press('>');
      await expect(page).toHaveURL(new RegExp(`/post/${rkey(uris[0])}$`));
      await expect(async () => {
        if (page.url().endsWith(rkey(uris[0]))) await page.keyboard.press('>');
        await expect(page).toHaveURL(new RegExp(`/post/${rkey(uris[1])}$`), { timeout: 1000 });
      }).toPass({ timeout: 10_000 });
      await expect.poll(selectedText(page)).toContain(text(2));
      await expectNextPage(page, uris[2], 3);
      await page.keyboard.press('>');
      await expect(toastWith(page, 'No more new replies')).toBeVisible();
      expect(page.url()).toContain(rkey(uris[2]));
    });
  });
});

// With the sidecar on, > shows the replies the page leaves out there, without leaving the page.
for (const style of ['Fixed', 'Inline']) {
  test.describe(`new replies the thread page leaves out, with the ${style} sidecar`, () => {
    test.use({ settings: { hoverToFocus: false, showReplySidecar: true, fixedSidecar: style } });

    const FOCUSED = '.sidecar-post.reply-selection-active';
    const toastWith = (page: Page, message: string) =>
      page.locator('.sync-toast').filter({ hasText: message });

    /** The new reply in focus: the sidecar's, else the selected item's. */
    const focused = (page: Page) => async () => {
      const inSidecar = page.locator(FOCUSED);
      const text = (await inSidecar.count())
        ? `sidecar ${await inSidecar.first().textContent()}`
        : `page ${await selectedText(page)()}`;
      return `${text.split(' ')[0]} ${text.match(/New reply ([A-Z]\d)/)?.[1]}`;
    };

    /**
     * New replies A1-A3 to the first old reply (A1 the most liked, so the page shows it), D1 to
     * A2, and B1-B2 to the second old reply (B1 shown). Returns their uris by name.
     */
    async function openNested(page: Page, fake: Fake) {
      const feed = new FeedPage(page);
      await expect.poll(selectedNumber(feed)).toBe(1);
      const uri = fake.refs.feed[0];
      const [a, b] = fake.refs.replies[0];
      // The first old reply comes first on the page
      fake.world.posts.get(a)!.likeCount = 3000;
      fake.world.posts.get(b)!.likeCount = 2000;
      await watchThreeLevels(feed);
      await expect.poll(async () => Boolean((await storedWatch(fake, uri))?.baselined)).toBe(true);
      const author = fake.world.posts.get(uri)!.authorDid;
      const other = [...fake.world.follows].find((did) => did !== author)!;
      const uris: Record<string, string> = {};
      const add = (name: string, replyTo: string, likes: number) => {
        uris[name] = fake.world.addPost({
          author: other,
          createdAt: new Date(NOW_MS + 2 * MINUTE + Object.keys(uris).length * 5_000).toISOString(),
          text: `New reply ${name}.`,
          replyTo,
          timeline: false,
        });
        fake.world.posts.get(uris[name])!.likeCount = likes;
      };
      add('A1', a, 1000);
      add('A2', a, 20);
      add('A3', a, 10);
      add('D1', uris.A2, 0);
      add('B1', b, 1000);
      add('B2', b, 10);
      const pageNow = await page.evaluate(() => Date.now());
      await page.clock.fastForward(NOW_MS + 4 * MINUTE - pageNow);
      await expect(page.locator(TOAST)).toContainText('6 new replies');
      await page.locator(TOAST).click();
      await expect(page).toHaveURL(new RegExp(`/post/${rkey(uri)}$`));
      await expect.poll(focused(page)).toBe('page A1');
      await page.evaluate(() => {
        (window as unknown as { __samePage: boolean }).__samePage = true;
      });
      return uris;
    }

    async function press(page: Page, key: string, expected: string) {
      await page.keyboard.press(key);
      await expect.poll(focused(page), `after ${key}`).toBe(expected);
    }

    const samePage = (page: Page) =>
      page.evaluate(() => (window as unknown as { __samePage?: boolean }).__samePage === true);

    test('> and < go through all of them, one conversation at a time', async ({ page, fake }) => {
      const uris = await openNested(page, fake);
      await press(page, '>', 'sidecar A2');
      await expect(page.locator(FOCUSED).locator('.bsky-nav-new-reply-pill')).toHaveText('New');
      await press(page, '>', 'sidecar A3');
      await press(page, '>', 'sidecar D1');
      await press(page, '>', 'page B1');
      await press(page, '>', 'sidecar B2');
      await page.keyboard.press('>');
      await expect(toastWith(page, 'No more new replies')).toBeVisible();
      await expect(page.locator(`[${NEW_ATTR}]`)).toHaveCount(0);

      await press(page, '<', 'page B1');
      await press(page, '<', 'sidecar D1');
      await press(page, '<', 'sidecar A3');
      await press(page, '<', 'sidecar A2');
      await press(page, '<', 'page A1');
      await page.keyboard.press('<');
      await expect(toastWith(page, 'No earlier new replies')).toBeVisible();

      expect(await samePage(page)).toBe(true);
      await expect
        .poll(async () => (await readIds(fake)).sort())
        .toEqual(expect.arrayContaining(Object.values(uris).map(rkey)));
    });

    test('> pressed quickly ends on the right one', async ({ page, fake }) => {
      await openNested(page, fake);
      await press(page, '>', 'sidecar A2');
      for (let i = 0; i < 4; i++) await page.keyboard.press('>');
      await expect.poll(focused(page)).toBe('sidecar B2');
      await page.waitForTimeout(500);
      expect(await focused(page)()).toBe('sidecar B2');
      expect(await samePage(page)).toBe(true);
    });

    test('shows a hidden sidecar, and j there reads the reply it leaves', async ({
      page,
      fake,
    }) => {
      const uris = await openNested(page, fake);
      const shown = page.locator(
        style === 'Fixed' ? '#fixed-sidecar-panel.visible .sidecar-post' : '.sidecar-post:visible'
      );
      await expect(shown.first()).toBeVisible();
      await page.keyboard.press('t');
      await expect(shown).toHaveCount(0);
      await press(page, '>', 'sidecar A2');
      await expect(page.locator(FOCUSED)).toBeVisible();
      // j within the sidecar moves to A3 and reads A2
      await press(page, 'j', 'sidecar A3');
      await expect.poll(() => readIds(fake)).toContain(rkey(uris.A2));
      expect(await readIds(fake)).not.toContain(rkey(uris.A3));
      await press(page, '>', 'sidecar D1');
      expect(await samePage(page)).toBe(true);
    });

    test('a reply that comes after the thread was looked up is not taken for deleted', async ({
      page,
      fake,
    }) => {
      const uris = await openNested(page, fake);
      // Reaching this one took the lookup
      await press(page, '>', 'sidecar A2');
      // The page's clock is ahead of the server's: this one is dated before the lookup
      const late: string = fake.world.addPost({
        author: fake.world.posts.get(uris.A1)!.authorDid,
        createdAt: new Date(NOW_MS + 3 * MINUTE).toISOString(),
        text: 'New reply A4.',
        replyTo: fake.refs.replies[0][0],
        timeline: false,
      });
      fake.world.posts.get(late)!.likeCount = 5;
      await page.clock.fastForward(4 * MINUTE);
      await expect
        .poll(async () => (await storedWatch(fake, fake.refs.feed[0]))?.unseen?.length)
        .toBe(7);
      for (const next of ['sidecar A3', 'sidecar D1', 'page B1', 'sidecar B2'])
        await press(page, '>', next);
      await page.keyboard.press('>');
      await expect(page).toHaveURL(new RegExp(`/post/${rkey(late)}$`));
    });

    test('leaves out a reply deleted since', async ({ page, fake }) => {
      const uris = await openNested(page, fake);
      fake.world.posts.delete(uris.A3);
      await page.reload();
      await expect.poll(focused(page)).toBe('page A1');
      await press(page, '>', 'sidecar A2');
      await press(page, '>', 'sidecar D1');
    });
  });
}

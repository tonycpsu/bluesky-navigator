/**
 * New trending topics as rows in What's new, against the fake Bluesky: what a row shows, and
 * watching, muting, dismissing and opening its topic. The announcing is in topic-watches.spec.ts and
 * the list itself in notification-bar.spec.ts.
 *
 * The tests start from a watched thread with one new reply and three topics announced already.
 */

import type { Locator, Page } from '@playwright/test';
import { TRENDING_DID, timeAgo, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect, type Fake } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';

const WATCHES_KEY = 'bluesky_navigator_watches';
const TOPICS_KEY = 'bluesky_navigator_topic_watches';
const MUTES_KEY = 'bluesky_navigator_topic_mutes';
const ANNOUNCED_KEY = 'bluesky_navigator_topic_announced';
const ROUND_KEY = 'bluesky_navigator_topic_round';
const PANEL = '#bsky-nav-bar-panel';
const HOSTILE = '<img src=x onerror=alert(1)> "quoted"';

type World = ReturnType<ReturnType<typeof worldBuilder>['build']>;

const world = worldBuilder()
  .withAccounts()
  .withFeed(4)
  .withTrends(
    ['Comet', 'Bake off final', 'Rail strike'].map((name, i) => ({
      id: ['comet', 'bake', 'rail'][i],
      name,
      category: 'other',
      posts: 0,
    }))
  )
  .withEdit((w: World, made: object) => ({
    reply: w.addPost({
      author: 'orla.test',
      minutesAgo: 5,
      text: 'A new reply.',
      replyTo: (made as { feed: string[] }).feed[0],
      timeline: false,
    }),
  }));
const built = world.build() as World;
const refs = world.refs() as { feed: string[]; reply: string };
const rkey = (uri: string) => uri.split('/').pop()!;

function watchedThread() {
  const uri = refs.feed[0];
  const { authorDid } = built.posts.get(uri)!;
  const post = built.posts.get(refs.reply)!;
  const author = built.accounts.get(post.authorDid)!;
  const unseen = {
    uri: refs.reply,
    rkey: rkey(refs.reply),
    authorDid: post.authorDid,
    authorHandle: author.handle,
    authorName: author.displayName,
    authorAvatar: '',
    text: post.text,
    indexedAt: post.createdAt,
    path: [],
  };
  const record = {
    postId: rkey(uri),
    uri,
    url: `/profile/${authorDid}/post/${rkey(uri)}`,
    authorDid,
    authorHandle: built.accounts.get(authorDid)!.handle,
    snippet: 'The thread',
    watchedAt: timeAgo(600),
    updatedAt: timeAgo(5),
    lastActivityAt: timeAgo(5),
    removedAt: null,
    baselined: true,
    known: [refs.reply],
    knownBefore: null,
    unseen: [unseen],
  };
  return JSON.stringify({ version: 1, watches: { [record.postId]: record } });
}

const COMET = {
  topicId: 'comet',
  name: 'Comet',
  link: `/profile/${TRENDING_DID}/feed/comet`,
  description: 'A comet visible to the naked eye',
  category: 'science',
  at: timeAgo(30),
};
const BAKE = { topicId: 'bake', name: 'Bake off final', link: '', category: 'tv', at: timeAgo(35) };
// As an older version stored it
const RAIL = { topicId: 'rail', name: 'Rail strike', link: '', at: timeAgo(40) };

const announced = (...topics: object[]) => ({
  [WATCHES_KEY]: watchedThread(),
  [ANNOUNCED_KEY]: JSON.stringify({ version: 1, topics: [...topics].reverse() }),
  // The next round is 9 minutes away
  [ROUND_KEY]: JSON.stringify({ startedAt: Date.parse(timeAgo(1)), tabId: 'closed' }),
});

/** The stored record of a topic watched for hours. */
const watchedTopic = (topicId: string) => ({
  topicId,
  name: topicId,
  category: '',
  watchedAt: timeAgo(180),
  updatedAt: timeAgo(5),
  removedAt: null,
  clearedAt: null,
  endedAt: null,
  lastAlertAt: null,
  lastNewestAt: timeAgo(20),
  lastCheckedAt: timeAgo(5),
  baselined: true,
  knownBefore: null,
  known: [],
  posts: [],
});

test.use({
  world,
  settings: { hoverToFocus: false, topicAlerts: true, watchQuotes: false },
  gmValues: announced(COMET, BAKE, RAIL),
});

const panelOf = (page: Page) => page.locator(PANEL);
const heading = (page: Page) =>
  panelOf(page).locator('.bsky-nav-bar-group[data-bar-key="trending"]');
const rowsOf = (page: Page) => panelOf(page).locator('.bsky-nav-bar-trend');
const row = (page: Page, text: string) => rowsOf(page).filter({ hasText: text });
const mainOf = (item: Locator) => item.locator('[data-bar-focus]');
const names = (page: Page) => rowsOf(page).locator('.bsky-nav-bar-name');
const bellOf = (page: Page, name: string) =>
  row(page, name).getByRole('button', { name: `Watch ${name}` });
const muteOf = (page: Page, name: string) =>
  row(page, name).getByRole('button', { name: `Mute topic: ${name}`, exact: true });
const dismissOf = (page: Page, name: string) =>
  row(page, name).getByRole('button', { name: `Dismiss: ${name}` });
const markAll = (page: Page) => heading(page).getByRole('button', { name: /^Mark all/ });
const summary = (page: Page) => page.locator('.bsky-nav-bar-toggle');
const message = (page: Page) => page.locator('.bsky-nav-mute-toast-message');
const undo = (page: Page) => page.locator('.bsky-nav-mute-toast-undo');
const press = (page: Page, key: string) => page.keyboard.press(key);
const boxOf = async (locator: Locator) => (await locator.boundingBox())!;

async function openPanel(page: Page) {
  await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
  await press(page, 'b');
  await expect(panelOf(page)).toBeVisible();
}

const storedOf = async (fake: Fake, key: string) =>
  JSON.parse(((await fake.gm())[key] as string | undefined) ?? 'null');
const announcedIds = async (fake: Fake) =>
  (await storedOf(fake, ANNOUNCED_KEY)).topics.map((t: { topicId: string }) => t.topicId);
const isWatched = async (fake: Fake, id: string) => {
  const topic = (await storedOf(fake, TOPICS_KEY))?.topics[id];
  return Boolean(topic) && !topic.removedAt;
};
const isMuted = async (fake: Fake, id: string) => {
  const mute = (await storedOf(fake, MUTES_KEY))?.mutes[id];
  return Boolean(mute) && !mute.removedAt;
};

/** Store a value as another tab would, and have this page read it. */
const storeElsewhere = (page: Page, key: string, value: object) =>
  page.evaluate(
    ([name, text]) => {
      (window as unknown as { GM_setValue(k: string, v: string): void }).GM_setValue(name, text);
      document.dispatchEvent(new Event('visibilitychange'));
    },
    [key, JSON.stringify(value)] as const
  );

test('each topic has a row that says what it is, and coming to one marks nothing', async ({
  page,
  fake,
}) => {
  await openPanel(page);
  await expect(names(page)).toHaveText(['Comet', 'Bake off final', 'Rail strike']);
  await expect(rowsOf(page).locator('.bsky-nav-bar-snippet')).toHaveText([
    'A comet visible to the naked eye',
    'tv',
    '',
  ]);
  await expect(row(page, 'Comet').locator('.bsky-nav-bar-time')).toHaveText('30m');
  await expect(heading(page)).toContainText('3 new trending topics');
  await expect(heading(page)).not.toContainText('Comet');
  await expect(summary(page)).toHaveText('2 new');

  await mainOf(heading(page)).focus();
  await press(page, 'ArrowRight');
  await expect(mainOf(row(page, 'Comet'))).toBeFocused();
  // Those need a post
  const url = page.url();
  for (const key of ['l', 'p', 'P', 'W']) await press(page, key);
  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  await expect(panelOf(page).locator('.bsky-nav-bar-post')).toHaveCount(0);
  await mainOf(row(page, 'Bake off final')).hover();
  await page.clock.runFor(1000);
  await expect(page.locator('.bsky-nav-bar-hover-post')).toBeHidden();
  await press(page, 'j');
  await expect(mainOf(row(page, 'Bake off final'))).toBeFocused();
  await expect(summary(page)).toHaveText('2 new');
  expect(page.url()).toBe(url);
  expect(await announcedIds(fake)).toEqual(['rail', 'bake', 'comet']);

  await press(page, 'ArrowLeft');
  await expect(mainOf(heading(page))).toBeFocused();
  await press(page, 'ArrowLeft');
  await expect(rowsOf(page)).toHaveCount(0);
  await expect(heading(page)).toContainText('Comet · Bake off final · Rail strike');
});

test('the bell and w watch a topic and stop it, and the row stays until the list closes', async ({
  page,
  fake,
}) => {
  await openPanel(page);
  await mainOf(row(page, 'Rail strike')).focus();
  const top = (await boxOf(bellOf(page, 'Bake off final'))).y;
  await bellOf(page, 'Bake off final').click();
  await expect(bellOf(page, 'Bake off final')).toHaveAttribute('aria-pressed', 'true');
  await expect(row(page, 'Bake off final')).toHaveClass(/bsky-nav-bar-read/);
  await expect(heading(page)).toContainText('2 new trending topics');
  await expect(mainOf(row(page, 'Rail strike'))).toBeFocused();
  expect(Math.abs((await boxOf(bellOf(page, 'Bake off final'))).y - top)).toBeLessThan(1.5);
  await expect.poll(() => isWatched(fake, 'bake')).toBe(true);

  await mainOf(row(page, 'Bake off final')).focus();
  await press(page, 'w');
  await expect(bellOf(page, 'Bake off final')).toHaveAttribute('aria-pressed', 'false');
  await expect(row(page, 'Bake off final')).not.toHaveClass(/bsky-nav-bar-read/);
  await expect(heading(page)).toContainText('3 new trending topics');
  await expect.poll(() => isWatched(fake, 'bake')).toBe(false);

  for (const name of ['Comet', 'Bake off final', 'Rail strike']) {
    await mainOf(row(page, name)).focus();
    await press(page, 'w');
  }
  await expect(summary(page)).toHaveText('1 new');
  await expect(names(page)).toHaveText(['Comet', 'Bake off final', 'Rail strike']);
  await press(page, 'b');
  await press(page, 'b');
  await expect(panelOf(page)).toBeVisible();
  await expect(rowsOf(page)).toHaveCount(0);
  await expect(heading(page)).toHaveCount(0);
  // For good: they are no news once that ends
  await expect.poll(() => announcedIds(fake)).toEqual([]);
});

test.describe('with as many topics watched as there may be', () => {
  const ids = Array.from({ length: 20 }, (_, i) => `busy${i}`);
  test.use({
    gmValues: {
      ...announced(COMET),
      [TOPICS_KEY]: JSON.stringify({
        version: 1,
        topics: Object.fromEntries(ids.map((id) => [id, watchedTopic(id)])),
      }),
    },
  });

  test('watching one more says so, and changes nothing', async ({ page, fake }) => {
    await openPanel(page);
    await bellOf(page, 'Comet').click();
    await expect(page.locator('.sync-toast')).toContainText('You can watch up to 20 active topics');
    await expect(bellOf(page, 'Comet')).toHaveAttribute('aria-pressed', 'false');
    await expect(row(page, 'Comet')).not.toHaveClass(/bsky-nav-bar-read/);
    expect(await isWatched(fake, 'comet')).toBe(false);
  });
});

test('🚫 and M mute a topic; its row goes, and Undo brings it back to its place', async ({
  page,
  fake,
}) => {
  await openPanel(page);
  await expect(muteOf(page, 'Comet')).toHaveText('🚫');
  await expect(muteOf(page, 'Comet')).toHaveAttribute('title', 'Mute topic');
  const { x, y, width, height } = await boxOf(muteOf(page, 'Comet'));
  await page.mouse.click(x + width / 2, y + height / 2);
  await expect(message(page)).toHaveText('Muted Comet');
  await expect(names(page)).toHaveText(['Bake off final', 'Rail strike']);
  // The next one is where it was
  await expect(mainOf(row(page, 'Bake off final'))).toBeFocused();
  expect(Math.abs((await boxOf(muteOf(page, 'Bake off final'))).y - y)).toBeLessThan(1.5);
  await expect.poll(() => isMuted(fake, 'comet')).toBe(true);
  await undo(page).click();
  await expect(names(page)).toHaveText(['Comet', 'Bake off final', 'Rail strike']);
  await expect.poll(() => isMuted(fake, 'comet')).toBe(false);

  // One watched a moment ago is watched again after Undo
  await mainOf(row(page, 'Bake off final')).focus();
  await press(page, 'w');
  await press(page, 'M');
  await expect(names(page)).toHaveText(['Comet', 'Rail strike']);
  await expect(mainOf(row(page, 'Rail strike'))).toBeFocused();
  expect(await isWatched(fake, 'bake')).toBe(false);
  await undo(page).click();
  await expect(names(page)).toHaveText(['Comet', 'Bake off final', 'Rail strike']);
  await expect(bellOf(page, 'Bake off final')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => isWatched(fake, 'bake')).toBe(true);
});

test('Undo of "Mark all" brings back the rows, but not one muted before it', async ({
  page,
  fake,
}) => {
  await openPanel(page);
  await bellOf(page, 'Bake off final').click();
  await muteOf(page, 'Comet').click();
  await expect(names(page)).toHaveText(['Bake off final', 'Rail strike']);
  await markAll(page).click();
  await expect(rowsOf(page)).toHaveCount(0);
  await expect(message(page)).toHaveText(/^Cleared/);
  await undo(page).click();
  await expect(names(page)).toHaveText(['Bake off final', 'Rail strike']);
  await expect(bellOf(page, 'Bake off final')).toHaveAttribute('aria-pressed', 'true');
  expect(await isMuted(fake, 'comet')).toBe(true);
  // Without Undo they are done with
  await markAll(page).click();
  await page.clock.fastForward(11_000);
  await expect(message(page)).toHaveCount(0);
  expect(await announcedIds(fake)).toEqual(['comet']);
  expect(await isWatched(fake, 'bake')).toBe(true);
});

test('× and x dismiss a topic, which leaves a watch on it alone', async ({ page, fake }) => {
  await openPanel(page);
  const top = (await boxOf(dismissOf(page, 'Comet'))).y;
  await dismissOf(page, 'Comet').click();
  await expect(names(page)).toHaveText(['Bake off final', 'Rail strike']);
  await expect(mainOf(row(page, 'Bake off final'))).toBeFocused();
  expect(Math.abs((await boxOf(dismissOf(page, 'Bake off final'))).y - top)).toBeLessThan(1.5);
  await expect(message(page)).toHaveCount(0);
  expect(await announcedIds(fake)).toEqual(['rail', 'bake']);
  await press(page, 'w');
  await press(page, 'x');
  await expect(names(page)).toHaveText(['Rail strike']);
  expect(await announcedIds(fake)).toEqual(['rail']);
  // It stays watched
  expect(await isWatched(fake, 'bake')).toBe(true);
  await press(page, 'x');
  await expect(heading(page)).toHaveCount(0);
  await expect(mainOf(panelOf(page).locator('.bsky-nav-bar-group'))).toBeFocused();
  await expect(summary(page)).toHaveText('1 new');
  for (const id of ['comet', 'bake', 'rail']) expect(await isMuted(fake, id)).toBe(false);
});

test.describe('across page loads', () => {
  test.use({ persistGm: true });

  test("Enter and a click open the topic's page, and its row is done with", async ({
    page,
    fake,
  }) => {
    await openPanel(page);
    await mainOf(row(page, 'Comet')).focus();
    await press(page, 'Enter');
    await expect(page).toHaveURL(new RegExp(`${TRENDING_DID}/feed/comet$`));
    await expect(panelOf(page)).toBeHidden();
    await expect.poll(() => announcedIds(fake)).toEqual(['rail', 'bake']);
    await summary(page).click();
    await expect(names(page)).toHaveText(['Bake off final', 'Rail strike']);
    await mainOf(row(page, 'Bake off final')).click();
    await expect(page).toHaveURL(new RegExp(`${TRENDING_DID}/feed/bake$`));
    await expect.poll(() => announcedIds(fake)).toEqual(['rail']);
  });
});

test('a topic watched or muted in another tab goes, and the reader is on the next one', async ({
  page,
}) => {
  await openPanel(page);
  await mainOf(row(page, 'Comet')).focus();
  await storeElsewhere(page, TOPICS_KEY, { version: 1, topics: { comet: watchedTopic('comet') } });
  await expect(names(page)).toHaveText(['Bake off final', 'Rail strike']);
  await expect(mainOf(row(page, 'Bake off final'))).toBeFocused();
  // The reader did nothing to get there, so the first key only goes to it
  await press(page, 'w');
  await page.clock.runFor(1000);
  await expect(row(page, 'Bake off final')).not.toHaveClass(/bsky-nav-bar-read/);
  // Also one watched here
  await press(page, 'w');
  await expect(row(page, 'Bake off final')).toHaveClass(/bsky-nav-bar-read/);
  await page.clock.fastForward(60_000);
  const now = await page.evaluate(() => new Date().toISOString());
  await storeElsewhere(page, MUTES_KEY, {
    version: 1,
    mutes: {
      bake: {
        topicId: 'bake',
        name: 'Bake off final',
        description: '',
        category: '',
        mutedAt: now,
        updatedAt: now,
        removedAt: null,
        clearedAt: null,
        lastActiveAt: null,
      },
    },
  });
  await expect(names(page)).toHaveText(['Rail strike']);
  await expect(mainOf(row(page, 'Rail strike'))).toBeFocused();
});

test.describe('with an odd name and a link that is not to Bluesky', () => {
  test.use({
    gmValues: announced({ ...COMET, name: HOSTILE, link: 'https://evil.test/' }),
  });

  test('the name is only text, and the row leads to the feed of the topic', async ({ page }) => {
    await openPanel(page);
    await expect(names(page)).toHaveText([HOSTILE]);
    await expect(rowsOf(page).locator('img')).toHaveCount(0);
    const feed = `/profile/${TRENDING_DID}/feed/comet`;
    await expect(mainOf(rowsOf(page))).toHaveAttribute('href', feed);
    await press(page, 'End');
    await press(page, 'M');
    await expect(message(page)).toHaveText(`Muted ${HOSTILE}`);
  });
});

test.describe('on a phone', () => {
  const LONG = 'A trending topic with a long name to be cut off';
  test.use({ mobile: true, gmValues: announced(COMET, { ...BAKE, name: LONG }) });

  test('all there is to tap has room, and the description gives way first', async ({ page }) => {
    await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
    await summary(page).tap();
    await expect(rowsOf(page)).toHaveCount(2);
    for (const item of await rowsOf(page).all()) {
      const buttons = await item.getByRole('button').all();
      expect(buttons).toHaveLength(3);
      for (const button of buttons) {
        const { x, width, height } = await boxOf(button);
        expect(Math.min(width, height)).toBeGreaterThanOrEqual(40);
        expect(x + width).toBeLessThanOrEqual(390);
      }
      expect((await boxOf(mainOf(item))).height).toBeLessThan(44);
    }
    const isWhole = (el: Element) => el.scrollWidth <= el.clientWidth;
    expect(await names(page).first().evaluate(isWhole)).toBe(true);
    const text = row(page, LONG).locator('.bsky-nav-bar-snippet');
    expect(await text.evaluate((el) => el.getBoundingClientRect().width)).toBeLessThan(10);
    expect((await boxOf(names(page).nth(1))).width).toBeGreaterThan(120);
    await bellOf(page, 'Comet').tap();
    await expect(bellOf(page, 'Comet')).toHaveAttribute('aria-pressed', 'true');
  });
});

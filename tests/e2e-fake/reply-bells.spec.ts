/**
 * The bell on every reply of a watched thread, which turns the news from its own branch off and on,
 * against the fake Bluesky: everywhere the script draws posts, on Bluesky's own, and in What's new.
 * Watching itself is in watch-threads.spec.ts, and the menu of a bell in watch-kinds.spec.ts.
 *
 * The thread, below the first feed post:
 *   Anvil > Bellows > Crucible > Dross
 *   Embers
 */

import type { Locator, Page } from '@playwright/test';
import { FAKE_NOW, timeAgo, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect, type Fake } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { ThreadPage } from '../shared/pages/ThreadPage';
import { selectedNumber } from './helpers';

const WATCHES_KEY = 'bluesky_navigator_watches';
const BELL = '.bsky-nav-watch-btn';
const TOAST = '.bsky-nav-toast[data-toast-kind="watch"]';
const MINUTE = 60_000;
const NOW_MS = Date.parse(FAKE_NOW);
const THREAD_LENGTH = 3;

type World = ReturnType<ReturnType<typeof worldBuilder>['build']>;

const makeWorld = () =>
  worldBuilder()
    .withAccounts()
    .withFeed(4)
    .withEdit((w: World, made: object) => {
      const { feed } = made as { feed: string[] };
      const reply = (author: string, minutesAgo: number, text: string, replyTo: string) =>
        w.addPost({ author: `${author}.test`, minutesAgo, text, replyTo, timeline: false });
      const anvil = reply('tobias', 9, 'Anvil: a side argument begins.', feed[0]);
      const bellows = reply('orla', 8, 'Bellows: it goes on.', anvil);
      const crucible = reply('tobias', 7, 'Crucible: and on.', bellows);
      const dross = reply('orla', 6, 'Dross: and still on.', crucible);
      const embers = reply('orla', 5, 'Embers: about the post itself.', feed[0]);
      return {
        thread: { anvil, bellows, crucible, dross, embers },
        flint: reply('tobias', 4, 'Flint: under a post nobody watches.', feed[1]),
      };
    });
type Name = 'anvil' | 'bellows' | 'crucible' | 'dross' | 'embers';
type Refs = { feed: string[]; thread: Record<Name, string>; flint: string };

const rkey = (uri: string) => uri.split('/').pop()!;

/** The stored watch of a post with these replies new, as a version without the bells stored it. */
function watchOf(built: World, uri: string, replies: string[], more = {}) {
  const { authorDid } = built.posts.get(uri)!;
  const { handle } = built.accounts.get(authorDid)!;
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
    url: `/profile/${handle}/post/${rkey(uri)}`,
    authorDid,
    authorHandle: handle,
    snippet: 'The thread',
    watchedAt: timeAgo(600),
    updatedAt: timeAgo(5),
    lastActivityAt: timeAgo(5),
    removedAt: null,
    baselined: true,
    known: replies,
    knownBefore: null,
    unseen,
    ...more,
  };
}
const stored = (...records: { postId: string }[]) => ({
  [WATCHES_KEY]: JSON.stringify({
    version: 1,
    watches: Object.fromEntries(records.map((record) => [record.postId, record])),
  }),
});

const world = makeWorld();
const built = world.build() as World;
const refs = world.refs() as Refs;
const ALL = Object.values(refs.thread);
const WATCHED = stored(watchOf(built, refs.feed[0], ALL));
const { handle: ROOT_HANDLE } = built.accounts.get(built.posts.get(refs.feed[0])!.authorDid)!;
const THREAD_PAGE = `https://bsky.app/profile/${ROOT_HANDLE}/post/${rkey(refs.feed[0])}`;
const SIDECAR = { showReplySidecar: true, hoverToFocus: false };

test.use({ world, settings: SIDECAR, gmValues: WATCHED });

const bellIn = (post: Locator) => post.locator(BELL).first();
const sidecarPost = (page: Page, text: string) =>
  new ThreadPage(page).replies.filter({ hasText: text });
const navCount = (page: Page) =>
  page.locator('.bsky-nav-watch-nav-badge:not([hidden])').filter({ visible: true }).first();
const undoToast = (page: Page) => page.locator('.bsky-nav-mute-toast');

const LABELS = {
  on: 'Watching replies to this. Click to turn them off',
  off: 'Replies to this are off. Click to turn them on',
  none: 'Watch for new replies',
  watched: 'Stop watching',
};

/** Check what a bell shows. */
async function expectBell(bell: Locator, state: keyof typeof LABELS) {
  await expect(bell).toBeVisible();
  await expect(bell).toHaveAttribute('data-state', state);
  await expect(bell).toHaveAttribute('aria-label', new RegExp(`^${LABELS[state]}`));
  const isOn = state === 'on' || state === 'watched';
  await expect(bell).toHaveAttribute('aria-pressed', String(isOn));
}

const watches = async (fake: Fake) =>
  JSON.parse((await fake.gm())[WATCHES_KEY] as string).watches as Record<
    string,
    {
      removedAt: string | null;
      branches?: object;
      unseen: { rkey: string }[];
      skipped?: { uri: string }[];
    }
  >;

async function ready(page: Page) {
  await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
}

/** Wait for the sidecar of the watched post. */
async function sidecarReady(page: Page) {
  await ready(page);
  await expectBell(bellIn(sidecarPost(page, 'Anvil')), 'on');
}

/** Go to the script's next check of the watched threads. */
async function nextCheck(page: Page) {
  const pageNow = await page.evaluate(() => Date.now());
  expect(pageNow - NOW_MS, 'the test reached the jump within a minute').toBeLessThan(MINUTE);
  await page.clock.fastForward(NOW_MS + 4 * MINUTE - pageNow);
}

/** Add a reply that comes after the page was loaded. */
const addLate = (fake: Fake, replyTo: string, text: string) =>
  fake.world.addPost({
    author: 'tobias.test',
    createdAt: new Date(NOW_MS + 2 * MINUTE).toISOString(),
    text,
    replyTo,
    timeline: false,
  });

test.describe('in the replies sidecar', () => {
  test('a branch goes off, and one inside it on again', async ({ page, fake }) => {
    await sidecarReady(page);
    await expect(navCount(page)).toHaveText('5');
    await bellIn(sidecarPost(page, 'Anvil')).click();
    await expectBell(bellIn(sidecarPost(page, 'Anvil')), 'off');
    await expectBell(bellIn(sidecarPost(page, 'Embers')), 'on');
    await expect(undoToast(page)).toContainText('Turned off replies to @tobias.test');
    // Anvil itself and Embers
    await expect(navCount(page)).toHaveText('2');
    expect(await selectedNumber(new FeedPage(page))()).toBe(1);

    // Bellows was off with it. The post they are under is the watched one, whose bell stops that
    await sidecarPost(page, 'Anvil').locator('.sidecar-drill-marker').click();
    await expectBell(bellIn(sidecarPost(page, 'Anvil')), 'off');
    await expectBell(bellIn(sidecarPost(page, 'Bellows')), 'off');
    await bellIn(sidecarPost(page, 'Bellows')).click();
    await expectBell(bellIn(sidecarPost(page, 'Bellows')), 'on');
    await expectBell(bellIn(sidecarPost(page, 'Anvil')), 'off');
    // With Crucible and Dross
    await expect(navCount(page)).toHaveText('4');

    const record = (await watches(fake))[rkey(refs.feed[0])];
    expect(record.unseen).toHaveLength(5);
    expect(record.branches).toEqual({
      [rkey(refs.thread.anvil)]: { on: false, at: expect.any(String) },
      [rkey(refs.thread.bellows)]: { on: true, at: expect.any(String) },
    });
  });

  test('Undo brings back what went', async ({ page }) => {
    await sidecarReady(page);
    await bellIn(sidecarPost(page, 'Anvil')).click();
    await expect(navCount(page)).toHaveText('2');
    await undoToast(page).getByRole('button', { name: 'Undo' }).click();
    await expectBell(bellIn(sidecarPost(page, 'Anvil')), 'on');
    await expect(navCount(page)).toHaveText('5');
    await expect(undoToast(page)).toHaveCount(0);
  });

  test('w does the same on the focused reply', async ({ page }) => {
    await sidecarReady(page);
    const feed = new FeedPage(page);
    await feed.pressKey('ArrowRight');
    await expect(new ThreadPage(page).focusedReply).toContainText('Anvil');
    await feed.pressKey('w');
    await expectBell(bellIn(sidecarPost(page, 'Anvil')), 'off');
    // The feed's post is watched still
    await expectBell(bellIn(feed.feedItems.first()), 'watched');
    await feed.pressKey('w');
    await expectBell(bellIn(sidecarPost(page, 'Anvil')), 'on');
  });

  test('a reply that no watch covers gets a watch of its own', async ({ page, fake }) => {
    await ready(page);
    await new FeedPage(page).pressKey('j');
    const flint = bellIn(sidecarPost(page, 'Flint'));
    await expectBell(flint, 'none');
    await flint.click();
    await expectBell(flint, 'watched');
    const record = async () => (await watches(fake))[rkey(refs.flint)];
    await expect.poll(async () => (await record())?.removedAt).toBeNull();
    expect(await record()).toMatchObject({
      uri: refs.flint,
      snippet: 'Flint: under a post nobody watches.',
    });
    await expect(undoToast(page)).toHaveCount(0);
    await flint.click();
    await expectBell(flint, 'none');
  });

  test('the menu gives a covered reply a watch of its own, which off ends', async ({
    page,
    fake,
  }) => {
    await sidecarReady(page);
    const anvil = bellIn(sidecarPost(page, 'Anvil'));
    await anvil.click({ button: 'right' });
    await expect(page.locator('.bsky-nav-watch-menu')).toBeVisible();
    const removedAt = async () => (await watches(fake))[rkey(refs.thread.anvil)]?.removedAt;
    await expect.poll(removedAt).toBeNull();
    await page.keyboard.press('Escape');
    await expectBell(anvil, 'on');
    await anvil.click();
    await expectBell(anvil, 'off');
    expect(await removedAt()).toEqual(expect.any(String));
    await undoToast(page).getByRole('button', { name: 'Undo' }).click();
    await expect.poll(removedAt).toBeNull();
    await expectBell(anvil, 'on');
  });

  for (const { name, settings, width } of [
    { name: 'the narrowest fixed one', settings: { sidecarWidthPercent: 20 }, width: 1000 },
    {
      name: 'the narrowest inline one',
      settings: {
        fixedSidecar: 'Inline',
        sidecarWidthPercent: 20,
        showReplySidecarMinimumWidth: 400,
      },
      width: 1280,
    },
  ]) {
    test.describe(name, () => {
      test.use({ settings: { ...SIDECAR, ...settings } });

      test('has room for the bell', async ({ page }) => {
        await page.setViewportSize({ width, height: 720 });
        await ready(page);
        const post = page.locator('.sidecar-post').filter({ hasText: 'Anvil' });
        await expectBell(bellIn(post), 'on');
        await expectFits(post);
      });
    });
  }
});

/** Check that a post's actions are inside it and beside or below each other. */
async function expectFits(post: Locator) {
  const problems = await post.evaluate((el) => {
    const { left, right } = el.getBoundingClientRect();
    const buttons = [...el.querySelectorAll('.sidecar-post-counts button')]
      .filter((button) => button.getClientRects().length > 0)
      .map((button) => ({ name: button.className, rect: button.getBoundingClientRect() }));
    const outside = buttons
      // The first one's icon, not its padding, is in line with the text
      .filter(({ rect }) => rect.left < left - 6.5 || rect.right > right + 0.5)
      .map(({ name }) => `outside: ${name}`);
    const overlapping = buttons.flatMap((a, i) =>
      buttons.slice(i + 1).flatMap((b) => {
        const isBeside = a.rect.right <= b.rect.left + 0.5 || b.rect.right <= a.rect.left + 0.5;
        const isBelow = a.rect.bottom <= b.rect.top + 0.5 || b.rect.bottom <= a.rect.top + 0.5;
        return isBeside || isBelow ? [] : [`${a.name} over ${b.name}`];
      })
    );
    return [...outside, ...overlapping];
  });
  expect(problems).toEqual([]);
}

test('the post window has them too', async ({ page }) => {
  await ready(page);
  await new FeedPage(page).pressKey('v');
  const replies = page.locator('.post-view-modal-sidecar .sidecar-post');
  const anvil = bellIn(replies.filter({ hasText: 'Anvil' }));
  await expectBell(anvil, 'on');
  await expectBell(page.locator(`.post-view-modal-post ${BELL}`).first(), 'watched');
  await anvil.click();
  await expectBell(anvil, 'off');
  await expectBell(bellIn(replies.filter({ hasText: 'Embers' })), 'on');
  await expect(page.locator('.post-view-modal-content')).toBeVisible();
});

test.describe("on the thread's own page", () => {
  const item = (page: Page, text: string) =>
    page.locator('[data-testid^="postThreadItem-by-"]').filter({ hasText: text });
  test.use({ settings: {}, persistGm: true });

  test("Bluesky's own replies have them, and one request tells which are covered", async ({
    page,
  }) => {
    let asked = 0;
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (!url.pathname.endsWith('app.bsky.feed.getPostThread')) return;
      // Not the check of the watch, which asks for no parents
      if (url.searchParams.get('parentHeight') !== '0') asked += 1;
    });
    await page.goto(THREAD_PAGE);
    await expectBell(bellIn(item(page, '(post 1)')), 'watched');
    await expectBell(bellIn(item(page, 'Anvil')), 'on');
    await expectBell(bellIn(item(page, 'Crucible')), 'on');
    await bellIn(item(page, 'Anvil')).click();
    await expectBell(bellIn(item(page, 'Anvil')), 'off');
    await expectBell(bellIn(item(page, 'Crucible')), 'off');
    await expectBell(bellIn(item(page, 'Embers')), 'on');
    // What is off doesn't show as new
    await expect(item(page, 'Embers').locator('.bsky-nav-new-reply-pill')).toBeVisible();
    await expect(item(page, 'Crucible').locator('.bsky-nav-new-reply-pill')).toHaveCount(0);
    expect(asked).toBeLessThanOrEqual(1);
  });
});

test.describe("on the thread's page with nothing watched", () => {
  test.use({ settings: {}, gmValues: {}, persistGm: true });

  test('nothing is asked for', async ({ page }) => {
    let asked = 0;
    page.on('request', (request) => {
      if (new URL(request.url()).pathname.endsWith('app.bsky.feed.getPostThread')) asked += 1;
    });
    await page.goto(THREAD_PAGE);
    const anvil = page.locator('[data-testid^="postThreadItem-by-"]').filter({ hasText: 'Anvil' });
    await expectBell(bellIn(anvil), 'none');
    await page.clock.runFor(2000);
    expect(asked).toBe(0);
  });
});

test.describe('new replies', () => {
  test('below one that is off are not reported, now or later', async ({ page, fake }) => {
    await sidecarReady(page);
    await bellIn(sidecarPost(page, 'Anvil')).click();
    await expect(navCount(page)).toHaveText('2');
    const below = addLate(fake, refs.thread.crucible, 'Late below.');
    addLate(fake, refs.feed[0], 'Late beside.');
    await nextCheck(page);
    await expect(page.locator(TOAST)).toHaveCount(1);
    await expect(page.locator(TOAST)).toContainText('Late beside.');
    await expect(navCount(page)).toHaveText('3');
    await bellIn(sidecarPost(page, 'Anvil')).click();
    await expect(navCount(page)).toHaveText('6');
    const record = (await watches(fake))[rkey(refs.feed[0])];
    expect(record.skipped?.map((entry) => entry.uri)).toEqual([below]);
    expect(record.unseen.map((entry) => entry.rkey)).not.toContain(rkey(below));
  });
});

test.describe('with another tab', () => {
  test.use({ sharedGm: true });

  test('it follows', async ({ page, fake }) => {
    await sidecarReady(page);
    const other = await fake.openTab('/');
    await sidecarReady(other);
    await bellIn(sidecarPost(other, 'Anvil')).click();
    await expectBell(bellIn(sidecarPost(other, 'Anvil')), 'off');
    // As when the reader comes back to this tab
    await page.bringToFront();
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expectBell(bellIn(sidecarPost(page, 'Anvil')), 'off');
    await expect(navCount(page)).toHaveText('2');
  });
});

test.describe('in an unrolled thread', () => {
  const selfWorld = worldBuilder()
    .withAccounts()
    .withFeed(3)
    .withSelfThread({ length: THREAD_LENGTH });
  const { selfThread } = selfWorld.refs() as { selfThread: string[] };
  test.use({
    world: selfWorld,
    settings: { unrollThreads: true, unrolledPostSelection: true, hoverToFocus: false },
    gmValues: stored(watchOf(selfWorld.build() as World, selfThread[0], selfThread.slice(1))),
  });

  test('each post after the first has one', async ({ page }) => {
    const thread = new ThreadPage(page);
    await expect(thread.unrolledPosts).toHaveCount(THREAD_LENGTH - 1);
    const [second, third] = [0, 1].map((n) => bellIn(thread.unrolledPosts.nth(n)));
    await expectBell(second, 'on');
    await expect(navCount(page)).toHaveText('2');
    await second.click();
    await expectBell(second, 'off');
    await expectBell(third, 'off');
    await expect(navCount(page)).toHaveText('1');
    await third.click();
    await expectBell(third, 'on');
    await expectBell(second, 'off');
  });
});

test.describe('with watching turned off', () => {
  test.use({ settings: { ...SIDECAR, watchThreads: false } });

  test('there are none', async ({ page }) => {
    await ready(page);
    await expect(sidecarPost(page, 'Anvil')).toBeVisible();
    await expect(page.locator(BELL).filter({ visible: true })).toHaveCount(0);
    await new FeedPage(page).pressKey('ArrowRight');
    await new FeedPage(page).pressKey('w');
    await expect(undoToast(page)).toHaveCount(0);
  });
});

test.describe("in What's new", () => {
  const BAR = '#bsky-navigator-global-statusbar';
  const panelOf = (page: Page) => page.locator('#bsky-nav-bar-panel');
  const rowsOf = (page: Page) => panelOf(page).locator('.bsky-nav-bar-item');
  const row = (page: Page, text: string) => rowsOf(page).filter({ hasText: text });
  const mainOf = (item: Locator) => item.locator('[data-bar-focus]');
  const rowBell = (page: Page, text: string) => row(page, text).locator(`:scope > ${BELL}`);
  const heading = (page: Page) => panelOf(page).locator('.bsky-nav-bar-group [data-bar-focus]');
  const summary = (page: Page) => page.locator(`${BAR} .bsky-nav-bar-toggle`);
  const names = (page: Page) => async () =>
    (await rowsOf(page).locator('.bsky-nav-bar-snippet').allTextContents()).map(
      (text) => text.split(':')[0]
    );
  const topOf = async (locator: Locator) => (await locator.boundingBox())!.y;
  /** How far the first item is from the top of the list, and the list's own padding. */
  const blankRoom = (page: Page) =>
    panelOf(page)
      .locator('.bsky-nav-bar-list')
      .evaluate((list) => {
        const { paddingTop, paddingBottom } = getComputedStyle(list);
        const first = list.firstElementChild!.getBoundingClientRect().top;
        const above = Math.round(first + list.scrollTop - list.getBoundingClientRect().top);
        return [above, parseFloat(paddingTop), parseFloat(paddingBottom)];
      });
  const IN_ORDER = ['Embers', 'Anvil', 'Bellows', 'Crucible', 'Dross'];
  const press = (page: Page, key: string) => page.keyboard.press(key);

  test.use({ settings: { hoverToFocus: false } });

  async function openPanel(page: Page) {
    await ready(page);
    await press(page, 'b');
    await expect(heading(page).first()).toBeFocused();
    await expect.poll(names(page)).toEqual(IN_ORDER);
  }

  test('w on a row takes the rows below it in the thread, and Undo brings them back', async ({
    page,
  }) => {
    await openPanel(page);
    const anvil = row(page, 'Anvil');
    await mainOf(anvil).click();
    await expect(anvil.locator('.bsky-nav-bar-post .sidecar-post')).toBeVisible();
    await expect(summary(page)).toHaveText('4 new');
    const top = await topOf(anvil);
    const panelTop = await topOf(panelOf(page));
    await press(page, 'w');
    await expect.poll(names(page)).toEqual(['Embers', 'Anvil']);
    await expectBell(rowBell(page, 'Anvil'), 'off');
    await expectBell(rowBell(page, 'Embers'), 'on');
    await expectBell(anvil.locator(`.bsky-nav-bar-post ${BELL}`), 'off');
    await expect(mainOf(anvil)).toBeFocused();
    expect(Math.abs((await topOf(anvil)) - top)).toBeLessThan(1.5);
    await expect(summary(page)).toHaveText('1 new');
    await expect(navCount(page)).toHaveText('1');
    expect(await blankRoom(page)).toEqual([0, 0, 0]);
    expect(Math.abs((await topOf(panelOf(page))) - panelTop)).toBeLessThan(1.5);

    await undoToast(page).getByRole('button', { name: 'Undo' }).click();
    await expect.poll(names(page)).toEqual(IN_ORDER);
    await expect(mainOf(anvil)).toBeFocused();
    expect(Math.abs((await topOf(anvil)) - top)).toBeLessThan(1.5);
    await expect(summary(page)).toHaveText('4 new');
    await expectBell(rowBell(page, 'Anvil'), 'on');
    expect(await blankRoom(page)).toEqual([0, 0, 0]);
    expect(Math.abs((await topOf(panelOf(page))) - panelTop)).toBeLessThan(1.5);
  });

  test("a press on a row's bell reads nothing, and the row stays under the mouse", async ({
    page,
    fake,
  }) => {
    await openPanel(page);
    const { x, y, width, height } = (await rowBell(page, 'Bellows').boundingBox())!;
    const pressThere = () => page.mouse.click(x + width / 2, y + height / 2);
    await pressThere();
    await expect.poll(names(page)).toEqual(['Embers', 'Anvil', 'Bellows']);
    await expectBell(rowBell(page, 'Bellows'), 'off');
    await expect(heading(page).first()).toBeFocused();
    await expect(panelOf(page).locator('.bsky-nav-bar-post')).toHaveCount(0);
    await expect(summary(page)).toHaveText('3 new');
    await pressThere();
    await expect.poll(names(page)).toEqual(IN_ORDER);
    await expectBell(rowBell(page, 'Bellows'), 'on');
    const { unseen } = (await watches(fake))[rkey(refs.feed[0])];
    expect(unseen.filter((entry) => 'readAt' in entry)).toEqual([]);
    expect(await blankRoom(page)).toEqual([0, 0, 0]);
  });

  test('w on the heading stops watching the thread', async ({ page, fake }) => {
    await openPanel(page);
    await press(page, 'w');
    await expect(rowsOf(page)).toHaveCount(0);
    await expect(panelOf(page)).toBeFocused();
    // At once, so also if the tab is closed now
    const record = async () => (await watches(fake))[rkey(refs.feed[0])];
    expect((await record()).removedAt).toEqual(expect.any(String));
    await expect(undoToast(page)).toContainText("Stopped watching @orla.test's thread");
    await undoToast(page).getByRole('button', { name: 'Undo' }).click();
    await expect.poll(names(page)).toEqual(IN_ORDER);
    await expect(summary(page)).toHaveText('5 new');
    expect((await record()).removedAt).toBeNull();
    // It stays after the next check
    await nextCheck(page);
    addLate(fake, refs.feed[0], 'Late: after Undo.');
    await page.clock.fastForward(4 * MINUTE);
    await expect(summary(page)).toHaveText('6 new');
  });

  test("the heading's bell stops it too, with Undo, and its menu opens on a right-click", async ({
    page,
    fake,
  }) => {
    await openPanel(page);
    const bell = panelOf(page).locator('.bsky-nav-bar-group .bsky-nav-watch-btn');
    await expect(bell).toHaveCount(1);
    await expect(bell).toHaveAttribute('aria-pressed', 'true');
    await expect(bell.locator('.bsky-nav-watch-count')).toBeHidden();
    const record = async () => (await watches(fake))[rkey(refs.feed[0])];

    await bell.click({ button: 'right' });
    const menu = page.locator('.bsky-nav-watch-menu');
    await expect(menu).toBeVisible();
    await expect(menu).toHaveAttribute('data-post-id', rkey(refs.feed[0]));
    await press(page, 'Escape');
    await expect(menu).toHaveCount(0);
    await expect(panelOf(page)).toBeVisible();
    expect((await record()).removedAt).toBeNull();

    await bell.click();
    await expect(rowsOf(page)).toHaveCount(0);
    await expect(undoToast(page)).toContainText("Stopped watching @orla.test's thread");
    expect((await record()).removedAt).toEqual(expect.any(String));
    await undoToast(page).getByRole('button', { name: 'Undo' }).click();
    await expect.poll(names(page)).toEqual(IN_ORDER);
    await expect(bell).toHaveAttribute('aria-pressed', 'true');
    expect((await record()).removedAt).toBeNull();
  });

  test.describe('with branches off, in two tabs', () => {
    const off = { [rkey(refs.thread.anvil)]: { on: false, at: timeAgo(3) } };
    test.use({
      sharedGm: true,
      gmValues: stored(watchOf(built, refs.feed[0], ALL, { branches: off })),
    });

    test('Undo of a stop brings them back too, and the other tab follows', async ({
      page,
      fake,
    }) => {
      const other = await fake.openTab('/');
      await expect(navCount(other)).toHaveText('2');
      await page.bringToFront();
      await ready(page);
      await press(page, 'b');
      await expect.poll(names(page)).toEqual(['Embers', 'Anvil']);
      await press(page, 'w');
      const comeBack = () =>
        other.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await comeBack();
      await expect(navCount(other)).toHaveCount(0);
      await undoToast(page).getByRole('button', { name: 'Undo' }).click();
      await expect.poll(names(page)).toEqual(['Embers', 'Anvil']);
      await expectBell(rowBell(page, 'Anvil'), 'off');
      await comeBack();
      await expect(navCount(other)).toHaveText('2');
    });
  });

  test('the row keeps its place in a list that scrolls, too', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 420 });
    await openPanel(page);
    const anvil = row(page, 'Anvil');
    await mainOf(anvil).click();
    await expect(anvil.locator('.bsky-nav-bar-post .sidecar-post')).toBeVisible();
    const tops = [await topOf(anvil), await topOf(panelOf(page))];
    await press(page, 'w');
    await expect.poll(names(page)).toEqual(['Embers', 'Anvil']);
    expect(Math.abs((await topOf(anvil)) - tops[0])).toBeLessThan(1.5);
    expect((await blankRoom(page))[0]).toBe(0);
    await undoToast(page).getByRole('button', { name: 'Undo' }).click();
    await expect.poll(names(page)).toEqual(IN_ORDER);
    expect(Math.abs((await topOf(anvil)) - tops[0])).toBeLessThan(1.5);
    expect(Math.abs((await topOf(panelOf(page))) - tops[1])).toBeLessThan(1.5);
  });

  test('W opens the menu of the watch of its own', async ({ page }) => {
    await openPanel(page);
    await mainOf(row(page, 'Anvil')).click();
    await expect(row(page, 'Anvil').locator('.bsky-nav-bar-post .sidecar-post')).toBeVisible();
    await press(page, 'W');
    const menu = page.locator('.bsky-nav-watch-menu');
    await expect(menu.getByRole('menuitemcheckbox', { name: 'Replies' })).toBeFocused();
    await press(page, 'Escape');
    await expect(menu).toHaveCount(0);
    await expect(mainOf(row(page, 'Anvil'))).toBeFocused();
    await expect(panelOf(page)).toBeVisible();
  });

  test('the opened post has one', async ({ page }) => {
    await openPanel(page);
    const anvil = row(page, 'Anvil');
    await mainOf(anvil).click();
    const bell = anvil.locator(`.bsky-nav-bar-post ${BELL}`);
    await expectBell(bell, 'on');
    const top = await topOf(anvil);
    await bell.click();
    await expect.poll(names(page)).toEqual(['Embers', 'Anvil']);
    await expectBell(bell, 'off');
    await expectBell(rowBell(page, 'Anvil'), 'off');
    await expect(mainOf(anvil)).toBeFocused();
    expect(Math.abs((await topOf(anvil)) - top)).toBeLessThan(1.5);
  });

  test('the post above the mouse has one, also its menu', async ({ page }) => {
    await openPanel(page);
    await mainOf(row(page, 'Anvil')).hover();
    await page.clock.runFor(400);
    const popup = page.locator('.bsky-nav-bar-hover-post');
    const bell = popup.locator(BELL);
    await expectBell(bell, 'on');
    await bell.click();
    await expectBell(bell, 'off');
    await expect.poll(names(page)).toEqual(['Embers', 'Anvil']);
    await expect(heading(page).first()).toBeFocused();
    await bell.click({ button: 'right' });
    const menu = page.locator('.bsky-nav-watch-menu');
    await expect(menu).toBeVisible();
    await menu.hover();
    await page.clock.runFor(1000);
    await expect(popup).toBeVisible();
    await expect(menu).toBeVisible();
  });

  test.describe('with buttons', () => {
    test.use({ settings: { hoverToFocus: false, barNews: 'Buttons' } });

    test('the count on the button follows', async ({ page }) => {
      await openPanel(page);
      const count = page.locator(`${BAR} .bsky-nav-bar-task-count`);
      await expect(count).toHaveText('5');
      await rowBell(page, 'Anvil').click();
      await expect(count).toHaveText('2');
      await undoToast(page).getByRole('button', { name: 'Undo' }).click();
      await expect(count).toHaveText('5');
    });
  });

  test.describe('with a topic', () => {
    const topic = {
      topicId: 'bridge',
      name: 'Kerch Bridge attack',
      category: 'politics',
      watchedAt: timeAgo(180),
      updatedAt: timeAgo(5),
      removedAt: null,
      clearedAt: null,
      endedAt: null,
      lastAlertAt: timeAgo(5),
      lastNewestAt: timeAgo(20),
      lastCheckedAt: timeAgo(5),
      baselined: true,
      knownBefore: null,
      known: [{ uri: refs.flint, at: timeAgo(20) }],
      posts: watchOf(built, refs.feed[1], [refs.flint]).unseen.map((entry) => ({
        ...entry,
        seenAt: null,
        reportedAt: timeAgo(5),
        unfiltered: false,
        hidden: false,
      })),
    };
    test.use({
      settings: { hoverToFocus: false, topicAlerts: true },
      gmValues: {
        bluesky_navigator_topic_watches: JSON.stringify({ version: 1, topics: { bridge: topic } }),
        // The next round is 9 minutes away
        bluesky_navigator_topic_round: JSON.stringify({
          startedAt: Date.parse(timeAgo(1)),
          tabId: 'closed',
        }),
      },
    });

    for (const how of ['w', 'the bell']) {
      test(`${how} on a topic's heading stops watching it, with Undo`, async ({ page, fake }) => {
        await ready(page);
        await press(page, 'b');
        await expect(heading(page)).toBeFocused();
        const topicOf = async () =>
          JSON.parse((await fake.gm()).bluesky_navigator_topic_watches as string).topics.bridge;
        const before = await topicOf();
        const bell = panelOf(page).getByRole('button', { name: 'Watch Kerch Bridge attack' });
        await expect(bell).toHaveAttribute('aria-pressed', 'true');
        if (how === 'w') await press(page, 'w');
        else await bell.click();
        await expect(heading(page)).toHaveCount(0);
        expect((await topicOf()).removedAt).toEqual(expect.any(String));
        await expect(undoToast(page)).toContainText('Stopped watching Kerch Bridge attack');
        await undoToast(page).getByRole('button', { name: 'Undo' }).click();
        await expect(heading(page)).toContainText('1 new post');
        const after = await topicOf();
        expect(after.removedAt).toBeNull();
        expect(after.posts).toEqual(before.posts);
      });
    }
  });

  for (const width of [390, 320]) {
    test.describe(`on a phone ${width}px wide`, () => {
      test.use({ mobile: true });

      test('the bells are big enough to tap, and fit', async ({ page }) => {
        await page.setViewportSize({ width, height: 844 });
        await ready(page);
        await summary(page).tap();
        const bell = rowBell(page, 'Anvil');
        await expectBell(bell, 'on');
        const anvil = row(page, 'Anvil');
        await mainOf(anvil).tap();
        const inPost = anvil.locator(`.bsky-nav-bar-post ${BELL}`);
        await expectBell(inPost, 'on');
        for (const target of [bell, inPost, anvil.locator('.bsky-nav-bar-remove')]) {
          const box = (await target.boundingBox())!;
          expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(40);
          expect(box.x + box.width).toBeLessThanOrEqual(width);
        }
        await expectFits(anvil.locator('.sidecar-post'));
        const open = (await anvil.locator('.bsky-nav-bar-post-open').boundingBox())!;
        const post = (await inPost.boundingBox())!;
        expect(post.x + post.width).toBeLessThanOrEqual(open.x + 0.5);
        await bell.tap();
        await expectBell(bell, 'off');
        await expectBell(inPost, 'off');
        await expect.poll(names(page)).toEqual(['Embers', 'Anvil']);
      });
    });
  }
});

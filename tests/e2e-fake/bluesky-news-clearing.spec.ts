/**
 * Clearing Bluesky's own notifications in What's new, against the fake Bluesky: "Mark all" with
 * Undo, what of it Bluesky is told, the Notifications page, and replies that a watched thread finds
 * later. What is listed is in bluesky-news.spec.ts.
 */

import type { Locator, Page } from '@playwright/test';
import { timeAgo, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect, type Fake } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const PANEL = '#bsky-nav-bar-panel';
const WATCHES_KEY = 'bluesky_navigator_watches';
const PENDING_KEY = 'bluesky_navigator_pending_clears';
/** As long as Bluesky allows. */
const LONG_NAME = 'W'.repeat(64);

type World = ReturnType<ReturnType<typeof worldBuilder>['build']>;
type Refs = Record<'mine' | 'parent' | 'gita' | 'thread', string>;

const rkey = (uri: string) => uri.split('/').pop()!;

/** Somebody liked a post of the reader's or followed them. */
function did(
  w: World,
  who: string,
  reason: 'like' | 'repost' | 'follow',
  at: string,
  subject = ''
) {
  const author = `${who}.test`;
  const collection = { like: 'feed.like', repost: 'feed.repost', follow: 'graph.follow' }[reason];
  const uri = `at://${w.resolve(author)}/app.bsky.${collection}/n${w.notifications.length}`;
  const notification = { uri, author, reason, indexedAt: at };
  w.notifications.push({ ...notification, ...(subject && { reasonSubject: subject }) });
}

/** Somebody answered the reader. */
function answer(w: World, who: string, at: string, text: string, more: object) {
  const author = `${who}.test`;
  const uri = w.addPost({ author, createdAt: at, text, timeline: false, ...more });
  const reason = 'replyTo' in more ? 'reply' : 'mention';
  w.notifications.push({ uri, author, reason, indexedAt: at });
  return uri;
}

function makeWorld(edit: (w: World, refs: Refs) => void = () => {}) {
  return worldBuilder()
    .withAccounts()
    .withFeed(6)
    .withEdit((w: World) => {
      for (const name of ['dan', 'erin', 'gita', 'hugo', 'ines']) {
        const displayName = name[0].toUpperCase() + name.slice(1);
        w.addAccount({ handle: `${name}.test`, displayName, avatarKey: 'orla-finch' });
      }
      const post = (author: string, minutesAgo: number, text: string) =>
        w.addPost({ author, minutesAgo, text, timeline: false });
      const refs = {
        mine: post(w.me, 90, 'What I wrote about sourdough.'),
        parent: post(w.me, 80, 'Which oven do you use?'),
        thread: post('erin.test', 85, 'A thread by Erin.'),
        gita: '',
      };
      refs.gita = answer(w, 'gita', timeAgo(8), 'Have you tried the other one?', {
        replyTo: refs.parent,
      });
      answer(w, 'hugo', timeAgo(9), 'Ask @demo.test about this', {});
      did(w, 'dan', 'like', timeAgo(2), refs.mine);
      did(w, 'erin', 'like', timeAgo(3), refs.mine);
      did(w, 'dan', 'repost', timeAgo(4), refs.mine);
      did(w, 'ines', 'follow', timeAgo(6));
      edit(w, refs);
      return refs;
    });
}

const world = makeWorld();
const built = world.build() as World;
const refs = world.refs() as Refs;
/** Just after dan's like, as Bluesky counts only what is older than the time it is told. */
const NEWEST = new Date(Date.parse(timeAgo(2)) + 1).toISOString();

const listedReply = (uri: string, who: string, text: string) => ({
  ...{ uri, rkey: rkey(uri), authorDid: built.resolve(`${who}.test`) },
  ...{ authorHandle: `${who}.test`, authorName: who, authorAvatar: '', path: [] },
  ...{ text, indexedAt: timeAgo(5) },
});

/** A stored watch that has had its first check. */
function watchOf(uri: string, handle: string, unseen: { uri: string }[] = []) {
  const author = built.resolve(handle);
  const record = {
    ...{ postId: rkey(uri), uri, url: `/profile/${author}/post/${rkey(uri)}` },
    ...{ authorDid: author, authorHandle: handle, snippet: 'A watched post' },
    ...{ watchedAt: timeAgo(600), updatedAt: timeAgo(1), lastActivityAt: timeAgo(5) },
    ...{ removedAt: null, baselined: true, baselinedAt: timeAgo(599), knownBefore: null },
    ...{ known: unseen.map((entry) => entry.uri), unseen },
  };
  return { [record.postId]: record };
}
const watches = (...records: object[]) => ({
  [WATCHES_KEY]: JSON.stringify({ version: 1, watches: Object.assign({}, ...records) }),
});

const settings = { hoverToFocus: false, toastNotifications: false, watchToasts: false };
test.use({ world, settings });

const panelOf = (page: Page) => page.locator(PANEL);
const summary = (page: Page) => page.locator('.bsky-nav-bar-toggle');
const group = (page: Page, key: string) =>
  panelOf(page).locator(`.bsky-nav-bar-group[data-bar-key="${key}"]`);
const likes = (page: Page) => group(page, `likes:${refs.mine}`);
const followers = (page: Page) => group(page, 'followers');
const answers = (page: Page) => group(page, 'answers');
const rowsOf = (page: Page, key: string) =>
  panelOf(page).locator(`.bsky-nav-bar-item[data-bar-key^="${key} "]`);
const mainOf = (item: Locator) => item.locator('[data-bar-focus]');
const markAll = (item: Locator) => item.getByRole('button', { name: /^Mark all/ });
const markEverything = (page: Page) =>
  panelOf(page).getByRole('button', { name: 'Mark all: everything' });
const message = (page: Page) => page.locator('.bsky-nav-mute-toast-message');
const undo = (page: Page) => page.locator('.bsky-nav-mute-toast-undo');
const removeOf = (row: Locator) => row.getByRole('button', { name: /^Remove/ });
/** Bluesky's own badge in its navigation. */
const badge = (page: Page) =>
  page.locator('nav a[aria-label="Notifications"] [aria-label*="unread item"]');
const press = (page: Page, key: string) => page.keyboard.press(key);

const nextFetch = (page: Page) => page.clock.fastForward(31 * SECOND);
/** When the watched threads are checked again. */
const nextCheck = (page: Page) => page.clock.fastForward(4 * MINUTE);
const nowOf = async (page: Page) => new Date(await page.evaluate(() => Date.now())).toISOString();

/** What the tabs tell Bluesky from now on, and what the script asks it for. */
function watchRequests(page: Page) {
  const sent: string[] = [];
  page.context().on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('notification.updateSeen')) {
      sent.push(request.postDataJSON().seenAt);
    }
  });
  return sent;
}

async function openPanel(page: Page) {
  await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
  await expect(summary(page)).toContainText('new');
  await press(page, 'b');
  await expect(panelOf(page)).toBeVisible();
}

const watchIn = async (fake: Fake, uri: string) =>
  JSON.parse((await fake.gm())[WATCHES_KEY] as string).watches[rkey(uri)];
const unseenIn = async (fake: Fake, uri: string) =>
  (await watchIn(fake, uri)).unseen.map((entry: { uri: string }) => entry.uri);

test.describe('"Mark all"', () => {
  test('on a group waits for Undo, and tells Bluesky nothing', async ({ page }) => {
    const sent = watchRequests(page);
    await openPanel(page);
    await expect(summary(page)).toHaveText('4 new');
    await markAll(answers(page)).click();
    await expect(answers(page)).toHaveCount(0);
    await expect(message(page)).toHaveText('Cleared 2 items');
    await undo(page).click();
    await expect(rowsOf(page, 'answers')).toHaveCount(2);
    await expect(summary(page)).toHaveText('4 new');

    await markAll(likes(page)).click();
    await page.clock.fastForward(11 * SECOND);
    await expect(message(page)).toHaveCount(0);
    await nextFetch(page);
    await expect(likes(page)).toHaveCount(0);
    await expect(summary(page)).toHaveText('3 new');
    expect(sent).toEqual([]);
    await expect(badge(page)).toHaveCount(1);
  });

  test('at the top tells Bluesky once, after Undo has ended, and its badge goes then', async ({
    page,
    fake,
  }) => {
    const sent = watchRequests(page);
    await openPanel(page);
    await expect(badge(page)).toHaveAttribute('aria-label', /^6 /);
    await markEverything(page).click();
    await expect(panelOf(page)).toContainText('Nothing new');
    await expect(message(page)).toHaveText('Cleared 4 items');
    // It came too late to be cleared
    did(fake.world, 'gita', 'follow', await nowOf(page));
    await page.clock.runFor(5 * SECOND);
    expect(sent).toEqual([]);
    await expect(badge(page)).toHaveCount(1);
    await page.clock.fastForward(6 * SECOND);
    await expect.poll(() => sent).toEqual([NEWEST]);
    await expect(badge(page)).toHaveAttribute('aria-label', /^1 /);
    for (let i = 0; i < 4; i += 1) await nextFetch(page);
    await expect(summary(page)).toHaveText('1 new');
    await expect(followers(page)).toContainText('1 new follower');
    expect(sent).toEqual([NEWEST]);
  });

  test('with Undo at the top Bluesky is told nothing', async ({ page }) => {
    const sent = watchRequests(page);
    await openPanel(page);
    await markEverything(page).click();
    await undo(page).click();
    await expect(likes(page)).toBeVisible();
    await expect(followers(page)).toBeVisible();
    await expect(rowsOf(page, 'answers')).toHaveCount(2);
    for (let i = 0; i < 3; i += 1) await nextFetch(page);
    await expect(summary(page)).toHaveText('4 new');
    expect(sent).toEqual([]);
    await expect(badge(page)).toHaveCount(1);
  });

  test.describe('of a tab that has closed', () => {
    test.use({ sharedGm: true });

    test('is done by another one, which tells Bluesky too', async ({ page, fake }) => {
      const other = await fake.openTab('/settings');
      const sent = watchRequests(page);
      await page.bringToFront();
      await openPanel(page);
      await markEverything(page).click();
      await expect(message(page)).toBeVisible();
      await expect
        .poll(() =>
          other.evaluate((key) => {
            const { __fakeGm: gm } = window as unknown as {
              __fakeGm: { dump(): Record<string, string> };
            };
            return JSON.parse(gm.dump()[key] ?? '{"entries":[]}').entries.length;
          }, PENDING_KEY)
        )
        .toBe(1);
      // As if nothing it saves while it closes had arrived
      await page.evaluate(() =>
        window.addEventListener('pagehide', (event) => event.stopImmediatePropagation(), true)
      );
      await page.close();
      await other.clock.runFor(2 * SECOND);
      await expect(summary(other)).toContainText('4 new');
      expect(sent).toEqual([]);
      await other.clock.fastForward(2 * MINUTE);
      await expect.poll(() => sent).toEqual([NEWEST]);
      await expect(summary(other)).not.toContainText('new');
      await expect(badge(other)).toHaveCount(0);
      await other.clock.fastForward(5 * MINUTE);
      await other.clock.runFor(2 * SECOND);
      expect(sent).toEqual([NEWEST]);
    });
  });

  test('is told again when Bluesky could not be reached', async ({ page }) => {
    let fails = 0;
    await page.route(/notification\.updateSeen/, async (route) => {
      if (route.request().method() === 'OPTIONS' || fails === 2) return route.fallback();
      fails += 1;
      return route.abort();
    });
    const sent = watchRequests(page);
    await openPanel(page);
    await markEverything(page).click();
    await page.clock.fastForward(11 * SECOND);
    await expect.poll(() => fails).toBe(1);
    await expect(badge(page)).toHaveCount(1);
    await nextFetch(page);
    await expect.poll(() => fails).toBe(2);
    await nextFetch(page);
    await expect.poll(() => sent.length).toBe(3);
    await expect(badge(page)).toHaveCount(0);
    await nextFetch(page);
    await page.clock.runFor(2 * SECOND);
    expect(sent).toEqual([NEWEST, NEWEST, NEWEST]);
  });

  test.describe('with a thread too', () => {
    const listed = 'at://did:plc:someone/app.bsky.feed.post/listed';
    test.use({
      gmValues: watches(
        watchOf(refs.thread, 'erin.test', [listedReply(listed, 'dan', 'In the thread')])
      ),
    });

    test('has one message for all, and Undo brings all back in its place', async ({
      page,
      fake,
    }) => {
      await openPanel(page);
      await expect(summary(page)).toHaveText('5 new');
      const keys = () =>
        panelOf(page)
          .locator('.bsky-nav-bar-group')
          .evaluateAll((els) => els.map((el) => el.getAttribute('data-bar-key')));
      const before = await keys();
      expect(before).toHaveLength(4);
      await markEverything(page).click();
      await expect(message(page)).toHaveText(['Cleared 5 items']);
      await expect(panelOf(page)).toContainText('Nothing new');
      await undo(page).click();
      await expect.poll(keys).toEqual(before);
      await expect(summary(page)).toHaveText('5 new');
      await markEverything(page).click();
      await page.clock.fastForward(11 * SECOND);
      await expect.poll(() => unseenIn(fake, refs.thread)).toEqual([]);
    });
  });
});

test.describe('the Notifications page', () => {
  test("Bluesky's list clears likes and follows at once, and no replies", async ({
    page,
    fake,
  }) => {
    const sent = watchRequests(page);
    await openPanel(page);
    await press(page, 'Escape');
    await press(page, 'Alt+n');
    await expect(page).toHaveURL(/\/notifications$/);
    await expect(summary(page)).toContainText('2 new');
    await summary(page).click();
    await expect(likes(page)).toHaveCount(0);
    await expect(followers(page)).toHaveCount(0);
    await expect(rowsOf(page, 'answers')).toHaveCount(2);
    await expect.poll(() => sent.length).toBeGreaterThan(0);

    // Also what comes while it is open, once Bluesky has shown it
    did(fake.world, 'gita', 'follow', await nowOf(page));
    await nextFetch(page);
    await expect(followers(page)).toHaveCount(1);
    await page.locator('[data-testid="notificationsScreen"] [role="tab"]').first().click();
    await expect(followers(page)).toHaveCount(0);
    await expect(summary(page)).toContainText('2 new');
  });

  test('the Watched tab clears nothing, until the reader goes on to the list', async ({ page }) => {
    const sent = watchRequests(page);
    await openPanel(page);
    await press(page, 'Alt+w');
    await expect(page).toHaveURL(/#watched$/);
    // bsky.app does so behind it
    await expect.poll(() => sent.length).toBeGreaterThan(0);
    for (let i = 0; i < 4; i += 1) await nextFetch(page);
    await page.clock.runFor(2 * SECOND);
    await expect(summary(page)).toContainText('4 new');
    await page.locator('[data-testid="notificationsScreen"] [role="tab"]').first().click();
    await expect(summary(page)).toContainText('2 new');
  });

  test.describe('across page loads', () => {
    test.use({ persistGm: true });

    test('loaded with the Watched tab open it clears nothing either', async ({ page }) => {
      await openPanel(page);
      const sent = watchRequests(page);
      await page.goto('https://bsky.app/notifications#watched');
      await expect.poll(() => sent.length).toBeGreaterThan(0);
      await nextFetch(page);
      await nextFetch(page);
      await page.clock.runFor(2 * SECOND);
      await expect(likes(page)).toBeVisible();
      await expect(followers(page)).toBeVisible();
      await page.goto('https://bsky.app/notifications');
      await expect(rowsOf(page, 'answers')).toHaveCount(2);
      await expect(likes(page)).toHaveCount(0);
      await expect(followers(page)).toHaveCount(0);
    });
  });
});

test.describe('a reply in a watched thread', () => {
  test.use({ gmValues: watches(watchOf(refs.parent, 'demo.test')) });
  const thread = `thread:${rkey(refs.parent)}`;

  /** A reply that the news have found, and the watch hasn't. */
  async function newReply(page: Page, fake: Fake) {
    await openPanel(page);
    // Its first check takes what is there already
    await expect(rowsOf(page, thread)).toHaveCount(1);
    const at = await nowOf(page);
    const uri = answer(fake.world, 'erin', at, 'Mine is a gas one.', { replyTo: refs.parent });
    await nextFetch(page);
    const row = rowsOf(page, 'answers').filter({ hasText: 'gas one' });
    await expect(row).toHaveCount(1);
    return { uri, row };
  }

  test('dismissed before the watch has found it stays away', async ({ page, fake }) => {
    const { uri, row } = await newReply(page, fake);
    await removeOf(row).click();
    await expect(row).toHaveCount(0);
    await nextCheck(page);
    await expect.poll(async () => (await watchIn(fake, refs.parent)).known).toContain(uri);
    expect(await unseenIn(fake, refs.parent)).not.toContain(uri);
    await expect(panelOf(page)).not.toContainText('gas one');
    await expect(summary(page)).toHaveText('4 new');
  });

  test('found while "Mark all" waits stays hidden, and Undo brings it back', async ({
    page,
    fake,
  }) => {
    const { uri } = await newReply(page, fake);
    await markAll(answers(page)).click();
    // The message waits while the mouse is on it
    await message(page).hover();
    await nextCheck(page);
    await expect.poll(() => unseenIn(fake, refs.parent)).toContain(uri);
    await expect(panelOf(page)).not.toContainText('gas one');
    await undo(page).click();
    await expect(rowsOf(page, thread).filter({ hasText: 'gas one' })).toHaveCount(1);
    await expect(rowsOf(page, 'answers')).toHaveCount(1);
  });

  test('being read as the watch finds it stays open, in its thread', async ({ page, fake }) => {
    const { uri, row } = await newReply(page, fake);
    await mainOf(group(page, thread)).focus();
    await press(page, 'ArrowLeft');
    await expect(rowsOf(page, thread)).toHaveCount(0);
    await mainOf(row).click();
    const post = panelOf(page).locator('.bsky-nav-bar-post');
    await expect(post.locator('.sidecar-post-content')).toHaveText('Mine is a gas one.');
    const top = (await mainOf(row).boundingBox())!.y;

    await nextCheck(page);
    const moved = rowsOf(page, thread).filter({ hasText: 'gas one' });
    await expect(moved).toHaveCount(1);
    await expect(row).toHaveCount(0);
    await expect(mainOf(moved)).toBeFocused();
    await expect(post).toHaveCount(1);
    await expect(moved.locator('.sidecar-post-content')).toHaveText('Mine is a gas one.');
    expect(Math.abs((await mainOf(moved).boundingBox())!.y - top)).toBeLessThan(1.5);
    await press(page, 'l');
    const like = post.locator('[data-action="like"]');
    await expect(like).toHaveAttribute('aria-pressed', 'true');
    await expect(like).toHaveAttribute('data-uri', uri);
    // The other answer, on which the focus would have gone
    await expect(rowsOf(page, 'answers')).toHaveCount(1);
    await expect(rowsOf(page, 'answers')).not.toHaveClass(/bsky-nav-bar-read/);
    await press(page, 'k');
    await expect(post.locator('.sidecar-post-content')).not.toHaveText('Mine is a gas one.');
  });
});

test.describe('with watching threads turned off', () => {
  const entry = listedReply(refs.gita, 'gita', 'Have you tried the other one?');
  test.use({
    gmValues: watches(watchOf(refs.parent, 'demo.test', [entry])),
  });

  test('a reply that the watch had moves to the other answers, open as it was', async ({
    page,
  }) => {
    await openPanel(page);
    const inThread = rowsOf(page, `thread:${rkey(refs.parent)}`);
    await expect(inThread).toHaveCount(1);
    await expect(rowsOf(page, 'answers')).toHaveCount(1);
    await mainOf(inThread).click();
    const post = panelOf(page).locator('.bsky-nav-bar-post');
    await expect(post).toHaveCount(1);
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await press(page, 'Alt+.');
    const modal = page.locator('.config-modal');
    await modal.getByRole('tab', { name: 'Notifications' }).click();
    await modal.getByLabel('Watch threads', { exact: false }).first().click();
    await modal.getByRole('button', { name: 'Save' }).click();
    await expect(modal).toHaveCount(0);
    await expect(rowsOf(page, 'answers')).toHaveCount(2);
    await expect(inThread).toHaveCount(0);
    const moved = rowsOf(page, 'answers').filter({ hasText: 'Have you tried' });
    await expect(moved.locator('.bsky-nav-bar-post')).toHaveCount(1);
    await expect(removeOf(moved)).toHaveCount(1);
  });
});

test.describe('a post that goes while it is read', () => {
  /** Reads an answer, which is deleted then. */
  async function readDeleted(page: Page, fake: Fake) {
    const row = rowsOf(page, 'answers').filter({ hasText: 'Have you tried' });
    await mainOf(row).click();
    await expect(panelOf(page).locator('.sidecar-post-content')).toBeVisible();
    const { notifications } = fake.world;
    notifications.splice(
      notifications.findIndex((n: { uri: string }) => n.uri === refs.gita),
      1
    );
    await nextFetch(page);
    await expect(row).toHaveCount(0);
    await expect(panelOf(page).locator('.bsky-nav-bar-post')).toHaveCount(0);
  }

  test('leaves the next key for a row to go to the next one, and only that', async ({
    page,
    fake,
  }) => {
    await openPanel(page);
    await readDeleted(page, fake);
    const next = rowsOf(page, 'answers').filter({ hasText: 'Ask @demo.test' });
    await expect(mainOf(next)).toBeFocused();
    await press(page, 'l');
    const like = next.locator('[data-action="like"]');
    await expect(like).toHaveAttribute('aria-pressed', 'false');
    await page.clock.runFor(SECOND);
    await expect(like).toHaveAttribute('aria-pressed', 'false');
    await press(page, 'l');
    await expect(like).toHaveAttribute('aria-pressed', 'true');
  });

  test('does not hold up a button the reader has gone to with Tab', async ({ page, fake }) => {
    await openPanel(page);
    await readDeleted(page, fake);
    const next = rowsOf(page, 'answers').filter({ hasText: 'Ask @demo.test' });
    await expect(mainOf(next)).toBeFocused();
    await expect(async () => {
      await press(page, 'Tab');
      await expect(removeOf(next)).toBeFocused({ timeout: 100 });
    }).toPass();
    await press(page, 'Enter');
    await expect(next).toHaveCount(0);
  });

  test("the reader's own × leaves the next one to the next key, as before", async ({ page }) => {
    await openPanel(page);
    const rows = rowsOf(page, 'answers');
    await mainOf(rows.first()).click();
    await press(page, 'x');
    await expect(rows).toHaveCount(1);
    await press(page, 'l');
    await expect(rows.locator('[data-action="like"]')).toHaveAttribute('aria-pressed', 'true');
    await press(page, 'x');
    await expect(rows).toHaveCount(0);
  });

  test.describe('before the heading of a thread', () => {
    const listed = 'at://did:plc:someone/app.bsky.feed.post/listed';
    test.use({
      world: makeWorld((w, { gita }) => {
        const kept = w.notifications.filter((n: { uri: string }) => n.uri === gita);
        w.notifications.splice(0, w.notifications.length, ...kept);
      }),
      gmValues: watches(
        watchOf(refs.thread, 'erin.test', [listedReply(listed, 'dan', 'In the thread')])
      ),
    });

    for (const key of ['w', 'x']) {
      test(`${key} first goes there, and acts the next time`, async ({ page, fake }) => {
        await openPanel(page);
        await readDeleted(page, fake);
        const heading = group(page, `thread:${rkey(refs.thread)}`);
        await expect(mainOf(heading)).toBeFocused();
        await press(page, key);
        await page.clock.runFor(SECOND);
        await expect(mainOf(heading)).toBeFocused();
        await expect(message(page)).toHaveCount(0);
        await press(page, key);
        await expect(heading).toHaveCount(0);
        await expect(message(page)).toBeVisible();
      });
    }
  });
});

test.describe('below 450 likes', () => {
  test.use({
    world: makeWorld((w, { mine }) => {
      for (let i = 0; i < 450; i += 1) {
        did(w, 'dan', 'like', new Date(Date.parse(timeAgo(1)) - i).toISOString(), mine);
      }
    }),
  });

  test('the replies are found', async ({ page }) => {
    await openPanel(page);
    await expect(rowsOf(page, 'answers')).toHaveCount(2);
  });
});

for (const mobile of [false, true]) {
  test.describe(`a very long name${mobile ? ' on a phone' : ''}`, () => {
    test.use({
      mobile,
      world: makeWorld((w, { mine, parent }) => {
        w.addAccount({ handle: 'long.test', displayName: LONG_NAME, avatarKey: 'orla-finch' });
        did(w, 'long', 'like', timeAgo(1), mine);
        answer(w, 'long', timeAgo(1), 'Short.', { replyTo: parent });
      }),
    });

    test('leaves the buttons of its rows in reach', async ({ page }) => {
      if (mobile) await summary(page).click();
      else await openPanel(page);
      await expect(rowsOf(page, 'answers')).toHaveCount(3);
      await likes(page).locator('[data-bar-action="fold"]').click();
      const list = (await panelOf(page).locator('.bsky-nav-bar-list').boundingBox())!;
      for (const key of ['answers', `likes:${refs.mine}`]) {
        const row = rowsOf(page, key).filter({ hasText: LONG_NAME });
        const box = (await row.boundingBox())!;
        expect(box.width).toBeLessThanOrEqual(list.width);
        expect(box.height).toBeLessThan(60);
        const button = (await removeOf(row).boundingBox())!;
        expect(button.x + button.width).toBeLessThanOrEqual(list.x + list.width);
        expect((await row.locator('.bsky-nav-bar-time').boundingBox())!.width).toBeGreaterThan(5);
      }
      await removeOf(rowsOf(page, `likes:${refs.mine}`).first()).click();
      await expect(rowsOf(page, `likes:${refs.mine}`)).toHaveCount(3);
    });
  });
}

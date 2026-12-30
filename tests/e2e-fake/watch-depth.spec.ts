/**
 * How deep a watch goes, against the fake Bluesky: what a new watch reports, the slider in the watch
 * menu (W), the choice in the Watched tab (Alt+w), and the bells of replies that are too deep.
 *
 * The thread, below the first feed post, by @orla.test:
 *   Anvil (tobias) > Bellows (orla) > Crucible (tobias) > Dross (orla)
 *   Embers (orla), with which the author goes on > Flint (tobias)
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
const WATCHED_PANEL = '[data-testid="notificationsScreen"] .bsky-nav-watched-panel';
const MINUTE = 60_000;
const NOW_MS = Date.parse(FAKE_NOW);

type World = ReturnType<ReturnType<typeof worldBuilder>['build']>;
type Name = 'anvil' | 'bellows' | 'crucible' | 'dross' | 'embers' | 'flint';
type Refs = { feed: string[]; thread: Record<Name, string> };

const world = worldBuilder()
  .withAccounts()
  .withFeed(4)
  .withEdit((w: World, made: object) => {
    const { feed } = made as { feed: string[] };
    const reply = (author: string, minutesAgo: number, text: string, replyTo: string) =>
      w.addPost({ author: `${author}.test`, minutesAgo, text, replyTo, timeline: false });
    const anvil = reply('tobias', 9, 'Anvil: an answer.', feed[0]);
    const bellows = reply('orla', 8, 'Bellows: back to that.', anvil);
    const crucible = reply('tobias', 7, 'Crucible: and on.', bellows);
    const dross = reply('orla', 6, 'Dross: and still on.', crucible);
    const embers = reply('orla', 5, 'Embers: what I left out.', feed[0]);
    const flint = reply('tobias', 4, 'Flint: about what was left out.', embers);
    return { thread: { anvil, bellows, crucible, dross, embers, flint } };
  });
const built = world.build() as World;
const refs = world.refs() as Refs;
const rkey = (uri: string) => uri.split('/').pop()!;
const POST_ID = rkey(refs.feed[0]);

/** The watch of the thread as a version without depths stored it, with these replies new. */
function storedWatch(names: Name[]) {
  const unseen = names.map((name) => {
    const post = built.posts.get(refs.thread[name])!;
    const author = built.accounts.get(post.authorDid)!;
    return {
      uri: refs.thread[name],
      rkey: rkey(refs.thread[name]),
      authorDid: post.authorDid,
      authorHandle: author.handle,
      authorName: author.displayName,
      authorAvatar: '',
      text: post.text,
      indexedAt: post.createdAt,
    };
  });
  const { authorDid } = built.posts.get(refs.feed[0])!;
  const watch = {
    postId: POST_ID,
    uri: refs.feed[0],
    url: `/profile/orla.test/post/${POST_ID}`,
    authorDid,
    authorHandle: 'orla.test',
    snippet: 'The thread',
    watchedAt: timeAgo(600),
    updatedAt: timeAgo(5),
    lastActivityAt: timeAgo(5),
    removedAt: null,
    baselined: true,
    known: Object.values(refs.thread),
    knownBefore: null,
    unseen,
  };
  return { [WATCHES_KEY]: JSON.stringify({ version: 1, watches: { [POST_ID]: watch } }) };
}
const EVERY: Name[] = ['anvil', 'bellows', 'crucible', 'dross', 'embers', 'flint'];

const SETTINGS = { showReplySidecar: true, hoverToFocus: false };
test.use({ world, settings: SETTINGS });

const menuOf = (page: Page) => page.locator('.bsky-nav-watch-menu');
const slider = (page: Page) => menuOf(page).getByRole('slider', { name: 'Depth' });
const box = (page: Page, name: string) =>
  menuOf(page).getByRole('menuitemcheckbox', { name, exact: true });
const press = (page: Page, key: string) => page.keyboard.press(key);
const navCount = (page: Page) =>
  page.locator('.bsky-nav-watch-nav-badge:not([hidden])').filter({ visible: true }).first();
const bellIn = (post: Locator) => post.locator(BELL).first();
const sidecarPost = (page: Page, text: string) =>
  new ThreadPage(page).replies.filter({ hasText: text });

async function ready(page: Page) {
  const feed = new FeedPage(page);
  await expect.poll(selectedNumber(feed)).toBe(1);
  return feed;
}

const recordOf = async (fake: Fake) => {
  const raw = (await fake.gm())[WATCHES_KEY] as string | undefined;
  return raw ? JSON.parse(raw).watches[POST_ID] : undefined;
};

/** Check what the slider says and shows, and what is stored. */
async function expectDepth(page: Page, fake: Fake, depth: number | undefined, text: string) {
  await expect(slider(page)).toHaveAttribute('aria-valuetext', text);
  await expect(slider(page)).toHaveValue(String(depth ?? 3));
  await expect(menuOf(page).locator('.bsky-nav-watch-menu-depth-value')).toHaveText(text);
  expect((await recordOf(fake)).depth).toBe(depth);
}

/** Go to the script's next check of the watched threads. */
async function nextCheck(page: Page) {
  const pageNow = await page.evaluate(() => Date.now());
  expect(pageNow - NOW_MS, 'the test reached the jump within a minute').toBeLessThan(MINUTE);
  await page.clock.fastForward(NOW_MS + 4 * MINUTE - pageNow);
}
const LATE = new Date(NOW_MS + 2 * MINUTE).toISOString();
const addLate = (fake: Fake, replyTo: string, text: string) =>
  fake.world.addPost({
    author: 'tobias.test',
    createdAt: LATE,
    text,
    replyTo,
    timeline: false,
  });

test.describe('a new watch', () => {
  test('reports direct replies and quotes, not nested replies or reposts', async ({
    page,
    fake,
  }) => {
    const feed = await ready(page);
    await expect(feed.selectedPost.locator(BELL)).toHaveAttribute(
      'aria-label',
      'Watch for new replies and quotes'
    );
    await feed.pressKey('w');
    await expect
      .poll(async () => {
        const record = await recordOf(fake);
        return Boolean(record?.baselined && record.quotes);
      })
      .toBe(true);
    expect(await recordOf(fake)).toMatchObject({
      depth: 1,
      kinds: { replies: true, reposts: false, quotes: true },
    });
    const uri = refs.feed[0];
    const [other] = [...fake.world.follows];
    addLate(fake, uri, 'Late: to the post.');
    addLate(fake, refs.thread.embers, 'Late: to what the author added.');
    addLate(fake, refs.thread.anvil, 'Late: to an answer.');
    fake.world.addQuote({ uri, author: 'tobias.test', text: 'A quote.', createdAt: LATE });
    fake.world.addReposter({ uri, by: other, createdAt: LATE });
    await nextCheck(page);
    await expect(page.locator(TOAST)).toContainText('2 new replies, 1 quote');
    await expect(navCount(page)).toHaveText('3');
    const record = await recordOf(fake);
    expect(record.unseen.map((entry: { text: string }) => entry.text)).toEqual([
      'Late: to the post.',
      'Late: to what the author added.',
    ]);
    expect(record.skipped).toHaveLength(1);
  });

  test('has a plain bell on replies, but not where the author goes on', async ({ page, fake }) => {
    const feed = await ready(page);
    await expect(sidecarPost(page, 'Anvil')).toBeVisible();
    await feed.pressKey('w');
    await expect(bellIn(sidecarPost(page, 'Embers'))).toHaveAttribute('data-state', 'on');
    const anvil = bellIn(sidecarPost(page, 'Anvil'));
    await expect(anvil).toHaveAttribute('data-state', 'none');
    // It watches that reply on its own
    await anvil.click();
    await expect(anvil).toHaveAttribute('data-state', 'watched');
    await expect
      .poll(async () => {
        const raw = (await fake.gm())[WATCHES_KEY] as string;
        return JSON.parse(raw).watches[rkey(refs.thread.anvil)]?.depth;
      })
      .toBe(1);
    // Made deeper, the first one covers it
    await feed.pressKey('W');
    await press(page, 'ArrowDown');
    await press(page, 'ArrowRight');
    await expect(anvil).toHaveAttribute('data-state', 'on');
  });
});

test.describe('the slider', () => {
  test('has the keys of the menu, which stays open', async ({ page, fake }) => {
    const feed = await ready(page);
    await page.evaluate(() => {
      const keys: string[] = [];
      (window as unknown as { keysSeen: string[] }).keysSeen = keys;
      document.addEventListener('keydown', (event) => keys.push(event.key), true);
    });
    await feed.pressKey('W');
    await expect(box(page, 'Replies')).toBeFocused();
    await page.evaluate(() => (window as unknown as { keysSeen: string[] }).keysSeen.splice(0));
    await expectDepth(page, fake, 1, 'Direct replies');
    // On a checkbox left and right do nothing
    await press(page, 'ArrowRight');
    await expectDepth(page, fake, 1, 'Direct replies');
    await press(page, 'ArrowDown');
    await expect(slider(page)).toBeFocused();
    await press(page, 'ArrowRight');
    await expectDepth(page, fake, 2, '2 levels');
    await press(page, 'l');
    await expectDepth(page, fake, 3, '3 levels');
    await press(page, 'l');
    await expectDepth(page, fake, 3, '3 levels');
    await press(page, 'h');
    await press(page, 'ArrowLeft');
    await press(page, 'ArrowLeft');
    await expectDepth(page, fake, 1, 'Direct replies');
    for (const key of [' ', 'Enter']) await press(page, key);
    await expect(slider(page)).toBeFocused();
    await press(page, 'j');
    await expect(box(page, 'Reposts')).toBeFocused();
    await press(page, 'k');
    await expect(slider(page)).toBeFocused();
    await expect(slider(page)).toHaveAttribute('aria-valuetext', 'Direct replies');
    expect(
      await page.evaluate(() => (window as unknown as { keysSeen: string[] }).keysSeen)
    ).toEqual([]);
    expect(await selectedNumber(feed)()).toBe(1);
    await press(page, 'Escape');
    await expect(menuOf(page)).toHaveCount(0);
  });

  test('is off and passed by the keys while Replies is off', async ({ page }) => {
    const feed = await ready(page);
    await feed.pressKey('W');
    await press(page, 'Enter');
    await expect(box(page, 'Replies')).toHaveAttribute('aria-checked', 'false');
    await expect(slider(page)).toBeDisabled();
    await press(page, 'ArrowDown');
    await expect(box(page, 'Reposts')).toBeFocused();
    await press(page, 'ArrowUp');
    await expect(box(page, 'Replies')).toBeFocused();
    // A press on it does nothing, and leaves the menu open
    await menuOf(page).getByText('Depth').click({ force: true });
    await expect(menuOf(page)).toBeVisible();
    await expect(box(page, 'Replies')).toBeFocused();
    await press(page, 'Enter');
    await expect(slider(page)).toBeEnabled();
  });

  test('works with the mouse, by a press and by dragging', async ({ page, fake }) => {
    const feed = await ready(page);
    await feed.feedItems.first().locator(BELL).click({ button: 'right' });
    const { x, y, width, height } = (await slider(page).boundingBox())!;
    await page.mouse.click(x + width / 2, y + height / 2);
    await expectDepth(page, fake, 2, '2 levels');
    await expect(slider(page)).toBeFocused();
    await page.mouse.down();
    await page.mouse.move(x + width - 4, y + height / 2, { steps: 4 });
    // Off the slider, as a hand does, over the item below
    await page.mouse.move(x + width + 4, y + height + 12, { steps: 4 });
    await expect(slider(page)).toBeFocused();
    await page.mouse.up();
    await expectDepth(page, fake, 3, '3 levels');
    await expect(menuOf(page)).toBeVisible();
    await expect(box(page, 'Reposts')).toHaveAttribute('aria-checked', 'false');
  });

  test.describe('on a phone', () => {
    test.use({ mobile: true });

    test('is big enough to touch, and a tap moves it', async ({ page, fake }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      const feed = await ready(page);
      await feed.pressKey('W');
      const { x, y, width, height } = (await slider(page).boundingBox())!;
      expect(height).toBeGreaterThanOrEqual(40);
      const menu = (await menuOf(page).boundingBox())!;
      expect(menu.x).toBeGreaterThanOrEqual(0);
      expect(menu.x + menu.width).toBeLessThanOrEqual(390);
      await page.touchscreen.tap(x + width / 2, y + height / 2);
      await expectDepth(page, fake, 2, '2 levels');
      await expect(menuOf(page)).toBeVisible();
    });
  });
});

test.describe('a watch from before', () => {
  test.use({ gmValues: storedWatch(EVERY) });

  test('reports every level until the slider is moved, and hides and brings back', async ({
    page,
    fake,
  }) => {
    const feed = await ready(page);
    await expect(navCount(page)).toHaveText('6');
    await feed.pressKey('W');
    await expectDepth(page, fake, undefined, 'All levels');
    await press(page, 'ArrowDown');
    await press(page, 'ArrowLeft');
    await expectDepth(page, fake, 2, '2 levels');
    // Not Crucible and Dross
    await expect(navCount(page)).toHaveText('4');
    await press(page, 'ArrowLeft');
    // Anvil, Embers and Flint
    await expect(navCount(page)).toHaveText('3');
    await press(page, 'ArrowRight');
    await press(page, 'ArrowRight');
    await expectDepth(page, fake, 3, '3 levels');
    await expect(navCount(page)).toHaveText('5');
    expect((await recordOf(fake)).unseen).toHaveLength(6);
  });

  test('what comes too deep is not reported once it is made deeper', async ({ page, fake }) => {
    const feed = await ready(page);
    await feed.pressKey('W');
    await press(page, 'ArrowDown');
    await press(page, 'h');
    await press(page, 'h');
    await expect(navCount(page)).toHaveText('3');
    addLate(fake, refs.thread.anvil, 'Late: to an answer.');
    addLate(fake, refs.thread.embers, 'Late: to what the author added.');
    await nextCheck(page);
    await expect(page.locator(TOAST)).toContainText('Late: to what the author added.');
    await expect(navCount(page)).toHaveText('4');
    await press(page, 'l');
    await expectDepth(page, fake, 2, '2 levels');
    // Bellows is back
    await expect(navCount(page)).toHaveText('5');
  });

  test('the Watched tab has the same choice', async ({ page, fake }) => {
    const feed = await ready(page);
    await feed.pressKey('Alt+w');
    const entry = page.locator(WATCHED_PANEL).locator(`[data-post-id="${POST_ID}"]`);
    const select = entry.getByRole('combobox', { name: 'Depth' });
    await expect(select.locator('option')).toHaveText([
      'All levels',
      'Direct replies',
      '2 levels',
      '3 levels',
    ]);
    await expect(entry.locator('.bsky-nav-watched-reply')).toHaveCount(6);
    await select.focus();
    await select.selectOption('Direct replies');
    await expect(entry.locator('.bsky-nav-watched-reply')).toHaveCount(3);
    await expect(select).toBeFocused();
    await expect(select).toHaveValue('1');
    await expect(select.locator('option')).toHaveCount(3);
    expect((await recordOf(fake)).depth).toBe(1);
    // Its keys are its own: the digit would go to another of Bluesky's tabs
    await press(page, '3');
    await expect(entry).toBeVisible();
    expect(new URL(page.url()).hash).toBe('#watched');
    await entry.getByRole('checkbox', { name: 'Replies' }).uncheck();
    await expect(select).toBeDisabled();
  });
});

test.describe("in What's new", () => {
  const panelOf = (page: Page) => page.locator('#bsky-nav-bar-panel');
  const rowsOf = (page: Page) => panelOf(page).locator('.bsky-nav-bar-item');
  const heading = (page: Page) => panelOf(page).locator('.bsky-nav-bar-group [data-bar-focus]');
  test.use({ settings: { hoverToFocus: false } });

  async function openPanel(page: Page) {
    await ready(page);
    await press(page, 'b');
    await expect(heading(page).first()).toBeFocused();
  }

  test.describe('with every reply listed', () => {
    test.use({ gmValues: storedWatch(EVERY) });

    test("W on the heading opens the thread's menu", async ({ page, fake }) => {
      await openPanel(page);
      await expect(rowsOf(page)).toHaveCount(6);
      await press(page, 'W');
      await expect(menuOf(page)).toHaveAttribute('data-post-id', POST_ID);
      await press(page, 'ArrowDown');
      await press(page, 'ArrowLeft');
      await press(page, 'ArrowLeft');
      await expectDepth(page, fake, 1, 'Direct replies');
      await expect(rowsOf(page)).toHaveCount(3);
      await press(page, 'Escape');
      await expect(heading(page).first()).toBeFocused();
    });

    test('Alt+w leaves it for the Watched tab', async ({ page }) => {
      await openPanel(page);
      await press(page, 'Alt+w');
      await expect(page.locator(WATCHED_PANEL)).toBeVisible();
      await expect(panelOf(page)).toBeHidden();
    });
  });

  test.describe('with only deep ones listed', () => {
    test.use({ gmValues: storedWatch(['crucible', 'dross']) });

    test('the panel has the keys again once the heading is gone', async ({ page }) => {
      await openPanel(page);
      await press(page, 'W');
      await press(page, 'ArrowDown');
      await press(page, 'ArrowLeft');
      await expect(rowsOf(page)).toHaveCount(0);
      await expect(slider(page)).toBeFocused();
      await press(page, 'Escape');
      await expect(panelOf(page)).toBeFocused();
      await press(page, 'Escape');
      await expect(panelOf(page)).toBeHidden();
    });
  });
});

test('Option+w as macOS sends it opens the Watched tab', async ({ page }) => {
  await ready(page);
  await page.evaluate(() =>
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: '∑',
        code: 'KeyW',
        altKey: true,
        bubbles: true,
        cancelable: true,
      })
    )
  );
  await expect(page.locator(WATCHED_PANEL)).toBeVisible();
  await expect(menuOf(page)).toHaveCount(0);
});

/**
 * The replies of a watched thread in What's new as the conversations they are, against the fake
 * Bluesky: their order and levels, whom one answers that isn't listed, what stays in place as rows
 * come and go, and collapsing. The keys between threads and topics are in taskbar-news.spec.ts. The bells that hide what is below a reply are in reply-bells.spec.ts, and the
 * list itself in notification-bar.spec.ts.
 *
 * The thread, below the first feed post; Erin's isn't news anymore:
 *   Anvil > Bellows > Crucible > Dross > Embers
 *   Flint
 *   (Erin) > Grist
 */

import type { Locator, Page } from '@playwright/test';
import { FAKE_NOW, timeAgo, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect, type Fake } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';

const WATCHES_KEY = 'bluesky_navigator_watches';
const MINUTE = 60_000;
const NOW_MS = Date.parse(FAKE_NOW);
const PANEL = '#bsky-nav-bar-panel';
const BELL = '.bsky-nav-watch-btn';

type World = ReturnType<ReturnType<typeof worldBuilder>['build']>;
const NAMES = ['anvil', 'bellows', 'crucible', 'dross', 'embers', 'flint', 'erin', 'grist'];

const world = worldBuilder()
  .withAccounts()
  .withFeed(4)
  .withEdit((w: World, made: object) => {
    const [root] = (made as { feed: string[] }).feed;
    const thread: Record<string, string> = {};
    const reply = (name: string, author: string, minutesAgo: number, text: string, to: string) => {
      const title = name[0].toUpperCase() + name.slice(1);
      const post = { author: `${author}.test`, minutesAgo, text: `${title}: ${text}` };
      thread[name] = w.addPost({ ...post, replyTo: thread[to] ?? root, timeline: false });
    };
    reply('anvil', 'tobias', 30, 'where does that number come from?', '');
    reply('bellows', 'orla', 26, 'page 4 of the report, second table.', 'anvil');
    reply('crucible', 'tobias', 20, "thanks, that's it. It leaves out the winter.", 'bellows');
    reply('dross', 'orla', 14, 'it does, they say so in the notes.', 'crucible');
    reply('embers', 'tobias', 5, 'then the title is wrong.', 'dross');
    reply('flint', 'orla', 9, 'actually, it was never about that.', '');
    reply('erin', 'orla', 25, 'same here since Monday.', '');
    reply('grist', 'tobias', 12, 'which version do you have?', 'erin');
    return { thread };
  });
const built = world.build() as World;
const refs = world.refs() as { feed: string[]; thread: Record<string, string> };
const rkey = (uri: string) => uri.split('/').pop()!;

/** A reply as the watch lists it; `path` as the script stores it. */
function entry(name: string, path: string[], to?: string) {
  const uri = refs.thread[name];
  const post = built.posts.get(uri)!;
  const author = built.accounts.get(post.authorDid)!;
  return {
    uri,
    rkey: rkey(uri),
    authorDid: post.authorDid,
    authorHandle: author.handle,
    authorName: author.displayName,
    authorAvatar: '',
    text: post.text,
    indexedAt: post.createdAt,
    path: path.map((above) => rkey(refs.thread[above])),
    ...(to && { to: `${to}.test` }),
  };
}
const ENTRIES = [
  entry('anvil', []),
  entry('bellows', ['anvil'], 'tobias'),
  entry('crucible', ['anvil', 'bellows'], 'orla'),
  entry('dross', ['anvil', 'bellows', 'crucible'], 'tobias'),
  entry('embers', ['anvil', 'bellows', 'crucible', 'dross'], 'orla'),
  entry('flint', []),
  entry('grist', ['erin'], 'orla'),
];

function watched(unseen: object[]) {
  const { authorDid } = built.posts.get(refs.feed[0])!;
  const { handle } = built.accounts.get(authorDid)!;
  const postId = rkey(refs.feed[0]);
  const record = {
    postId,
    uri: refs.feed[0],
    url: `/profile/${handle}/post/${postId}`,
    authorDid,
    authorHandle: handle,
    snippet: "The thread's first words",
    watchedAt: timeAgo(600),
    updatedAt: timeAgo(5),
    lastActivityAt: timeAgo(5),
    removedAt: null,
    baselined: true,
    known: NAMES.map((name) => refs.thread[name]),
    knownBefore: null,
    unseen,
  };
  return { [WATCHES_KEY]: JSON.stringify({ version: 1, watches: { [postId]: record } }) };
}

test.use({ world, settings: { hoverToFocus: false }, gmValues: watched(ENTRIES) });

const panelOf = (page: Page) => page.locator(PANEL);
const rowsOf = (page: Page) => panelOf(page).locator('.bsky-nav-bar-item');
const row = (page: Page, name: string) => rowsOf(page).filter({ hasText: `${name}:` });
const mainOf = (item: Locator) => item.locator('[data-bar-focus]');
const lineOf = (item: Locator) => item.locator('.bsky-nav-bar-to');
const heading = (page: Page) => panelOf(page).locator('.bsky-nav-bar-group [data-bar-focus]');
const removeButton = (page: Page, name: string) => row(page, name).locator('.bsky-nav-bar-remove');
const press = (page: Page, key: string) => page.keyboard.press(key);
const boxOf = async (locator: Locator) => (await locator.boundingBox())!;
const topOf = async (locator: Locator) => (await boxOf(locator)).y;

/** The rows as they look: how many steps in, the line above, and the first word. */
const tree = (page: Page) => () =>
  rowsOf(page).evaluateAll((items) => {
    const leftOf = (el: Element) => el.getBoundingClientRect().left;
    const step = (el: Element, item: Element) =>
      '.'.repeat(Math.round((leftOf(el) - leftOf(item)) / 20));
    return items.flatMap((item) => {
      const line = item.querySelector('.bsky-nav-bar-to')!;
      const main = item.querySelector('[data-bar-focus]')!;
      const word = item.querySelector('.bsky-nav-bar-snippet')!.textContent!.split(':')[0];
      return [
        ...(line.textContent ? [`${step(line, item)}${line.textContent}`] : []),
        `${step(main, item)}${word}`,
      ];
    });
  });

const IN_ORDER = [
  'Anvil',
  '.Bellows',
  '..Crucible',
  '...Dross',
  '...Embers',
  'Flint',
  '↳ to @orla.test',
  '.Grist',
];

async function openPanel(page: Page) {
  await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
  await press(page, 'b');
  await expect(heading(page)).toBeFocused();
}

const addLate = (fake: Fake, replyTo: string, text: string) =>
  fake.world.addPost({
    author: 'orla.test',
    createdAt: new Date(NOW_MS + 2 * MINUTE).toISOString(),
    text,
    replyTo,
    timeline: false,
  });

/** Go on until a check has found a late reply. */
async function found(page: Page, name: string) {
  await expect
    .poll(
      async () => {
        await page.clock.fastForward(MINUTE);
        return row(page, name).count();
      },
      { intervals: [300] }
    )
    .toBe(1);
}

test('replies are below what they answer, down to the fourth level', async ({ page }) => {
  await openPanel(page);
  expect(await tree(page)()).toEqual(IN_ORDER);
  await expect(heading(page)).toHaveAccessibleName(
    /^Thread by @\S+ 7 new replies The thread's first words$/
  );
  await expect(panelOf(page).locator('.bsky-nav-bar-title')).toContainText('🧵');
  await expect(mainOf(row(page, 'Grist'))).toHaveAccessibleName(
    /^Answer to @orla\.test Tobias Wren @tobias\.test Grist:/
  );
  // The line is no stop
  await press(page, 'End');
  await expect(mainOf(row(page, 'Grist'))).toBeFocused();
  await press(page, 'k');
  await expect(mainOf(row(page, 'Flint'))).toBeFocused();
});

test('an open post is in line with its row, and so is the one for the mouse', async ({ page }) => {
  await openPanel(page);
  await mainOf(row(page, 'Dross')).click();
  const post = row(page, 'Dross').locator('.bsky-nav-bar-post');
  await expect(post.locator('.sidecar-post')).toBeVisible();
  const name = await boxOf(row(page, 'Dross').locator('.bsky-nav-bar-name'));
  const text = await boxOf(post.locator('.sidecar-post-content'));
  expect(Math.abs(text.x - name.x)).toBeLessThan(2);
  await mainOf(row(page, 'Crucible')).hover();
  await page.clock.runFor(400);
  const popup = page.locator('.bsky-nav-bar-hover-post');
  await expect(popup).toBeVisible();
  const [main, item] = [mainOf(row(page, 'Crucible')), row(page, 'Crucible')];
  expect((await boxOf(popup)).x).toBeCloseTo((await boxOf(main)).x + 8, 0);
  const [{ x, width }, whole] = [await boxOf(popup), await boxOf(item)];
  expect(x + width).toBeLessThanOrEqual(whole.x + whole.width);
});

test('a late reply goes to its place, and the row the reader is on stays', async ({
  page,
  fake,
}) => {
  await openPanel(page);
  await mainOf(row(page, 'Flint')).click();
  await expect(row(page, 'Flint').locator('.sidecar-post')).toBeVisible();
  const top = await topOf(mainOf(row(page, 'Flint')));
  const element = await row(page, 'Flint').elementHandle();
  addLate(fake, refs.thread.anvil, 'Late: about the anvil.');
  addLate(fake, refs.feed[0], 'New: about the post.');
  await found(page, 'Late');
  expect(await tree(page)()).toEqual([
    ...IN_ORDER.slice(0, 5),
    '.Late',
    ...IN_ORDER.slice(5),
    'New',
  ]);
  expect(Math.abs((await topOf(mainOf(row(page, 'Flint')))) - top)).toBeLessThan(1.5);
  await expect(mainOf(row(page, 'Flint'))).toBeFocused();
  expect(await element!.evaluate((el) => el.isConnected)).toBe(true);
  // By their newest reply once it opens again
  await press(page, 'b');
  await press(page, 'b');
  expect((await tree(page)()).filter((line) => !line.startsWith('.'))).toEqual([
    'Anvil',
    'New',
    'Flint',
    '↳ to @orla.test',
  ]);
});

test('× on one after the other: what is below a removed one stays, and says whom it answers', async ({
  page,
}) => {
  await openPanel(page);
  const { x, y, width, height } = await boxOf(removeButton(page, 'Anvil'));
  const pressThere = () => page.mouse.click(x + width / 2, y + height / 2);
  await pressThere();
  await expect.poll(tree(page)).toEqual(['↳ to @tobias.test', ...IN_ORDER.slice(1)]);
  await expect(mainOf(row(page, 'Bellows'))).toBeFocused();
  expect(Math.abs((await topOf(removeButton(page, 'Bellows'))) - y)).toBeLessThan(1.5);
  await pressThere();
  await expect
    .poll(tree(page))
    .toEqual(['↳ to @orla.test', '.Crucible', '..Dross', '...Embers', ...IN_ORDER.slice(5)]);
  expect(Math.abs((await topOf(removeButton(page, 'Crucible'))) - y)).toBeLessThan(1.5);
  await expect(panelOf(page).locator('.bsky-nav-bar-post')).toHaveCount(0);
});

/** Change what the stored watch lists as another tab would, and have this page read it. */
const listOnly = (page: Page, unseen: object[]) =>
  page.evaluate(
    ([key, id, list]) => {
      const { __fakeGm: gm, GM_setValue: setValue } = window as unknown as {
        __fakeGm: { dump(): Record<string, string> };
        GM_setValue(key: string, value: string): void;
      };
      const value = JSON.parse(gm.dump()[key as string]);
      const updatedAt = new Date().toISOString();
      Object.assign(value.watches[id as string], { unseen: list, updatedAt });
      setValue(key as string, JSON.stringify(value));
      document.dispatchEvent(new Event('visibilitychange'));
    },
    [WATCHES_KEY, rkey(refs.feed[0]), unseen] as const
  );

test('rows above that go in another tab leave the row the reader is on in place', async ({
  page,
}) => {
  await openPanel(page);
  await mainOf(row(page, 'Dross')).click();
  await expect(row(page, 'Dross').locator('.sidecar-post')).toBeVisible();
  const top = await topOf(mainOf(row(page, 'Dross')));
  const panelTop = await topOf(panelOf(page));
  await listOnly(page, ENTRIES.slice(3));
  await expect
    .poll(tree(page))
    .toEqual(['↳ to @tobias.test', '.Dross', '..Embers', ...IN_ORDER.slice(5)]);
  expect(Math.abs((await topOf(mainOf(row(page, 'Dross')))) - top)).toBeLessThan(1.5);
  // The list got lower for it, as it can't scroll up any further
  expect(await topOf(panelOf(page))).toBeGreaterThan(panelTop + 20);
  await expect(mainOf(row(page, 'Dross'))).toBeFocused();
});

test.describe('in a list that scrolls', () => {
  test('a row whose answers are turned off stays under the mouse', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 420 });
    await openPanel(page);
    await mainOf(row(page, 'Crucible')).focus();
    const list = panelOf(page).locator('.bsky-nav-bar-list');
    await list.evaluate((el) => (el.scrollTop = el.scrollHeight));
    const bell = row(page, 'Bellows').locator(`:scope > ${BELL}`);
    // As far down as it goes with the row still in view
    await bell.scrollIntoViewIfNeeded();
    const top = await topOf(bell);
    await bell.click();
    await expect(row(page, 'Crucible')).toHaveCount(0);
    expect(Math.abs((await topOf(bell)) - top)).toBeLessThan(1.5);
    await expect(bell).toHaveAttribute('data-state', 'off');
    await bell.click();
    await expect.poll(tree(page)).toEqual(IN_ORDER);
    expect(Math.abs((await topOf(bell)) - top)).toBeLessThan(1.5);
  });
});

test.describe('stored by an older version', () => {
  // Neither paths nor names
  const plain = ENTRIES.map((each) => ({ ...each, path: undefined, to: undefined }));
  test.use({ gmValues: watched(plain) });

  test('they take their places at the next check, and the focus stays', async ({ page }) => {
    let release = () => {};
    const isHeld = new Promise<void>((done) => (release = done));
    await page.route('**/xrpc/app.bsky.feed.getPostThread*', async (route) => {
      await isHeld;
      await route.fallback();
    });
    await page.reload();
    await openPanel(page);
    await expect.poll(async () => (await tree(page)()).join()).not.toContain('.');
    await mainOf(row(page, 'Dross')).click();
    release();
    await expect
      .poll(async () => {
        await page.clock.fastForward(MINUTE);
        return (await tree(page)()).join();
      })
      .toContain('...Dross');
    await expect(mainOf(row(page, 'Dross'))).toBeFocused();
    expect(await tree(page)()).toEqual(IN_ORDER);
  });
});

test.describe('stored by an older version, and more than are listed at first', () => {
  // Newer than the ones they push down, so that posts above listed ones are not listed at first
  const newer = Array.from({ length: 8 }, (_, i) => ({
    ...ENTRIES[5],
    uri: refs.thread.flint.replace(rkey(refs.thread.flint), `newer${i}`),
    rkey: `newer${i}`,
    text: `Newer${i}: one of eight.`,
    indexedAt: timeAgo(6 + i),
  }));
  const plain = [...ENTRIES, ...newer].map((each) => ({ ...each, path: undefined, to: undefined }));
  test.use({ gmValues: watched(plain) });

  test('the listed ones stay as they take their places', async ({ page }) => {
    let release = () => {};
    const isHeld = new Promise<void>((done) => (release = done));
    await page.route('**/xrpc/app.bsky.feed.getPostThread*', async (route) => {
      await isHeld;
      await route.fallback();
    });
    await page.reload();
    await openPanel(page);
    await expect(rowsOf(page)).toHaveCount(10);
    const textsOf = () => rowsOf(page).locator('.bsky-nav-bar-snippet').allTextContents();
    const before = await textsOf();
    expect(before.join()).not.toContain('Anvil');
    const last = before.at(-1)!.split(':')[0];
    await mainOf(row(page, last)).click();
    release();
    await expect
      .poll(async () => {
        await page.clock.fastForward(MINUTE);
        return (await textsOf()).join();
      })
      .toContain('Anvil');
    expect(await textsOf()).toEqual(expect.arrayContaining(before));
    await expect(mainOf(row(page, last))).toBeFocused();
  });
});

test.describe('more than are listed at first', () => {
  const many = Array.from({ length: 12 }, (_, i) => ({
    ...ENTRIES[5],
    uri: refs.thread.flint.replace(rkey(refs.thread.flint), `many${i}`),
    rkey: `many${i}`,
    text: `Many${i}: one of twelve.`,
    indexedAt: timeAgo(40 + i),
  }));
  test.use({ gmValues: watched([...ENTRIES, ...many]) });

  test('a late reply does not push out the last ones', async ({ page, fake }) => {
    await openPanel(page);
    await expect(rowsOf(page)).toHaveCount(10);
    const last = rowsOf(page).last();
    await expect(last).toContainText('Many2:');
    await mainOf(last).focus();
    addLate(fake, refs.thread.bellows, 'Late: in between.');
    await found(page, 'Late');
    await expect(rowsOf(page)).toHaveCount(11);
    await expect(mainOf(row(page, 'Many2'))).toBeFocused();
    await panelOf(page).getByRole('button', { name: 'Show 9 more' }).click();
    await expect(mainOf(row(page, 'Many3'))).toBeFocused();
  });
});

const arrowOf = (item: Locator) => item.locator('.bsky-nav-bar-fold');
const belowOf = (item: Locator) => item.locator('.bsky-nav-bar-below');
const groupOf = (page: Page) => panelOf(page).locator('.bsky-nav-bar-group');
const openPosts = (page: Page) => panelOf(page).locator('.bsky-nav-bar-post');
const summary = (page: Page) => page.locator('.bsky-nav-bar-toggle');

test.describe('collapsing', () => {
  const REST = IN_ORDER.slice(5);

  test('left and right are the keys of a tree', async ({ page }) => {
    await openPanel(page);
    await expect(mainOf(row(page, 'Bellows'))).toHaveAttribute('aria-expanded', 'true');
    await expect(mainOf(row(page, 'Flint'))).not.toHaveAttribute('aria-expanded', /./);
    await mainOf(row(page, 'Bellows')).click();
    await expect(summary(page)).toHaveText('6 new');

    await press(page, 'ArrowLeft');
    expect(await tree(page)()).toEqual(['Anvil', '.Bellows', ...REST]);
    await expect(mainOf(row(page, 'Bellows'))).toBeFocused();
    await expect(mainOf(row(page, 'Bellows'))).toHaveAttribute('aria-expanded', 'false');
    await expect(mainOf(row(page, 'Bellows'))).toHaveAccessibleName(/3 replies, 3 new/);
    await expect(row(page, 'Bellows').locator('.bsky-nav-bar-post')).toBeVisible();
    // Up, which reads that one
    await press(page, 'ArrowLeft');
    await expect(mainOf(row(page, 'Anvil'))).toBeFocused();
    await expect(row(page, 'Anvil').locator('.bsky-nav-bar-post')).toBeVisible();
    await press(page, 'ArrowLeft');
    expect(await tree(page)()).toEqual(['Anvil', ...REST]);
    await expect(belowOf(row(page, 'Anvil'))).toHaveText('4 replies, 3 new');
    // What is hidden is passed
    await press(page, 'j');
    await expect(mainOf(row(page, 'Flint'))).toBeFocused();
    await press(page, 'ArrowRight');
    await expect(mainOf(row(page, 'Flint'))).toBeFocused();
    await press(page, 'k');
    await expect(mainOf(row(page, 'Anvil'))).toBeFocused();

    await press(page, 'ArrowLeft');
    await expect(heading(page)).toBeFocused();
    for (let i = 0; i < 2; i++) {
      await press(page, 'ArrowLeft');
      await expect(rowsOf(page)).toHaveCount(0);
      await expect(heading(page)).toBeFocused();
      await expect(heading(page)).toHaveAttribute('aria-expanded', 'false');
      await expect(groupOf(page)).toContainText('7 replies, 4 new');
    }
    await expect(summary(page)).toHaveText('4 new');

    // Back down, where all is as it was
    await press(page, 'ArrowRight');
    await expect(heading(page)).toBeFocused();
    expect(await tree(page)()).toEqual(['Anvil', ...REST]);
    await press(page, 'ArrowRight');
    await expect(mainOf(row(page, 'Anvil'))).toBeFocused();
    await press(page, 'ArrowRight');
    expect(await tree(page)()).toEqual(['Anvil', '.Bellows', ...REST]);
    await expect(belowOf(row(page, 'Anvil'))).toHaveText('');
    await press(page, 'ArrowRight');
    await press(page, 'ArrowRight');
    expect(await tree(page)()).toEqual(IN_ORDER);
    await expect(summary(page)).toHaveText('4 new');
    await press(page, 'ArrowRight');
    await expect(mainOf(row(page, 'Crucible'))).toBeFocused();
    await expect(row(page, 'Crucible').locator('.bsky-nav-bar-post')).toBeVisible();
    await expect(summary(page)).toHaveText('3 new');
  });

  test('× twice at one place, on a collapsed one and then on what it hid, reads nothing', async ({
    page,
  }) => {
    await openPanel(page);
    await arrowOf(row(page, 'Bellows')).click();
    expect(await tree(page)()).toEqual(['Anvil', '.Bellows', ...REST]);
    const { x, y, width, height } = await boxOf(removeButton(page, 'Bellows'));
    const pressThere = () => page.mouse.click(x + width / 2, y + height / 2);
    await pressThere();
    await expect(row(page, 'Bellows')).toHaveCount(0);
    expect(Math.abs((await topOf(removeButton(page, 'Crucible'))) - y)).toBeLessThan(1.5);
    await pressThere();
    await expect(row(page, 'Crucible')).toHaveCount(0);
    await expect(openPosts(page)).toHaveCount(0);
  });

  test('by key a whole thread leaves no blank room, and comes back as high', async ({ page }) => {
    await openPanel(page);
    const list = panelOf(page).locator('.bsky-nav-bar-list');
    const heightOf = async (item: Locator) => (await item.boundingBox())!.height;
    const before = await heightOf(list);
    await press(page, 'ArrowLeft');
    await expect(rowsOf(page)).toHaveCount(0);
    await expect
      .poll(async () => (await heightOf(list)) - (await heightOf(groupOf(page))))
      .toBeLessThan(5);
    await press(page, 'ArrowRight');
    await expect.poll(() => heightOf(list)).toBeCloseTo(before, 0);
    await expect(heading(page)).toBeFocused();
  });

  test('the mouse does it on the arrow, which stays in place', async ({ page }) => {
    await openPanel(page);
    await mainOf(row(page, 'Crucible')).click();
    await expect(row(page, 'Crucible').locator('.sidecar-post')).toBeVisible();
    const arrow = arrowOf(row(page, 'Anvil'));
    const top = await topOf(arrow);
    const isInPlace = async () => expect(Math.abs((await topOf(arrow)) - top)).toBeLessThan(1.5);
    await expect(arrowOf(row(page, 'Flint'))).toBeHidden();
    await arrow.click();
    // The row the reader was on is hidden: they are on this one now, which isn't read by that
    await expect(mainOf(row(page, 'Anvil'))).toBeFocused();
    expect(await tree(page)()).toEqual(['Anvil', ...REST]);
    await expect(openPosts(page)).toHaveCount(0);
    await expect(belowOf(row(page, 'Anvil'))).toHaveText('4 replies, 3 new');
    await expect(summary(page)).toHaveText('6 new');
    await isInPlace();
    await arrow.click();
    expect(await tree(page)()).toEqual(IN_ORDER);
    await expect(openPosts(page)).toHaveCount(0);
    await isInPlace();
    // From elsewhere the reader stays where they are
    await mainOf(row(page, 'Flint')).click();
    await arrowOf(row(page, 'Bellows')).click();
    await expect(row(page, 'Crucible')).toHaveCount(0);
    await expect(mainOf(row(page, 'Flint'))).toBeFocused();
    await expect(row(page, 'Flint').locator('.bsky-nav-bar-post')).toBeVisible();
    // The arrow is no stop for Tab, the heading's bell is
    await mainOf(row(page, 'Flint')).focus();
    await press(page, 'Home');
    await press(page, 'Tab');
    await expect(groupOf(page).locator('.bsky-nav-watch-btn')).toBeFocused();
    await press(page, 'Tab');
    await expect(groupOf(page).getByRole('button', { name: /^Mark all/ })).toBeFocused();
    await arrowOf(groupOf(page)).click();
    await expect(rowsOf(page)).toHaveCount(0);
    await expect(page).toHaveURL(/bsky\.app\/$/);
  });

  test('a row far down in a list that scrolls stays in place', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 420 });
    await openPanel(page);
    await press(page, 'End');
    await arrowOf(row(page, 'Crucible')).scrollIntoViewIfNeeded();
    const arrow = arrowOf(row(page, 'Crucible'));
    const top = await topOf(arrow);
    for (const count of [5, 7, 5]) {
      await arrow.click();
      await expect(rowsOf(page)).toHaveCount(count);
      expect(Math.abs((await topOf(arrow)) - top)).toBeLessThan(1.5);
    }
  });

  test('a key brings back the row it collapses, if that was scrolled out of view', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 300 });
    await openPanel(page);
    await mainOf(row(page, 'Anvil')).focus();
    const list = panelOf(page).locator('.bsky-nav-bar-list');
    await list.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect(mainOf(row(page, 'Anvil'))).not.toBeInViewport();
    await press(page, 'ArrowLeft');
    await expect(rowsOf(page)).toHaveCount(3);
    await expect(mainOf(row(page, 'Anvil'))).toBeInViewport({ ratio: 0.9 });
  });

  test('a list with no room below gets higher to show what opens', async ({ page }) => {
    await openPanel(page);
    await press(page, 'ArrowLeft');
    await expect(rowsOf(page)).toHaveCount(0);
    // Outside, the list takes the height it needs
    await page.locator('#bsky-navigator-search').focus();
    await page.mouse.move(5, 5);
    await expect.poll(async () => (await boxOf(panelOf(page))).height).toBeLessThan(90);
    await arrowOf(groupOf(page)).click();
    await expect(rowsOf(page)).toHaveCount(7);
    await expect(heading(page)).toBeFocused();
    await expect(mainOf(row(page, 'Dross'))).toBeInViewport({ ratio: 1 });
  });

  test('a late reply stays hidden and is counted, until the list closes', async ({
    page,
    fake,
  }) => {
    await openPanel(page);
    await arrowOf(row(page, 'Bellows')).click();
    addLate(fake, refs.thread.dross, 'Late: about the notes.');
    await expect
      .poll(
        async () => {
          await page.clock.fastForward(MINUTE);
          return belowOf(row(page, 'Bellows')).textContent();
        },
        { intervals: [300] }
      )
      .toBe('4 replies, 4 new');
    await expect(row(page, 'Late')).toHaveCount(0);
    // Its replies show again once it is removed
    await mainOf(row(page, 'Bellows')).focus();
    await press(page, 'x');
    await expect
      .poll(tree(page))
      .toEqual([
        'Anvil',
        '.↳ to @orla.test',
        '..Crucible',
        '...Dross',
        '...Embers',
        '...Late',
        ...REST,
      ]);
    await expect(mainOf(row(page, 'Crucible'))).toBeFocused();
    await arrowOf(row(page, 'Anvil')).click();
    await expect(row(page, 'Crucible')).toHaveCount(0);
    await press(page, 'b');
    await press(page, 'b');
    await expect(row(page, 'Crucible')).toHaveCount(1);
    await arrowOf(row(page, 'Anvil')).click();
    await expect(row(page, 'Crucible')).toHaveCount(0);
    await page.reload();
    await expect(row(page, 'Crucible')).toHaveCount(1);
  });

  test.describe('at the end of what is listed at first', () => {
    const first = Array.from({ length: 9 }, (_, i) => ({
      ...ENTRIES[5],
      uri: refs.thread.flint.replace(rkey(refs.thread.flint), `first${i}`),
      rkey: `first${i}`,
      text: `First${i}: one of nine.`,
      indexedAt: new Date(NOW_MS - (60 + i) * 1000).toISOString(),
    }));
    test.use({ gmValues: watched([...ENTRIES, ...first]) });

    test('right lists what is below, and "Show more" counts what is not hidden', async ({
      page,
    }) => {
      await openPanel(page);
      await expect(rowsOf(page).last()).toContainText('Anvil:');
      const more = panelOf(page).locator('.bsky-nav-bar-more');
      await expect(more).toHaveText(/Show 6 more/);
      await mainOf(row(page, 'Anvil')).click();
      await press(page, 'ArrowLeft');
      await expect(more).toHaveText(/Show 2 more/);
      await press(page, 'ArrowRight');
      await expect(rowsOf(page)).toHaveCount(14);
      await press(page, 'ArrowLeft');
      await press(page, 'b');
      await press(page, 'b');
      // Expanded, with what is below it not listed yet
      await expect(rowsOf(page)).toHaveCount(10);
      await mainOf(row(page, 'Anvil')).click();
      await press(page, 'ArrowRight');
      await expect(mainOf(row(page, 'Bellows'))).toBeFocused();
    });
  });
});

test.describe('on a phone', () => {
  test.use({ mobile: true });

  test('the arrows have room to tap, and the text to be read', async ({ page }) => {
    await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
    await page.locator('.bsky-nav-bar-toggle').tap();
    await expect(rowsOf(page)).toHaveCount(7);
    for (const item of [groupOf(page), row(page, 'Anvil'), row(page, 'Dross')]) {
      const { width, height } = await boxOf(arrowOf(item));
      expect(height).toBeGreaterThanOrEqual(40);
      expect(width).toBeGreaterThanOrEqual(24);
    }
    const top = await topOf(arrowOf(row(page, 'Bellows')));
    await arrowOf(row(page, 'Bellows')).tap();
    await expect(rowsOf(page)).toHaveCount(4);
    expect(Math.abs((await topOf(arrowOf(row(page, 'Bellows')))) - top)).toBeLessThan(1.5);
    const count = belowOf(row(page, 'Bellows'));
    await expect(count).toHaveText('3 replies, 3 new');
    expect(await count.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    const text = await boxOf(row(page, 'Bellows').locator('.bsky-nav-bar-snippet'));
    expect(text.width).toBeGreaterThan(60);
    await arrowOf(groupOf(page)).tap();
    await expect(rowsOf(page)).toHaveCount(0);
    await expect(page).toHaveURL(/bsky\.app\/$/);
  });

  test('there are two levels', async ({ page }) => {
    await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
    await page.locator('.bsky-nav-bar-toggle').tap();
    await expect(rowsOf(page)).toHaveCount(7);
    const lefts = await rowsOf(page).evaluateAll((items) =>
      items.map((item) => item.querySelector('[data-bar-focus]')!.getBoundingClientRect().left)
    );
    const [first, second] = [lefts[0], lefts[1]];
    expect(second).toBeGreaterThan(first + 10);
    expect(lefts).toEqual([first, second, second, second, second, first, second]);
    expect((await boxOf(lineOf(row(page, 'Grist')))).x).toBeCloseTo(first, 0);
    for (const button of [removeButton(page, 'Embers'), row(page, 'Embers').locator(BELL)]) {
      const { x, width, height } = await boxOf(button);
      expect(Math.min(width, height)).toBeGreaterThanOrEqual(40);
      expect(x + width).toBeLessThanOrEqual(390);
    }
  });
});

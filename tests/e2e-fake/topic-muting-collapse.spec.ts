/**
 * Posts in muted topics on Home collapsed to one line each ("Posts in muted topics: Collapse"),
 * against the fake Bluesky: which lines there are, what Show does, and that a line stays right
 * whatever redraws, refilters or reloads the feed.
 *
 * Which posts are muted, and when, is the same as with Hide: see topic-muting.spec.ts, also for how
 * the clock is moved until a muted topic has been read.
 */

import type { Locator, Page } from '@playwright/test';
import { FAKE_NOW, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect, type Fake } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { ThreadPage } from '../shared/pages/ThreadPage';
import { selectedNumber } from './helpers';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Past the time after which a muted topic is read again. */
const REREAD = 31 * MINUTE;

const MUTES_KEY = 'bluesky_navigator_topic_mutes';
const STATE_KEY = 'bluesky_state';

const ITEM = '[data-testid^="feedItem-by-"]';
const TIME = 'a[data-tooltip*=" at "]';
/** The line of a collapsed post. */
const STUB = '.bsky-nav-muted-stub';
/** The line above a post in a muted topic that is shown. */
const LINE = '.bsky-nav-muted-line';
const COUNT = '.bsky-nav-muted-count';

const BRIDGE = 'Kerch Bridge attack';
const COLLAPSE = { topicBadges: false, hoverToFocus: false, mutedTopicPosts: 'Collapse' };

type Edit = Parameters<ReturnType<typeof worldBuilder>['withEdit']>[0];
type World = Parameters<Edit>[0];
type Refs = Parameters<Edit>[1] & Record<string, string>;

/**
 * `count` feed posts, "(post 1)" the newest, by orla, tobias, pellmill and sunita in turn. The topic
 * lists `listed` of them, and a post that isn't on Home, `refs.opening`.
 */
const base = (count: number, listed: number[] = [], name = BRIDGE) =>
  worldBuilder()
    .withAccounts(4)
    .withFeed(count)
    .withTrends([{ id: 'bridge', name }])
    .withEdit((world, refs) => {
      const opening = post(world, 'orla', 400, 'opening', { timeline: false });
      world.topicFeeds.set('bridge', [...listed.map((n) => refs.feed[n - 1]), opening]);
      return { opening };
    });

/** A post whose text names it, for `rows`. */
function post(world: World, author: string, minutesAgo: number, name: string, more = {}) {
  const text = `Something to say. (post ${name})`;
  return world.addPost({ author: `${author}.test`, minutesAgo, text, ...more });
}

/** Posts A, B and C, a conversation Bluesky shows as one group, with the topic listing A. */
const group = () =>
  base(3).withEdit((world) => {
    const first = post(world, 'orla', 20, 'A');
    const second = post(world, 'tobias', 15, 'B', { replyTo: first });
    post(world, 'sunita', 5, 'C', { replyTo: second });
    list(world, first);
    return { first };
  });

const quoteOf = (uri: string) => ({ embed: { type: 'quote', uri } });
const list = (world: World, ...uris: string[]) => world.topicFeeds.get('bridge')!.push(...uris);
const rkeyOf = (uri: string) => uri.split('/').pop()!;

const muteValue = (name = BRIDGE, removedAt: string | null = null) =>
  JSON.stringify({
    version: 1,
    mutes: {
      bridge: {
        topicId: 'bridge',
        name,
        description: '',
        category: '',
        mutedAt: FAKE_NOW,
        updatedAt: removedAt ?? FAKE_NOW,
        removedAt,
        clearedAt: removedAt,
        lastActiveAt: null,
      },
    },
  });
const MUTED = { [MUTES_KEY]: muteValue() };

/** The script's saved state, with these posts read. */
const state = (read: string[], extra: Record<string, unknown> = {}) => ({
  [STATE_KEY]: JSON.stringify({
    seen: Object.fromEntries(read.map((uri) => [rkeyOf(uri), '2026-06-01T15:00:00.000Z'])),
    lastUpdated: '2026-06-01T15:00:00.000Z',
    ...extra,
  }),
});

/** What the line of a collapsed post by this author says. */
const stub = (author: string, name = BRIDGE) => `Muted: ${name} · @${author}.test · Show`;

/** What a reader can see in the feed, in order: the posts' names and the lines of collapsed ones. */
const rows = (page: Page) =>
  page.evaluate(
    ([item, line]) =>
      [...document.querySelectorAll<HTMLElement>(`${item}, ${line}`)]
        .filter((el) => el.offsetHeight > 0 && getComputedStyle(el).opacity !== '0')
        .filter((el) => !el.parentElement!.closest('.item'))
        .map((el) => {
          if (el.matches(line)) return el.textContent;
          const text = el.querySelector('[data-testid="postText"]')?.textContent ?? '';
          return text.match(/\((?:post )?([^()]+)\)/)?.[1];
        }),
    [ITEM, STUB]
  );

/** Move the clock along until these are the rows shown. */
const shows = (page: Page, expected: string[]) =>
  expect
    .poll(
      async () => {
        await page.clock.fastForward(SECOND);
        return rows(page);
      },
      { timeout: 30_000, intervals: [100] }
    )
    .toEqual(expected);

/** The names of posts `from` to `to`, with these lines in place of some. */
const numbers = (from: number, to: number, stubs: Record<number, string> = {}) =>
  Array.from({ length: to - from + 1 }, (_, i) => stubs[from + i] ?? String(from + i));

/** Let the script's short timers run: loads, lookups' delays and change events. */
async function runTimers(page: Page) {
  for (let i = 0; i < 3; i++) {
    await page.clock.fastForward(6 * SECOND);
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    );
  }
}

const itemOf = (page: Page, name: string | number) =>
  page.locator(ITEM).filter({ hasText: `(post ${name})` });
const stubs = (page: Page) => page.locator(STUB);
const showOf = (line: Locator) => line.getByRole('button', { name: /^Show/ });
const lineOf = (item: Locator) => item.locator(LINE);
const selected = (page: Page) => selectedNumber(new FeedPage(page));
const topOf = async (locator: Locator) => (await locator.boundingBox())!.y;
const middleOf = async (locator: Locator) => {
  const { x, y, width, height } = (await locator.boundingBox())!;
  return { x: x + width / 2, y: y + height / 2 };
};
const seenIds = async (fake: Fake) =>
  Object.keys(JSON.parse(((await fake.gm())[STATE_KEY] as string) ?? '{}').seen ?? {});

/** Select a post by its number with j, from the one selected now. */
async function selectPost(page: Page, n: number) {
  await expect(async () => {
    if ((await selected(page)()) !== n) await new FeedPage(page).pressKey('j');
    expect(await selected(page)()).toBe(n);
  }).toPass({ timeout: 20_000, intervals: [50] });
}

/**
 * Press the first Show twice in quick succession, a little apart, as a finger does. On a busy
 * machine the second press can come too late to belong to the first: then the page starts over.
 * @returns the place of the presses
 */
async function pressTwice(
  page: Page,
  feed: string[],
  press: (x: number, y: number) => Promise<void>
) {
  let place = { x: 0, y: 0 };
  await expect(async () => {
    await page.goto('https://bsky.app/');
    await shows(page, feed);
    await page.evaluate(() => {
      const times: number[] = [];
      (window as unknown as { __presses: number[] }).__presses = times;
      window.addEventListener('pointerdown', (event) => times.push(event.timeStamp), true);
    });
    place = await middleOf(showOf(stubs(page).first()));
    await press(place.x, place.y);
    await press(place.x + 5, place.y + 5);
    const times = await page.evaluate(
      () => (window as unknown as { __presses: number[] }).__presses
    );
    expect(times).toHaveLength(2);
    expect(times[1] - times[0]).toBeLessThan(400);
  }).toPass({ timeout: 40_000 });
  return place;
}

/** Filter the feed by a text. */
async function filterBy(page: Page, text: string) {
  await new FeedPage(page).pressKey('/');
  await page.locator('#bsky-navigator-search').fill(text);
  await page.keyboard.press('Enter');
}

/** Choose what becomes of muted posts in the settings dialog. */
async function choose(page: Page, value: 'Hide' | 'Collapse') {
  await new FeedPage(page).pressKey('Alt+.');
  const modal = page.locator('.config-modal');
  await modal.getByRole('tab', { name: /Topics/i }).click();
  await modal.locator('select[name="mutedTopicPosts"]').selectOption(value);
  await modal.getByRole('button', { name: /Save/i }).click();
  await expect(modal).toBeHidden();
}

/** Unmute the topic as another tab would; this one looks once a minute. */
async function unmute(page: Page) {
  await page.evaluate(
    ([key, json]) => localStorage.setItem(`__fakeGm:${key}`, JSON.stringify(json)),
    [MUTES_KEY, muteValue(BRIDGE, '2026-06-01T17:00:00.000Z')]
  );
  await page.clock.fastForward(MINUTE + SECOND);
}

/** Press Tab until this has the focus. */
async function tabTo(page: Page, target: Locator) {
  const hasFocus = () => target.evaluate((el) => el === document.activeElement);
  for (let i = 0; i < 200 && !(await hasFocus()); i++) await page.keyboard.press('Tab');
  await expect(target).toBeFocused();
}

/** How many changes to the page the script makes while nothing happens. */
async function changesWhileIdle(page: Page) {
  await page.evaluate(() => {
    const count = { changes: 0 };
    (window as unknown as { __count: typeof count }).__count = count;
    new MutationObserver((records) => (count.changes += records.length)).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['class', 'href'],
    });
  });
  await runTimers(page);
  return page.evaluate(
    () => (window as unknown as { __count: { changes: number } }).__count.changes
  );
}

test.use({ settings: COLLAPSE, gmValues: MUTED });

test.describe('collapsed posts', () => {
  const world = base(8, [2, 5]);
  test.use({ world });
  const FEED = numbers(1, 8, { 2: stub('tobias'), 5: stub('orla') });

  test('are one line each, with the reason in its tooltip', async ({ page }) => {
    await shows(page, FEED);
    await expect(stubs(page).first()).toHaveAttribute(
      'title',
      `${BRIDGE}\nPeople are talking about ${BRIDGE}.\nListed in this topic`
    );
    await expect(page.locator(COUNT)).toHaveCount(0);
    // One line of text, and nothing else of the post's row
    const row = stubs(page).first().locator('..');
    expect((await row.boundingBox())!.height).toBeLessThan(50);
  });

  test('are skipped by j, k, the counts and the feed map, and not read', async ({ page, fake }) => {
    await shows(page, FEED);
    const feed = new FeedPage(page);
    for (const n of [3, 4, 6]) {
      await feed.pressKey('j');
      await expect.poll(selected(page)).toBe(n);
    }
    await feed.pressKey('k');
    await expect.poll(selected(page)).toBe(4);
    await expect(page.locator('#itemCountStats')).toHaveText(/^\s*3\/6 \(\s*\d+ new\)\s*$/);
    await expect(
      page
        .locator('#bsky-navigator-toolbar, #bsky-navigator-global-statusbar')
        .locator('.feed-map-segment')
    ).toHaveCount(6);
    expect(await seenIds(fake)).not.toContain(rkeyOf(fake.refs.feed[1]));
  });

  test('a click on the line does nothing', async ({ page }) => {
    await shows(page, FEED);
    const line = stubs(page).first();
    await line.click({ position: { x: 40, y: 10 } });
    await runTimers(page);
    await expect(page).toHaveURL('https://bsky.app/');
    expect(await rows(page)).toEqual(FEED);
    expect(await selected(page)()).toBe(1);
  });

  test('a redraw or another post in their elements leaves one right line', async ({ page }) => {
    await shows(page, FEED);
    // Drawn anew, without the script's classes: only the post, then its whole row
    for (const wholeRow of [false, true]) {
      await itemOf(page, 5).evaluate((item, isRow) => {
        const copy = item.cloneNode(true) as Element;
        copy.classList.remove('filtered', 'topic-muted', 'item');
        copy.removeAttribute('data-bsky-nav-processed');
        if (!isRow) return item.replaceWith(copy);
        const row = item.closest('.thread')!;
        const newRow = row.cloneNode(false) as Element;
        const inner = item.parentElement!.cloneNode(false) as Element;
        newRow.classList.remove('filtered');
        inner.append(copy);
        newRow.append(inner);
        row.replaceWith(newRow);
      }, wholeRow);
      await runTimers(page);
      expect(await rows(page)).toEqual(FEED);
      await expect(stubs(page)).toHaveCount(2);
    }

    // Two muted posts trade their rows, so that neither is hidden or shown for it
    await page.evaluate(
      ([itemSelector, time]) => {
        const find = (n: number) =>
          [...document.querySelectorAll(itemSelector)].find((el) =>
            el.textContent!.includes(`(post ${n})`)
          )!;
        const [one, two] = [find(2), find(5)];
        const parts = (el: Element) => [el.innerHTML, el.getAttribute('data-testid')!];
        const [first, second] = [parts(one), parts(two)];
        [one.innerHTML, two.innerHTML] = [second[0], first[0]];
        one.setAttribute('data-testid', second[1]);
        two.setAttribute('data-testid', first[1]);
        [one, two].forEach((el) => {
          const link = el.querySelector(time)!;
          link.setAttribute('href', link.getAttribute('href')!);
        });
      },
      [ITEM, TIME] as const
    );
    await shows(page, numbers(1, 8, { 2: stub('orla'), 5: stub('tobias') }));
  });

  test('nothing is refiltered or moved over and over', async ({ page }) => {
    await shows(page, FEED);
    await showOf(stubs(page).first()).click();
    await shows(page, numbers(1, 8, { 5: stub('orla') }));
    await runTimers(page);
    expect(await changesWhileIdle(page)).toBe(0);
  });

  test('a filter leaves no line of a post it hides', async ({ page }) => {
    await shows(page, FEED);
    // Of the muted posts only 2 has it
    await filterBy(page, 'quiet');
    await shows(page, [stub('tobias')]);
    await runTimers(page);
    expect(await rows(page)).toEqual([stub('tobias')]);
    await showOf(stubs(page)).click();
    await shows(page, ['2']);
  });

  test.describe('with one read and hidden for it', () => {
    test.use({ gmValues: { ...MUTED, ...state([world.refs().feed[1]], { feedHideRead: true }) } });

    test('that one has no line', async ({ page }) => {
      await shows(
        page,
        numbers(1, 8, { 5: stub('orla') }).filter((name) => name !== '2')
      );
    });
  });

  test("the author's name is text, not HTML", async ({ page }) => {
    await shows(page, FEED);
    await itemOf(page, 2).evaluate((item) =>
      item.setAttribute('data-testid', 'feedItem-by-<b>tobias</b>.test')
    );
    await new FeedPage(page).pressKey(',');
    await shows(page, numbers(1, 8, { 2: stub('<b>tobias</b>'), 5: stub('orla') }));
    await expect(stubs(page).locator('b')).toHaveCount(0);
  });

  test.describe('and other pages', () => {
    test('show the posts, and Home still has its lines after', async ({ page }) => {
      await shows(page, FEED);
      await itemOf(page, 1).locator('a[href="/profile/orla.test"]').first().click();
      await expect(page).toHaveURL(/\/profile\/orla\.test$/);
      const profile = page.locator('[data-testid="profileScreen"], [data-testid="profileView"]');
      const own = profile.locator(ITEM).filter({ hasText: '(post 5)' }).filter({ visible: true });
      await expect(own).toHaveCount(1);
      await runTimers(page);
      await expect(own).toHaveCount(1);
      await expect(profile.locator(STUB)).toHaveCount(0);
      await page.goBack();
      await expect(page).toHaveURL('https://bsky.app/');
      await shows(page, FEED);
    });
  });
});

test.describe('Show', () => {
  const FEED = numbers(1, 8, { 2: stub('tobias'), 3: stub('pellmill') });
  const OPENED = numbers(1, 8, { 3: stub('pellmill') });
  test.use({ world: base(8, [2, 3]) });

  test('opens the post under its line and selects it', async ({ page, fake }) => {
    await shows(page, FEED);
    await showOf(stubs(page).first()).click();
    await expect.poll(() => rows(page)).toEqual(OPENED);
    await expect.poll(selected(page)).toBe(2);
    await expect(lineOf(itemOf(page, 2))).toHaveText(`Muted: ${BRIDGE}`);
    await expect(page.locator('#itemCountStats')).toContainText('2/7');
    // An ordinary post from now on: j reads it, and then hide-read hides it, line and all
    await new FeedPage(page).pressKey('j');
    await expect.poll(selected(page)).toBe(4);
    await expect(itemOf(page, 2)).toHaveClass(/item-read/);
    await expect.poll(() => seenIds(fake)).toContain(rkeyOf(fake.refs.feed[1]));
    await new FeedPage(page).pressKey('"');
    await shows(
      page,
      OPENED.filter((name) => name !== '2')
    );
  });

  test('keeps it open through a redraw and ",", until the page reloads', async ({ page }) => {
    await shows(page, FEED);
    await showOf(stubs(page).first()).click();
    await itemOf(page, 2).evaluate((el) => {
      const copy = el.cloneNode(true) as Element;
      copy.classList.remove('topic-muted', 'item');
      copy.removeAttribute('data-bsky-nav-processed');
      copy.querySelector('.bsky-nav-muted-line')!.remove();
      el.replaceWith(copy);
    });
    await runTimers(page);
    expect(await rows(page)).toEqual(OPENED);
    await expect(lineOf(itemOf(page, 2))).toHaveCount(1);
    await new FeedPage(page).pressKey(',');
    await runTimers(page);
    expect(await rows(page)).toEqual(OPENED);

    await page.reload();
    await shows(page, FEED);
  });

  test.describe('and the feed tabs', () => {
    test.use({ world: base(8, [2, 3]).withCustomFeed({}) });

    test('it is still open in the other feed and back', async ({ page }) => {
      const tab = (n: number) =>
        page.locator('[data-testid="homeScreenFeedTabs"] [role="tab"]').nth(n);
      await shows(page, FEED);
      await showOf(stubs(page).first()).click();
      await expect.poll(() => rows(page)).toEqual(OPENED);
      await tab(1).click();
      const isOpen = expect.poll(async () => {
        await page.clock.fastForward(SECOND);
        return (await rows(page)).filter((name) => name === '2' || name === stub('pellmill'));
      });
      await isOpen.toEqual(['2', stub('pellmill')]);
      await tab(0).click();
      await shows(page, OPENED);
    });
  });

  for (const key of ['Enter', 'Space']) {
    test(`is reached with Tab, and ${key} presses it once`, async ({ page }) => {
      await shows(page, FEED);
      await tabTo(page, showOf(stubs(page).first()));
      await page.keyboard.down(key);
      // Held down, it neither opens the next one nor reaches the feed's shortcuts
      for (let i = 0; i < 3; i++) await page.keyboard.down(key);
      await page.keyboard.up(key);
      await expect.poll(() => rows(page)).toEqual(OPENED);
      await expect.poll(selected(page)).toBe(2);
      await runTimers(page);
      expect(await rows(page)).toEqual(OPENED);
      await expect(page).toHaveURL('https://bsky.app/');
      // The feed's keys work again right away, and Tab goes on to the next line
      await new FeedPage(page).pressKey('j');
      await expect.poll(selected(page)).toBe(4);
      await tabTo(page, showOf(stubs(page).first()));
    });
  }

  test('a double-click opens one post and reaches nothing under it', async ({ page }) => {
    await shows(page, FEED);
    await showOf(stubs(page).first()).dblclick();
    await runTimers(page);
    expect(await rows(page)).toEqual(OPENED);
    await expect(page).toHaveURL('https://bsky.app/');
    // The next click is a new one
    await showOf(stubs(page).first()).click();
    await expect.poll(() => rows(page)).toEqual(numbers(1, 8));
    await expect.poll(selected(page)).toBe(3);
  });

  test('a second click that counts as a single one is ignored too, for a moment', async ({
    page,
  }) => {
    const { x, y } = await pressTwice(page, FEED, (x, y) => page.mouse.click(x, y));
    await expect.poll(() => rows(page)).toEqual(OPENED);
    await runTimers(page);
    await expect(page).toHaveURL('https://bsky.app/');
    // Later the same place is an ordinary part of the post
    await expect(async () => {
      await page.mouse.click(x, y);
      await expect(page).toHaveURL(/\/post\//, { timeout: 100 });
    }).toPass({ intervals: [1000] });
  });

  test('a click on the next one right after it works', async ({ page }) => {
    await shows(page, FEED);
    // The lower one first, so that the other stays where it is
    const next = await middleOf(showOf(stubs(page).first()));
    const { x, y } = await middleOf(showOf(stubs(page).nth(1)));
    await page.mouse.click(x, y);
    await page.mouse.click(next.x, next.y);
    await expect.poll(() => rows(page)).toEqual(numbers(1, 8));
    await expect.poll(selected(page)).toBe(2);
  });

  test.describe('on a touch screen', () => {
    test.use({ mobile: true });

    test('a double tap opens one post and stays on Home', async ({ page }) => {
      await pressTwice(page, FEED, (x, y) => page.touchscreen.tap(x, y));
      await expect.poll(() => rows(page)).toEqual(OPENED);
      await runTimers(page);
      await expect(page).toHaveURL('https://bsky.app/');
      const next = showOf(stubs(page).first());
      await next.scrollIntoViewIfNeeded();
      const place = await middleOf(next);
      await page.touchscreen.tap(place.x, place.y);
      await expect.poll(() => rows(page)).toEqual(numbers(1, 8));
      await expect(page).toHaveURL('https://bsky.app/');
    });
  });

  test('brings the counters of the posts up to date', async ({ page }) => {
    await shows(page, FEED);
    await selectPost(page, 4);
    const counter = (n: number) => itemOf(page, n).locator('.item-banner');
    await expect(counter(1)).toHaveText('1/6');
    await showOf(stubs(page).first()).click();
    await expect(counter(2)).toHaveText('2/7');
    await expect(counter(1)).toHaveText('1/7');
    await expect(counter(4)).toHaveText('3/7');
  });

  test('a post shown in an unrolled thread already has no line and no count', async ({ page }) => {
    await shows(page, FEED);
    // As the script marks the row of a post whose thread it has unrolled elsewhere in the feed
    await itemOf(page, 3).evaluate((item) => item.classList.add('unrolled-duplicate'));
    await showOf(stubs(page).first()).click();
    await expect.poll(() => rows(page)).toEqual(OPENED.filter((row) => row !== stub('pellmill')));
    await choose(page, 'Hide');
    await expect(page.locator(COUNT)).toHaveText('1 in muted topics');
  });
});

test.describe('a group', () => {
  test.describe('muted whole', () => {
    test.use({ world: group() });

    test('is one line by its first author, and opens whole', async ({ page }) => {
      await shows(page, [stub('orla'), '1', '2', '3']);
      await showOf(stubs(page)).click();
      await shows(page, ['A', 'B', 'C', '1', '2', '3']);
      await expect(page.locator('.item-selection-active')).toContainText('(post A)');
      await expect(page.locator(LINE)).toHaveCount(3);
      await expect(stubs(page)).toHaveCount(0);
    });

    test('stays open for a reply that joins it later', async ({ page, fake }) => {
      await shows(page, [stub('orla'), '1', '2', '3']);
      await showOf(stubs(page)).click();
      await shows(page, ['A', 'B', 'C', '1', '2', '3']);
      const { posts } = fake.world;
      const last = [...posts.keys()].find((uri) => /\(post C\)/.test(posts.get(uri)!.text))!;
      post(fake.world, 'pellmill', 0, 'D', { replyTo: last });
      const feed = new FeedPage(page);
      await feed.pressKey('End');
      await expect(async () => {
        await page.clock.fastForward(MINUTE);
        await expect(page.locator("button[aria-label^='Load new']").first()).toBeAttached({
          timeout: 200,
        });
      }).toPass();
      await feed.pressKey('u');
      await expect(itemOf(page, 'D')).toHaveCount(1);
      await runTimers(page);
      await expect(lineOf(itemOf(page, 'D'))).toHaveText(`Muted: ${BRIDGE}`);
      await expect(itemOf(page, 'D')).toBeVisible();
      await expect(stubs(page)).toHaveCount(0);
    });

    test.describe('with its first post read and hidden', () => {
      const { first } = group().refs() as unknown as Refs;
      test.use({ gmValues: { ...MUTED, ...state([first], { feedHideRead: true }) } });

      test('is a line for the posts left', async ({ page }) => {
        await shows(page, [stub('tobias'), '1', '2', '3']);
        await showOf(stubs(page)).click();
        await shows(page, ['B', 'C', '1', '2', '3']);
        await expect(page.locator('.item-selection-active')).toContainText('(post B)');
      });
    });
  });

  test.describe('muted partly', () => {
    test.use({
      world: base(3).withEdit((world, refs) => {
        const { opening } = refs as Refs;
        const first = post(world, 'orla', 20, 'A');
        const second = post(world, 'tobias', 15, 'B', { replyTo: first, ...quoteOf(opening) });
        post(world, 'sunita', 5, 'C', { replyTo: second, ...quoteOf(opening) });
      }),
    });

    test('has a line for each muted post', async ({ page }) => {
      await shows(page, ['A', stub('tobias'), stub('sunita'), '1', '2', '3']);
      await showOf(stubs(page).nth(1)).click();
      await shows(page, ['A', stub('tobias'), 'C', '1', '2', '3']);
      await expect(page.locator('.item-selection-active')).toContainText('(post C)');
    });
  });

  test.describe('that is a thread to unroll', () => {
    test.use({
      world: worldBuilder()
        .withAccounts(4)
        .withFeed(2)
        .withSelfThread({ length: 3 })
        .withTrends([{ id: 'bridge', name: BRIDGE }])
        .withEdit((world, refs) => list(world, refs.selfThread[0])),
      settings: { ...COLLAPSE, unrollThreads: true },
    });

    test('is one line, and opens as one post with its thread', async ({ page }) => {
      await shows(page, [stub('orla'), '1', '2']);
      await showOf(stubs(page)).click();
      await shows(page, ['1/3', '1', '2']);
      await expect(new ThreadPage(page).unrolledPosts).toHaveCount(2);
    });
  });
});

test.describe('a match found while reading', () => {
  test.use({ world: base(12, [3]) });

  test('waits on the screen until ",", and is collapsed at once below it', async ({
    page,
    fake,
  }) => {
    await shows(page, numbers(1, 12, { 3: stub('pellmill') }));
    await page.keyboard.press('Shift');
    await expect(itemOf(page, 2)).toBeInViewport();
    await expect(itemOf(page, 10)).not.toBeInViewport();
    const before = await topOf(itemOf(page, 2));
    list(fake.world, ...[1, 2, 10].map((n) => fake.refs.feed[n - 1]));
    await page.clock.fastForward(REREAD);
    const waiting = numbers(1, 12, { 3: stub('pellmill'), 10: stub('tobias') });
    await shows(page, waiting);
    await runTimers(page);
    expect(await rows(page)).toEqual(waiting);
    expect(await topOf(itemOf(page, 2))).toBeCloseTo(before, 0);
    await new FeedPage(page).pressKey(',');
    await shows(page, [
      stub('orla'),
      stub('tobias'),
      ...numbers(3, 12, { 3: stub('pellmill'), 10: stub('tobias') }),
    ]);
    await expect.poll(selected(page)).toBe(4);
  });
});

test.describe('switching the setting', () => {
  const LISTED = [2, 3];
  const HIDDEN = numbers(1, 12).filter((n) => !LISTED.includes(Number(n)));
  const COLLAPSED = numbers(1, 12, { 2: stub('tobias'), 3: stub('pellmill') });
  test.use({ world: base(12, LISTED), sharedGm: true });

  test('converts at once both ways, and keeps the place', async ({ page }) => {
    await shows(page, COLLAPSED);
    await selectPost(page, 7);
    await runTimers(page);
    const before = await topOf(itemOf(page, 7));
    const isInPlace = async () =>
      expect(Math.abs((await topOf(itemOf(page, 7))) - before)).toBeLessThanOrEqual(1);

    await choose(page, 'Hide');
    await expect.poll(() => rows(page)).toEqual(HIDDEN);
    await expect(stubs(page)).toHaveCount(0);
    await expect(page.locator(COUNT)).toHaveText('2 in muted topics');
    await isInPlace();

    // Also with the hidden posts revealed
    await page.locator(COUNT).click();
    await expect.poll(() => rows(page)).toEqual(numbers(1, 12));
    await choose(page, 'Collapse');
    await expect.poll(() => rows(page)).toEqual(COLLAPSED);
    await expect(page.locator(`${COUNT}, ${LINE}`)).toHaveCount(0);
    await isInPlace();
    await expect.poll(selected(page)).toBe(7);
  });

  test.describe('in another tab', () => {
    // A check of the watched threads would have the script look at the setting too
    test.use({ settings: { ...COLLAPSE, watchThreads: false } });

    test('converts this one within a minute', async ({ page, fake }) => {
      await shows(page, COLLAPSED);
      const other = await fake.openTab('/');
      await shows(other, COLLAPSED);
      await choose(other, 'Hide');
      await expect.poll(() => rows(other)).toEqual(HIDDEN);
      await page.clock.fastForward(MINUTE + SECOND);
      await expect.poll(() => rows(page)).toEqual(HIDDEN);
      // And at once when the reader comes back to it
      await choose(other, 'Collapse');
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await expect.poll(() => rows(page)).toEqual(COLLAPSED);
    });
  });

  test('unmuting in another tab leaves no line', async ({ page }) => {
    await shows(page, COLLAPSED);
    await showOf(stubs(page).first()).click();
    await unmute(page);
    await shows(page, numbers(1, 12));
    await expect(page.locator(`${STUB}, ${LINE}, .topic-muted`)).toHaveCount(0);
  });
});

test.describe("the reader's place", () => {
  test.use({ world: base(12, [2, 3, 4]) });

  // As in Safari, which doesn't keep the place by itself
  const stopAnchoring = (page: Page) =>
    page.addStyleTag({ content: '* { overflow-anchor: none !important }' });

  test('stays when a line opens above the selected post', async ({ page }) => {
    await shows(
      page,
      numbers(1, 12, { 2: stub('tobias'), 3: stub('pellmill'), 4: stub('sunita') })
    );
    await stopAnchoring(page);
    await selectPost(page, 5);
    await page.evaluate((selector) => {
      document.querySelectorAll(selector)[1].scrollIntoView({ block: 'center' });
    }, STUB);
    await runTimers(page);
    const line = stubs(page).nth(1);
    const before = await topOf(line);
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await showOf(line).click();
    await expect.poll(selected(page)).toBe(3);
    await runTimers(page);
    // The post is now where its line was
    expect(Math.abs((await topOf(itemOf(page, 3))) - before)).toBeLessThanOrEqual(10);
    await expect(stubs(page)).toHaveCount(2);
  });

  test('stays when Bluesky draws the row of a line above it anew', async ({ page }) => {
    await shows(
      page,
      numbers(1, 12, { 2: stub('tobias'), 3: stub('pellmill'), 4: stub('sunita') })
    );
    await stopAnchoring(page);
    await selectPost(page, 8);
    await runTimers(page);
    const before = await topOf(itemOf(page, 8));
    await itemOf(page, 3).evaluate((item) => {
      const row = item.closest('.thread')!;
      const newRow = row.cloneNode(true) as Element;
      newRow.querySelector('.bsky-nav-muted-stub')!.remove();
      const copy = newRow.querySelector('.item')!;
      copy.classList.remove('filtered', 'topic-muted', 'item');
      copy.removeAttribute('data-bsky-nav-processed');
      row.replaceWith(newRow);
    });
    await runTimers(page);
    await expect(stubs(page)).toHaveCount(3);
    expect(Math.abs((await topOf(itemOf(page, 8))) - before)).toBeLessThanOrEqual(1);
  });
});

test.describe('where nothing but lines is on the screen', () => {
  const LISTED = Array.from({ length: 28 }, (_, i) => i + 3);
  test.use({ world: base(30, LISTED), sharedGm: true });

  test('the place stays when they become posts again', async ({ page }) => {
    await expect(stubs(page)).toHaveCount(28, { timeout: 30_000 });
    await page.addStyleTag({ content: '* { overflow-anchor: none !important }' });
    await page.keyboard.press('Shift');
    await stubs(page)
      .nth(14)
      .evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await runTimers(page);
    await expect(itemOf(page, 2)).not.toBeInViewport();
    const tops = (selector: string) =>
      page
        .locator(selector)
        .evaluateAll((els) => els.map((el) => el.parentElement!.getBoundingClientRect().top));
    const before = await tops(STUB);
    await unmute(page);
    await expect(stubs(page)).toHaveCount(0);
    // One of the lines that were on the screen: its post is now exactly where it was
    const isOnScreen = (top: number) => top > 0 && top < 720;
    expect(before.filter(isOnScreen).length).toBeGreaterThan(5);
    const after = (await tops(`div:has(> ${ITEM})`)).slice(-before.length);
    const shifts = before.map((top, i) => (isOnScreen(top) ? Math.abs(after[i] - top) : Infinity));
    expect(Math.min(...shifts)).toBeLessThanOrEqual(1);
  });
});

test.describe("in Bluesky's virtualized list", () => {
  test.use({
    world: base(8, [2, 5]),
    betaChannel: true,
    settings: { ...COLLAPSE, allowBskyListVirtualization: true },
  });

  test('a line has its place between the posts', async ({ page }) => {
    await shows(page, numbers(1, 8, { 2: stub('tobias'), 5: stub('orla') }));
    await expect(page.locator('[data-list-row]').first()).toBeAttached();
    const [above, line, below] = await Promise.all(
      [itemOf(page, 1), stubs(page).first(), itemOf(page, 3)].map(
        async (locator) => (await locator.boundingBox())!
      )
    );
    expect(line.height).toBeGreaterThan(20);
    expect(line.y).toBeGreaterThanOrEqual(above.y + above.height - 1);
    expect(below.y).toBeGreaterThanOrEqual(line.y + line.height - 1);
    await showOf(stubs(page).first()).click();
    await shows(page, numbers(1, 8, { 5: stub('orla') }));
  });
});

test.describe('when every post is in a muted topic', () => {
  test.use({ world: base(4, [1, 2, 3, 4]) });

  test('the lines show without a message, and one can be opened', async ({ page }) => {
    const lines = ['orla', 'tobias', 'pellmill', 'sunita'].map((author) => stub(author));
    await shows(page, lines);
    await expect(page.locator('#messageContainer')).toHaveCount(0);
    await new FeedPage(page).pressKey(',');
    await runTimers(page);
    expect(await rows(page)).toEqual(lines);
    await expect(page.locator('#messageContainer')).toHaveCount(0);
    await showOf(stubs(page).nth(2)).click();
    await expect.poll(() => rows(page)).toEqual([lines[0], lines[1], '3', lines[3]]);
    await expect.poll(selected(page)).toBe(3);
  });
});

test.describe('on a phone', () => {
  const LONG = 'A trending topic with quite a long name that never ends';
  test.use({
    world: base(8, [2, 5], LONG),
    gmValues: { [MUTES_KEY]: muteValue(LONG) },
    mobile: true,
  });

  test('the line keeps to one row, with the author and Show in view', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await shows(page, numbers(1, 8, { 2: stub('tobias', LONG), 5: stub('orla', LONG) }));
    const line = stubs(page).first();
    const box = (await showOf(line).boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(375);
    expect((await line.boundingBox())!.height).toBeLessThan(50);
    const author = (await line.getByText('@tobias.test').boundingBox())!;
    expect(author.width).toBeGreaterThan(60);
    expect(author.x + author.width).toBeLessThanOrEqual(box.x);
  });
});

test.describe('with nothing muted', () => {
  test.use({ world: base(4, [2]), gmValues: {} });

  test('there is no line', async ({ page }) => {
    await shows(page, numbers(1, 4));
    await runTimers(page);
    await expect(page.locator(`${STUB}, ${LINE}, ${COUNT}, .topic-muted`)).toHaveCount(0);
  });
});

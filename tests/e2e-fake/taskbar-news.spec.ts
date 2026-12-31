/**
 * The notification bar with "Status bar news" set to "Buttons", against the fake Bluesky: a button
 * in the status bar for each watched thread and topic with news, how many fit, and what a press on
 * one does. The list itself is in notification-bar.spec.ts.
 *
 * The tests start from stored watches and topics that already have news.
 */

import type { Locator, Page } from '@playwright/test';
import { timeAgo, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';

const WATCHES_KEY = 'bluesky_navigator_watches';
const TOPICS_KEY = 'bluesky_navigator_topic_watches';
const ANNOUNCED_KEY = 'bluesky_navigator_topic_announced';
const ROUND_KEY = 'bluesky_navigator_topic_round';

const BAR = '#bsky-navigator-global-statusbar';
const ROW = `${BAR} .bsky-nav-bar-row`;
const TASKS = `${ROW} .bsky-nav-bar-tasks`;
const PANEL = '#bsky-nav-bar-panel';
const LONG_URL = `https://youtu.be/${'Zx9'.repeat(40)}`;
const TRENDING = '2 new trending topics';
const TRENDING_NAMES = 'Bake off final · Comet';

type World = ReturnType<ReturnType<typeof worldBuilder>['build']>;

const world = worldBuilder()
  .withAccounts()
  .withFeed(12)
  .withTrends([{ id: 'bridge', name: 'Kerch Bridge attack', category: 'politics', posts: 0 }])
  .withEdit((w: World, made: object) => {
    const { feed } = made as { feed: string[] };
    /** Replies to a feed post, the newest of them `minutesAgo`. */
    const replies = (n: number, name: string, count: number, minutesAgo: number) =>
      Array.from({ length: count }, (_, i) =>
        w.addPost({
          author: i % 2 ? 'orla.test' : 'tobias.test',
          minutesAgo: minutesAgo + i,
          text: `${name} ${i + 1}, a reply.`,
          replyTo: feed[n],
          timeline: false,
        })
      );
    return {
      first: replies(0, 'First', 3, 5),
      second: replies(1, 'Second', 2, 15),
      many: replies(2, 'Many', 15, 6),
      topic: ['tobias.test', 'orla.test'].map((author, i) =>
        w.addPost({ author, minutesAgo: 20 + i, text: `Bridge ${i + 1}.`, timeline: false })
      ),
    };
  });
const built = world.build() as World;
const refs = world.refs() as { feed: string[] } & Record<string, string[]>;
const rkey = (uri: string) => uri.split('/').pop()!;

/** A post as a watch or topic record lists it. */
function entry(uri: string, more = {}) {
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
    // Where it is in its thread, or the first check would add that
    path: [],
    level: 1,
    ...more,
  };
}

/** The stored watch of a feed post with these replies new. */
function watch(n: number, snippet: string, unseen: object[]) {
  const uri = refs.feed[n];
  const { authorDid } = built.posts.get(uri)!;
  return {
    postId: rkey(uri),
    uri,
    url: `/profile/${authorDid}/post/${rkey(uri)}`,
    authorDid,
    authorHandle: built.accounts.get(authorDid)!.handle,
    snippet,
    watchedAt: timeAgo(600),
    updatedAt: timeAgo(5),
    lastActivityAt: timeAgo(5),
    removedAt: null,
    baselined: true,
    known: [...refs.first, ...refs.second, ...refs.many],
    knownBefore: null,
    unseen,
  };
}
type Watch = ReturnType<typeof watch>;

const news = (uris: string[]) => uris.map((uri) => entry(uri));
const FIRST = watch(0, 'First thread', news(refs.first));
const SECOND = watch(1, 'Second thread', news(refs.second));
const MANY = watch(2, 'Busy thread', news(refs.many));

const watches = (...records: Watch[]) => ({
  [WATCHES_KEY]: JSON.stringify({
    version: 1,
    watches: Object.fromEntries(records.map((record) => [record.postId, record])),
  }),
});

/** A watched topic with two reported posts, and two new trending topics announced. */
const TOPICS = {
  [TOPICS_KEY]: JSON.stringify({
    version: 1,
    topics: {
      bridge: {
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
        known: refs.topic.map((uri) => ({ uri, at: timeAgo(20) })),
        posts: refs.topic.map((uri) =>
          entry(uri, { seenAt: null, reportedAt: timeAgo(5), unfiltered: false, hidden: false })
        ),
      },
    },
  }),
  [ANNOUNCED_KEY]: JSON.stringify({
    version: 1,
    topics: ['Bake off final', 'Comet'].map((name, i) => ({
      topicId: `new${i}`,
      name,
      link: '',
      at: timeAgo(30),
    })),
  }),
  // The next round is 9 minutes away
  [ROUND_KEY]: JSON.stringify({ startedAt: Date.parse(timeAgo(1)), tabId: 'closed' }),
};

const ALL = { ...watches(FIRST, SECOND), ...TOPICS };
const IN_ORDER = ['First thread', 'Second thread', 'Kerch Bridge attack', TRENDING_NAMES];

// Without kinds of their own the watches would get a list of quotes at their first check
const base = { hoverToFocus: false, topicAlerts: true, watchQuotes: false };
const settings = { ...base, barNews: 'Buttons' };
test.use({ world, settings, gmValues: ALL });

const summary = (page: Page) => page.locator(`${ROW} .bsky-nav-bar-toggle`);
const tasks = (page: Page) => page.locator(`${TASKS} [data-bar-task]`);
const task = (page: Page, text: string) => tasks(page).filter({ hasText: text });
const more = (page: Page) => page.locator(`${TASKS} .bsky-nav-bar-more-tasks`);
const texts = (page: Page) => tasks(page).locator('.bsky-nav-bar-task-text');
const counts = (page: Page) => tasks(page).locator('.bsky-nav-bar-task-count');
const countOf = (page: Page, text: string) => task(page, text).locator('.bsky-nav-bar-task-count');
const pressed = (page: Page) => page.locator(`${TASKS} [aria-current="true"]`);
const panelOf = (page: Page) => page.locator(PANEL);
const heading = (page: Page, text: string) =>
  panelOf(page).locator('.bsky-nav-bar-group').filter({ hasText: text });
const rowsOf = (page: Page) => panelOf(page).locator('.bsky-nav-bar-item');
const row = (page: Page, text: string) => rowsOf(page).filter({ hasText: text });
const mainOf = (item: Locator) => item.locator('[data-bar-focus]');
const boxOf = async (locator: Locator) => (await locator.boundingBox())!;
const press = (page: Page, key: string) => page.keyboard.press(key);

/** Wait until Home's first post is selected and the buttons are there. */
async function ready(page: Page) {
  await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
  await expect(page.locator(TASKS)).toBeVisible();
}

/** The script's stored watches. */
const stored = (page: Page): Promise<{ watches: Record<string, Watch> }> =>
  page.evaluate((key) => {
    const { __fakeGm: gm } = window as unknown as { __fakeGm: { dump(): Record<string, string> } };
    return JSON.parse(gm.dump()[key]);
  }, WATCHES_KEY);

/**
 * Store watches as another tab would, and have this page read them. `thenPress` is the key of a
 * button to press before the page has drawn the change.
 */
const storeWatches = (page: Page, records: Watch[], thenPress?: string) =>
  page.evaluate(
    ([key, json, taskKey]) => {
      const { __fakeGm: gm, GM_setValue: setValue } = window as unknown as {
        __fakeGm: { dump(): Record<string, string> };
        GM_setValue(key: string, value: string): void;
      };
      const button = document.querySelector<HTMLElement>(`[data-bar-task="${taskKey}"]`);
      const value = JSON.parse(gm.dump()[key!]);
      const updatedAt = new Date().toISOString();
      for (const record of JSON.parse(json!)) {
        value.watches[record.postId] = { ...value.watches[record.postId], ...record, updatedAt };
      }
      setValue(key!, JSON.stringify(value));
      // As when the reader comes back from another tab
      document.dispatchEvent(new Event('visibilitychange'));
      button?.click();
    },
    [WATCHES_KEY, JSON.stringify(records), thenPress] as const
  );

/** Set "Status bar news" in the script's settings and save them. */
async function setNewsStyle(page: Page, style: string, buttonStyle?: string) {
  await press(page, 'Alt+.');
  const modal = page.locator('.config-modal');
  await modal.getByRole('tab', { name: 'Notifications' }).click();
  await modal.getByRole('combobox', { name: 'Status bar news' }).selectOption(style);
  const looks = modal.getByRole('combobox', { name: 'Button style' });
  if (buttonStyle) await looks.selectOption(buttonStyle);
  else await expect(looks).toBeVisible({ visible: style === 'Buttons' });
  await modal.getByRole('button', { name: /Save/i }).click();
  await expect(modal).toBeHidden();
}

test.describe('as the settings come', () => {
  test.use({ settings: base });

  test('there are no buttons; changing the setting shows them at once, in as high a row', async ({
    page,
    fake,
  }) => {
    await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
    const newest = '7 new @tobias.test: “First 1, a reply.”';
    await expect(summary(page)).toHaveText(newest);
    await expect(tasks(page)).toHaveCount(0);
    await expect(page.locator(TASKS)).toBeHidden();
    const height = async () => (await boxOf(page.locator(ROW))).height;
    const wide = await height();

    await setNewsStyle(page, 'Buttons');
    await expect(page.locator(TASKS)).toBeVisible();
    await expect(summary(page)).toHaveText('7 new');
    await expect(page.locator(TASKS)).toHaveAttribute('data-button-style', 'Soft pills');
    expect(await height()).toBe(wide);
    const lefts = async () =>
      Promise.all((await tasks(page).all()).map(async (el) => (await boxOf(el)).x));
    const places = await lefts();
    for (const look of ['Underlined tabs', 'Outlined chips', 'Windows 95', 'Soft pills']) {
      await setNewsStyle(page, 'Buttons', look);
      await expect(page.locator(TASKS)).toHaveAttribute('data-button-style', look);
      expect(await height()).toBe(wide);
      await expect.poll(lefts).toEqual(places);
    }

    // On a phone the row is as high too, with the buttons and without
    await page.setViewportSize({ width: 390, height: 720 });
    await expect.poll(async () => (await boxOf(page.locator(BAR))).width).toBe(390);
    const narrow = await height();
    await setNewsStyle(page, 'Summary');
    await expect(tasks(page)).toHaveCount(0);
    expect(await height()).toBe(narrow);
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(summary(page)).toHaveText(newest);
    // The arrows work without the buttons too
    await press(page, 'b');
    await press(page, 'Shift+ArrowRight');
    await expect(mainOf(heading(page, 'Second thread'))).toBeFocused();
    await press(page, 'Shift+ArrowLeft');
    await expect(mainOf(heading(page, 'First thread'))).toBeFocused();
    expect(fake.pageLoads()).toBe(1);
  });
});

test.describe('the buttons', () => {
  test('one for each thread and topic, newest first, with its count and its full name', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 790, height: 720 });
    await ready(page);
    await expect(texts(page)).toHaveText(IN_ORDER);
    await expect(counts(page)).toHaveText(['3', '2', '2', '2']);
    await expect(more(page)).toHaveCount(0);
    await expect(pressed(page)).toHaveCount(0);
    const names = [
      `Thread by @${FIRST.authorHandle}: 3 new replies`,
      `Thread by @${SECOND.authorHandle}: 2 new replies`,
      'Topic: Kerch Bridge attack: 2 new posts',
      `${TRENDING}: ${TRENDING_NAMES}`,
    ];
    for (const [i, name] of names.entries()) {
      await expect(tasks(page).nth(i)).toHaveAccessibleName(name);
      const tooltip = name.replace('Thread by', '🧵');
      await expect(tasks(page).nth(i)).toHaveAttribute('title', tooltip);
    }
    await expect(summary(page)).toHaveAccessibleName("What's new, 7 new");
  });

  for (const { width, height, least } of [
    { width: 1000, height: 20, least: 4 },
    { width: 390, height: 40, least: 1 },
    { width: 320, height: 40, least: 0 },
  ]) {
    test(`at ${width}px as many as fit, and the rest are counted`, async ({ page }) => {
      await page.setViewportSize({ width, height: 720 });
      await ready(page);
      const parts = page.locator(
        `${ROW} :is(#bottomLoadIndicator, .bsky-nav-bar-toggle, .bsky-nav-bar-task, #globalPreferencesIndicator)`
      );
      /** The left and right edges of what shows in the row, and whether they are in order. */
      const isTidy = () =>
        parts.evaluateAll((els) => {
          const boxes = els
            .filter((el) => el.getClientRects().length > 0)
            .map((el) => el.getBoundingClientRect());
          return boxes.every((box, i) => i === 0 || box.left >= boxes[i - 1].right - 0.5);
        });
      await expect.poll(isTidy).toBe(true);
      const shown = await tasks(page).count();
      expect(shown).toBeGreaterThanOrEqual(least);
      await expect(texts(page)).toHaveText(IN_ORDER.slice(0, shown));
      const rest = IN_ORDER.length - shown;
      await expect(more(page)).toHaveText(rest ? [`+${rest}`] : []);
      await expect(page.locator(`${BAR} #globalPreferencesIndicator`)).toBeInViewport({ ratio: 1 });
      const section = await boxOf(page.locator(TASKS));
      const last = await boxOf(rest ? more(page) : tasks(page).last());
      expect(last.x + last.width).toBeLessThanOrEqual(section.x + section.width + 0.5);
      for (let i = 0; i < shown; i++) {
        const box = await boxOf(tasks(page).nth(i));
        expect(box.width).toBeGreaterThanOrEqual(95.5);
        expect(box.width).toBeLessThanOrEqual(180.5);
        expect(box.height).toBeGreaterThanOrEqual(height);
      }
    });
  }

  test.describe('with a larger count', () => {
    test.use({ gmValues: watches(FIRST, SECOND, MANY) });

    test('there is only "+3" where not even one fits', async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 720 });
      await ready(page);
      await expect(summary(page)).toHaveText('20 new');
      await expect(more(page)).toHaveText('+3');
      await expect(tasks(page)).toHaveCount(0);
      const [toggle, rest, gear] = await Promise.all(
        [summary(page), more(page), page.locator(`${BAR} #globalPreferencesIndicator`)].map(boxOf)
      );
      expect(rest.x).toBeGreaterThanOrEqual(toggle.x + toggle.width);
      expect(gear.x).toBeGreaterThanOrEqual(rest.x + rest.width);
      await more(page).click();
      await expect(mainOf(heading(page, 'First thread'))).toBeFocused();
    });
  });

  test.describe('with many threads', () => {
    test.use({
      gmValues: watches(
        ...Array.from({ length: 10 }, (_, n) => watch(n, `Thread ${n}`, FIRST.unseen))
      ),
    });

    test('a wide window has room for more than the column would', async ({ page }) => {
      // The bar is as wide as the column here
      await page.setViewportSize({ width: 790, height: 720 });
      await ready(page);
      await expect(more(page)).toBeVisible();
      const narrow = await tasks(page).count();
      await page.setViewportSize({ width: 1280, height: 720 });
      await expect.poll(() => tasks(page).count()).toBeGreaterThanOrEqual(narrow + 3);
      await page.setViewportSize({ width: 1920, height: 720 });
      await expect(tasks(page)).toHaveCount(10);
      await expect(more(page)).toHaveCount(0);
      const gear = await boxOf(page.locator(`${BAR} #globalPreferencesIndicator`));
      expect(1920 - (gear.x + gear.width)).toBeLessThanOrEqual(16);
    });
  });

  test('they follow the width of the bar', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 720 });
    await ready(page);
    await expect(more(page)).toBeVisible();
    await page.setViewportSize({ width: 790, height: 720 });
    await expect(texts(page)).toHaveText(IN_ORDER);
    await expect(more(page)).toHaveCount(0);
    await page.setViewportSize({ width: 320, height: 720 });
    await expect(more(page)).toBeVisible();
  });

  test('one with the focus that has no room anymore gives it to the one for the list', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 790, height: 720 });
    await ready(page);
    const last = tasks(page).last();
    await last.focus();
    await expect(last).toBeFocused();
    await page.setViewportSize({ width: 320, height: 720 });
    await expect(more(page)).toBeVisible();
    await expect(summary(page)).toBeFocused();
  });

  test.describe('with a long URL for its text', () => {
    test.use({ gmValues: watches({ ...FIRST, snippet: LONG_URL }) });

    test('the text is cut off and the count is not', async ({ page }) => {
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 720 });
        await ready(page);
        const button = await boxOf(tasks(page));
        const count = await boxOf(counts(page));
        expect(button.width).toBeLessThanOrEqual(180.5);
        expect(count.x + count.width).toBeLessThan(button.x + button.width);
        const isCut = await texts(page).evaluate((el) => el.scrollWidth > el.clientWidth);
        expect(isCut).toBe(true);
      }
    });
  });

  test.describe('as news comes', () => {
    test.use({
      gmValues: watches({ ...FIRST, unseen: FIRST.unseen.slice(1) }, SECOND),
      // Without the login the script doesn't look for replies itself
      settings: { ...settings, atprotoIdentifier: '', atprotoPassword: '' },
    });

    test('a button keeps its element, focus and place, and a new one comes in at the left', async ({
      page,
    }) => {
      await ready(page);
      await expect(texts(page)).toHaveText(['First thread', 'Second thread']);
      const button = task(page, 'Second thread');
      await button.focus();
      const element = await button.elementHandle();
      // Newer than all in the first thread
      const late = { ...SECOND.unseen[0], uri: `${SECOND.uri}x`, rkey: 'x', indexedAt: timeAgo(0) };
      await storeWatches(page, [
        {
          ...SECOND,
          known: [...SECOND.known, late.uri],
          unseen: [late, ...SECOND.unseen],
        },
      ]);
      await expect(countOf(page, 'Second thread')).toHaveText('3');
      await expect(texts(page)).toHaveText(['First thread', 'Second thread']);
      await expect(button).toBeFocused();

      await storeWatches(page, [MANY]);
      await expect(texts(page)).toHaveText(['Busy thread', 'First thread', 'Second thread']);
      await expect(button).toBeFocused();
      expect(await element!.evaluate((el) => el.isConnected)).toBe(true);
    });

    test('the button for the whole list gets the focus of one that goes', async ({ page }) => {
      await ready(page);
      await task(page, 'Second thread').focus();
      await storeWatches(page, [{ ...SECOND, unseen: [] }]);
      await expect(texts(page)).toHaveText(['First thread']);
      await expect(summary(page)).toBeFocused();
    });
  });

  test.describe('with nothing new', () => {
    test.use({ gmValues: {} });

    test("there are none, and the page's name shows", async ({ page }) => {
      await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
      await page.locator('nav a[href="/notifications"]').first().click();
      await expect(page.locator(`${ROW} .bsky-nav-bar-news`)).toHaveText('Notifications');
      await expect(page.locator(TASKS)).toBeHidden();
      await expect(page.locator(`${TASKS} button`)).toHaveCount(0);
    });
  });
});

test.describe('a click', () => {
  // On a wide bar, so that all four have a button
  test.use({ settings: { ...settings, hideRightSidebar: true, postWidthDesktop: 900 } });

  test('opens the list at that heading, goes to another one, and closes it on the pressed one', async ({
    page,
  }) => {
    await ready(page);
    await expect(texts(page)).toHaveText(IN_ORDER);
    const before = await stored(page);
    const focused = await page.evaluateHandle(() => document.activeElement);
    await task(page, 'Second thread').click();
    await expect(mainOf(heading(page, 'Second thread'))).toBeFocused();
    await expect(pressed(page)).toHaveText(/Second thread/);
    await expect(summary(page)).toHaveAttribute('aria-expanded', 'true');
    // The topic's posts aren't listed unasked; the new trending topics are
    await expect(rowsOf(page)).toHaveCount(7);

    await task(page, 'Kerch Bridge').click();
    await expect(mainOf(heading(page, 'Kerch Bridge'))).toBeFocused();
    await expect(row(page, 'Bridge 1.')).toBeVisible();
    await expect(rowsOf(page)).toHaveCount(9);
    await expect(pressed(page)).toHaveText(/Kerch Bridge attack/);
    await task(page, 'First thread').click();
    await expect(mainOf(heading(page, 'First thread'))).toBeFocused();
    await expect(pressed(page)).toHaveCount(1);

    // None of it read anything
    await expect(counts(page)).toHaveText(['3', '2', '2', '2']);
    await expect(panelOf(page).locator('.bsky-nav-bar-read, .bsky-nav-bar-post')).toHaveCount(0);
    expect(await stored(page)).toEqual(before);

    await task(page, 'First thread').click();
    await expect(panelOf(page)).toBeHidden();
    await expect(pressed(page)).toHaveCount(0);
    await expect(summary(page)).toHaveAttribute('aria-expanded', 'false');

    await task(page, 'Second thread').click();
    await expect(mainOf(heading(page, 'Second thread'))).toBeFocused();
    await press(page, 'Escape');
    await expect(panelOf(page)).toBeHidden();
    expect(await focused.evaluate((el) => el === document.activeElement)).toBe(true);
    await press(page, 'j');
    await expect.poll(selectedNumber(new FeedPage(page))).toBe(2);
  });

  test('on the trending button opens the trending list', async ({ page }) => {
    await ready(page);
    await task(page, 'First thread').click();
    await expect(panelOf(page)).toBeVisible();
    await task(page, TRENDING_NAMES).click();
    await expect(page).toHaveURL(/\/notifications/);
    await expect(panelOf(page)).toBeHidden();
    await expect(page.locator('[data-testid="notificationsScreen"]')).toContainText(
      'Trending topics'
    );
    await expect(task(page, TRENDING_NAMES)).toHaveCount(0);
  });

  test('on the trending button opens it also from its line in the list', async ({ page }) => {
    await ready(page);
    await task(page, 'First thread').click();
    await mainOf(heading(page, TRENDING)).focus();
    await expect(pressed(page)).toContainText(TRENDING_NAMES);
    await task(page, TRENDING_NAMES).click();
    await expect(page).toHaveURL(/\/notifications/);
  });

  test('by keyboard gives the button the focus back, or the one for the list if it is gone', async ({
    page,
  }) => {
    await ready(page);
    const url = page.url();
    await task(page, 'Second thread').focus();
    await press(page, 'Enter');
    await expect(mainOf(heading(page, 'Second thread'))).toBeFocused();
    await press(page, 'Escape');
    await expect(task(page, 'Second thread')).toBeFocused();
    await press(page, 'Space');
    await expect(mainOf(heading(page, 'Second thread'))).toBeFocused();
    for (let i = 0; i < 2; i++) await press(page, 'j');
    await expect(task(page, 'Second thread')).toHaveCount(0);
    await press(page, 'Escape');
    await expect(summary(page)).toBeFocused();
    expect(page.url()).toBe(url);
  });

  test('on a button whose thread was just cleared elsewhere opens the list at its start', async ({
    page,
  }) => {
    await ready(page);
    await storeWatches(page, [{ ...SECOND, unseen: [] }], `thread:${SECOND.postId}`);
    await expect(mainOf(heading(page, 'First thread'))).toBeFocused();
    await expect(heading(page, 'Second thread')).toHaveCount(0);
    await expect(task(page, 'Second thread')).toHaveCount(0);
    await expect(pressed(page)).toHaveText(/First thread/);
  });

  test('the arrow keys with Shift go from one to the next, and nothing is read', async ({
    page,
  }) => {
    await ready(page);
    const before = await stored(page);
    const names = await texts(page).allTextContents();
    expect(names).toHaveLength(4);
    await press(page, 'b');
    const isAt = async (name: string) => {
      await expect(pressed(page).locator('.bsky-nav-bar-task-text')).toHaveText(name);
      const title = name === TRENDING_NAMES ? TRENDING : name;
      await expect(mainOf(heading(page, title))).toBeFocused();
    };
    for (const name of names.slice(1)) {
      await press(page, 'Shift+ArrowRight');
      await isAt(name);
    }
    await press(page, 'Shift+ArrowRight');
    await isAt(names[3]);
    for (const name of [...names].reverse().slice(1)) {
      await press(page, 'Shift+ArrowLeft');
      await isAt(name);
    }
    await press(page, 'Shift+ArrowLeft');
    await isAt(names[0]);
    expect(await stored(page)).toEqual(before);
  });

  test.describe('with one new reply in the thread between two others', () => {
    // Its button is gone as soon as the reader is on its only reply
    test.use({
      gmValues: { ...ALL, ...watches(FIRST, { ...SECOND, unseen: SECOND.unseen.slice(0, 1) }) },
    });

    for (const [key, by] of [
      ['Shift+ArrowRight', 1],
      ['Shift+ArrowLeft', -1],
    ] as const) {
      test(`from one that went as it was read, ${key} goes to its neighbor`, async ({ page }) => {
        await ready(page);
        const names = await texts(page).allTextContents();
        const at = names.indexOf('Second thread');
        expect(at).toBeGreaterThan(0);
        await task(page, names[0]).click();
        await row(page, 'Second 1').click();
        await expect(task(page, 'Second thread')).toHaveCount(0);
        await press(page, key);
        await expect(pressed(page).locator('.bsky-nav-bar-task-text')).toHaveText(names[at + by]);
      });
    }
  });

  test("left and right open and close a topic, and a thread's button expands it", async ({
    page,
  }) => {
    await ready(page);
    await press(page, 'b');
    const [thread, topic] = [heading(page, 'First thread'), heading(page, 'Kerch Bridge attack')];
    await press(page, 'ArrowLeft');
    await expect(row(page, 'First')).toHaveCount(0);
    await expect(thread).toContainText('3 new replies');
    // Also with the reader elsewhere
    await task(page, 'Second thread').click();
    await expect(row(page, 'First')).toHaveCount(0);
    await task(page, 'First thread').click();
    await expect(row(page, 'First')).toHaveCount(3);
    await expect(mainOf(thread)).toBeFocused();

    await mainOf(topic).focus();
    await expect(row(page, 'Bridge')).toHaveCount(0);
    await press(page, 'ArrowLeft');
    await expect(mainOf(topic)).toBeFocused();
    await press(page, 'ArrowRight');
    await expect(row(page, 'Bridge')).toHaveCount(2);
    await expect(mainOf(topic)).toBeFocused();
    await expect(countOf(page, 'Kerch Bridge attack')).toHaveText('2');
    await press(page, 'ArrowRight');
    await expect(mainOf(row(page, 'Bridge 1'))).toBeFocused();
    await expect(countOf(page, 'Kerch Bridge attack')).toHaveText('1');
    await press(page, 'ArrowRight');
    await expect(mainOf(row(page, 'Bridge 1'))).toBeFocused();
    await press(page, 'ArrowLeft');
    await expect(mainOf(topic)).toBeFocused();
    await press(page, 'ArrowLeft');
    await expect(row(page, 'Bridge')).toHaveCount(0);
    await expect(topic).toContainText('2 posts, 1 new');
    // By key the list has the height it needs: no blank room after its last item
    const room = () =>
      panelOf(page)
        .locator('.bsky-nav-bar-list')
        .evaluate(
          (el) =>
            el.getBoundingClientRect().bottom - el.lastElementChild!.getBoundingClientRect().bottom
        );
    await expect.poll(room).toBeLessThan(5);
    // The new trending topics do the same
    await mainOf(heading(page, TRENDING)).focus();
    await press(page, 'ArrowLeft');
    await expect(row(page, 'Comet')).toHaveCount(0);
    await expect(heading(page, TRENDING)).toContainText(TRENDING_NAMES);
    await press(page, 'ArrowRight');
    await expect(row(page, 'Comet')).toHaveCount(1);
  });

  test('a bell on a heading takes the reader from its rows to the next heading', async ({
    page,
  }) => {
    await ready(page);
    await press(page, 'b');
    await row(page, 'Second 1').click();
    await expect(countOf(page, 'Second thread')).toHaveText('1');
    const bellOf = (name: string) =>
      heading(page, name).getByRole('button', { name: /watching|^Watch /i });
    // Elsewhere they stay on their row
    await bellOf('Kerch Bridge attack').click();
    await expect(task(page, 'Kerch Bridge attack')).toHaveCount(0);
    await expect(mainOf(row(page, 'Second 1'))).toBeFocused();
    await bellOf('Second thread').click();
    await expect(task(page, 'Second thread')).toHaveCount(0);
    await expect(mainOf(heading(page, TRENDING))).toBeFocused();
  });

  test('the pressed one follows the reader, and goes once all in it is read', async ({ page }) => {
    await ready(page);
    await task(page, 'First thread').click();
    await expect(pressed(page)).toHaveText(/First thread/);
    await press(page, 'j');
    await expect(countOf(page, 'First thread')).toHaveText('2');
    await expect(pressed(page)).toHaveText(/First thread/);
    await press(page, 'j');
    await press(page, 'j');
    // Its last one is being read
    await expect(texts(page)).toHaveText(IN_ORDER.slice(1));
    await expect(pressed(page)).toHaveCount(0);
    await press(page, 'j');
    await expect(mainOf(heading(page, 'Second thread'))).toBeFocused();
    await expect(pressed(page)).toHaveText(/Second thread/);
    await press(page, 'j');
    await expect(countOf(page, 'Second thread')).toHaveText('1');
    await press(page, 'k');
    await press(page, 'k');
    await expect(pressed(page)).toHaveCount(0);
    await expect(texts(page)).toHaveText(IN_ORDER.slice(1));
  });

  test('the button of what was cleared goes, and comes back with Undo', async ({ page }) => {
    await ready(page);
    await task(page, 'Second thread').click();
    await heading(page, 'Second thread')
      .getByRole('button', { name: /^Mark all/ })
      .click();
    await expect(task(page, 'Second thread')).toHaveCount(0);
    await expect(tasks(page)).toHaveCount(3);
    await page.locator('.bsky-nav-mute-toast-undo').click();
    await expect(countOf(page, 'Second thread')).toHaveText('2');
    await expect(tasks(page)).toHaveCount(4);
  });

  test.describe('with a long list', () => {
    test.use({ gmValues: watches(FIRST, SECOND, MANY) });

    test('brings the heading to the top, with what is new below it', async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 500 });
      await ready(page);
      await task(page, 'Busy thread').click();
      const list = panelOf(page).locator('.bsky-nav-bar-list');
      const gap = async () => (await boxOf(heading(page, 'Busy thread'))).y - (await boxOf(list)).y;
      await expect(mainOf(heading(page, 'Busy thread'))).toBeFocused();
      await expect.poll(gap).toBeCloseTo(0, 0);
      await expect(row(page, 'Many 1,')).toBeInViewport({ ratio: 0.9 });
    });
  });
});

test.describe('"+2"', () => {
  test('opens the list at the first thread or topic without a button', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 720 });
    await ready(page);
    const shown = await tasks(page).count();
    expect(shown).toBeLessThan(3);
    await more(page).click();
    await expect(mainOf(heading(page, IN_ORDER[shown]))).toBeFocused();
    // Again: it doesn't close the list
    await more(page).click();
    await expect(mainOf(heading(page, IN_ORDER[shown]))).toBeFocused();
    await press(page, 'Escape');
    await expect(panelOf(page)).toBeHidden();
  });
});

test.describe('on a phone', () => {
  test.use({ mobile: true });

  test('a tap opens and closes the list, without bringing up the keyboard', async ({ page }) => {
    await ready(page);
    await page.locator('#bsky-navigator-search').focus();
    await task(page, 'First thread').tap();
    await expect(mainOf(heading(page, 'First thread'))).toBeFocused();
    await expect(pressed(page)).toHaveText(/First thread/);
    await task(page, 'First thread').tap();
    await expect(panelOf(page)).toBeHidden();
    await expect(page.locator('#bsky-navigator-search')).not.toBeFocused();
  });
});

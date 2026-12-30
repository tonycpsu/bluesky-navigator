/**
 * Muting and unmuting a trending topic from the topic menu and the Watched tab, against the fake
 * Bluesky, and the message with Undo. What muting does to the posts on Home is in
 * topic-muting.spec.ts.
 *
 * The first round starts with the page and reads the trends; `ready` waits for that. The page's
 * clock goes on by itself, so a message is gone 10 seconds after it appeared.
 */

import type { Locator, Page } from '@playwright/test';
import { FAKE_NOW, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Past the next round. */
const ROUND = 11 * MINUTE;

const MUTES_KEY = 'bluesky_navigator_topic_mutes';
const TOPICS_KEY = 'bluesky_navigator_topic_watches';
const MEMORY_KEY = 'bluesky_navigator_topic_memory';

const BRIDGE = 'Kerch Bridge attack';
const BAKE_OFF = 'Bake off final';
const COMET = 'Comet watch';
const LIMIT = 'You can mute up to 20 topics. Unmute one first.';

const TRENDS = [
  { id: 'bridge', name: BRIDGE, posts: 2 },
  { id: 'bakeoff', name: BAKE_OFF, posts: 2 },
  { id: 'comet', name: COMET, posts: 2 },
];
const base = (trends: Parameters<ReturnType<typeof worldBuilder>['withTrends']>[0] = TRENDS) =>
  worldBuilder().withAccounts(4).withFeed(5).withTrends(trends);
/** The same, with "(post 2)" and "(post 4)" of the feed listed in the bridge topic. */
const onHome = () =>
  base().withEdit((world, refs) => {
    world.topicFeeds.set('bridge', [refs.feed[1], refs.feed[3]]);
  });

const OFF = { topicBadges: false, hoverToFocus: false };
const ON = { topicBadges: true, hoverToFocus: false };

test.use({ world: base(), settings: OFF, persistGm: true });

const muteOf = (topicId: string, name: string, mutedAt = FAKE_NOW) => ({
  topicId,
  name,
  description: '',
  category: '',
  mutedAt,
  updatedAt: mutedAt,
  removedAt: null,
  clearedAt: null,
  lastActiveAt: null,
});
const mutesValue = (...mutes: ReturnType<typeof muteOf>[]) =>
  JSON.stringify({
    version: 1,
    mutes: Object.fromEntries(mutes.map((mute) => [mute.topicId, mute])),
  });
/** Twenty muted topics that aren't on the trending list. */
const FULL = mutesValue(
  ...Array.from({ length: 20 }, (_, i) => muteOf(`old${i}`, `Old topic ${i}`))
);

const stored = (page: Page, key: string) =>
  page.evaluate((name) => {
    const { __fakeGm: gm } = window as unknown as {
      __fakeGm: { dump(): Record<string, string | undefined> };
    };
    return JSON.parse(gm.dump()[name] ?? 'null');
  }, key);
/** The ids of the topics muted now, as stored. */
const mutedIds = async (page: Page) =>
  Object.values<{ topicId: string; removedAt: string | null }>(
    (await stored(page, MUTES_KEY))?.mutes ?? {}
  )
    .filter(({ removedAt }) => !removedAt)
    .map(({ topicId }) => topicId)
    .sort();
const watchRecord = async (page: Page, id: string) =>
  (await stored(page, TOPICS_KEY))?.topics?.[id];

const panelOf = (page: Page) => page.locator('.bsky-nav-watched-panel');
const section = (page: Page, name: 'watched' | 'muted' | 'trending') =>
  panelOf(page).locator(`[data-topic-section="${name}"]`);
const rowOf = (page: Page, name: 'watched' | 'muted' | 'trending', id: string) =>
  section(page, name).locator(`[data-topic-id="${id}"]`);
const idsOf = (page: Page, name: 'watched' | 'muted' | 'trending') => () =>
  section(page, name)
    .locator('li[data-topic-id]')
    .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.topicId));
const bellOf = (row: Locator) => row.locator('button[aria-pressed]');
const muteButton = (row: Locator) => row.getByRole('button', { name: /^Mute / });
const unmuteButton = (row: Locator) => row.getByRole('button', { name: /^Unmute / });

const message = (page: Page) => page.locator('.bsky-nav-mute-toast');
const undoButton = (page: Page) => message(page).getByRole('button', { name: 'Undo' });

const itemOf = (page: Page, n: number) =>
  page.locator('[data-testid^="feedItem-by-"]').filter({ hasText: `(post ${n})` });
const badgeOf = (page: Page, n: number) => itemOf(page, n).locator('.bsky-nav-topic-badge');
const menuOf = (page: Page) => page.locator('.bsky-nav-topic-menu');
const menuItem = (page: Page, name: string) =>
  menuOf(page).getByRole('menuitem', { name, exact: true });

/** Wait for Home's first post to be selected, so that shortcuts work, and for the trends. */
async function ready(page: Page, trendId = 'bridge') {
  await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
  await expect
    .poll(async () => Boolean((await stored(page, MEMORY_KEY))?.ids?.[trendId]))
    .toBe(true);
}

/** Open the Watched tab from Home. */
async function openPanel(page: Page, trendId?: string) {
  await ready(page, trendId);
  await new FeedPage(page).pressKey('Alt+w');
  await expect(page).toHaveURL(/\/notifications#watched$/);
  await expect(panelOf(page)).toBeVisible();
}

/** Watch a topic by its bell, then have a round find a new post in it. */
async function watchWithNewPost(
  page: Page,
  world: ReturnType<ReturnType<typeof base>['build']>,
  text: string
) {
  await bellOf(rowOf(page, 'trending', 'bridge')).click();
  await expect.poll(async () => (await watchRecord(page, 'bridge'))?.baselined).toBe(true);
  const createdAt = new Date(await page.evaluate(() => Date.now())).toISOString();
  const uri = world.addPost({ author: 'tobias.test', createdAt, text, timeline: false });
  world.topicFeeds.get('bridge')!.unshift(uri);
  await page.clock.fastForward(ROUND);
  await expect(rowOf(page, 'watched', 'bridge')).toContainText('1 new');
}

/** Move the clock along until a post has its badge. */
async function badgeShows(page: Page, n: number) {
  await expect
    .poll(
      async () => {
        await page.clock.fastForward(SECOND);
        return badgeOf(page, n).count();
      },
      { timeout: 30_000, intervals: [200] }
    )
    .toBe(1);
}

/** Hold a key: the first press, then what the browser sends while it stays down. */
async function hold(page: Page, key: string, afterFirst = async () => {}) {
  await page.keyboard.down(key);
  await afterFirst();
  for (let i = 0; i < 4; i++) await page.keyboard.down(key);
  await page.keyboard.up(key);
}

/** Store the mutes as another tab would; this one hears of them within a minute. */
const storeMutes = (page: Page, ...mutes: ReturnType<typeof muteOf>[]) =>
  page.evaluate(
    ([key, json]) => localStorage.setItem(`__fakeGm:${key}`, JSON.stringify(json)),
    [MUTES_KEY, mutesValue(...mutes)]
  );
const pageNow = (page: Page) => page.evaluate(() => Date.now());

/** Open the menu of a post's badge. */
async function openMenu(page: Page, n: number) {
  await badgeShows(page, n);
  await badgeOf(page, n).click();
  await expect(menuOf(page)).toBeVisible();
}

test.describe('the Watched tab', () => {
  test('Mute moves a topic from Trending now to Muted topics, and Unmute back', async ({
    page,
  }) => {
    await openPanel(page);
    await expect.poll(idsOf(page, 'trending')).toEqual(['bridge', 'bakeoff', 'comet']);
    await expect(section(page, 'muted')).toHaveCount(0);

    await muteButton(rowOf(page, 'trending', 'bridge')).click();
    await expect.poll(idsOf(page, 'trending')).toEqual(['bakeoff', 'comet']);
    await expect(section(page, 'muted').getByRole('heading')).toHaveText('Muted topics');
    await expect(rowOf(page, 'muted', 'bridge')).toContainText(BRIDGE);
    await expect(rowOf(page, 'muted', 'bridge')).toContainText('0 posts muted');
    await expect(message(page)).toContainText(`Muted ${BRIDGE}`);
    expect(await mutedIds(page)).toEqual(['bridge']);

    await page.clock.fastForward(SECOND);
    await muteButton(rowOf(page, 'trending', 'comet')).click();
    // The newest first
    await expect.poll(idsOf(page, 'muted')).toEqual(['comet', 'bridge']);
    const order = panelOf(page).locator('[data-topic-section]');
    expect(
      await order.evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.topicSection))
    ).toEqual(['watched', 'muted', 'trending']);

    await unmuteButton(rowOf(page, 'muted', 'bridge')).click();
    await expect.poll(idsOf(page, 'trending')).toEqual(['bridge', 'bakeoff']);
    await unmuteButton(rowOf(page, 'muted', 'comet')).click();
    await expect(section(page, 'muted')).toHaveCount(0);
    expect(await mutedIds(page)).toEqual([]);
  });

  test('the keyboard goes on from the next topic', async ({ page }) => {
    await openPanel(page);
    await muteButton(rowOf(page, 'trending', 'bakeoff')).focus();
    await page.keyboard.press('Enter');
    await expect(muteButton(rowOf(page, 'trending', 'comet'))).toBeFocused();
    await page.keyboard.press('Enter');
    // The last one gone, the one before it
    await expect(muteButton(rowOf(page, 'trending', 'bridge'))).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(section(page, 'trending')).toContainText('Every trending topic is muted.');
    await expect(panelOf(page)).toBeFocused();

    await unmuteButton(rowOf(page, 'muted', 'comet')).focus();
    await page.keyboard.press('Enter');
    await expect.poll(idsOf(page, 'muted')).toEqual(['bridge', 'bakeoff']);
    await expect(unmuteButton(rowOf(page, 'muted', 'bakeoff'))).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(idsOf(page, 'muted')).toEqual(['bridge']);
    await expect(unmuteButton(rowOf(page, 'muted', 'bridge'))).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(section(page, 'muted')).toHaveCount(0);
    // The last one unmuted is back in the list
    await expect(muteButton(rowOf(page, 'trending', 'bridge'))).toBeFocused();
  });

  test('after the last watched topic is unwatched, the first bell has the focus', async ({
    page,
  }) => {
    await openPanel(page);
    await bellOf(rowOf(page, 'trending', 'comet')).click();
    await bellOf(rowOf(page, 'watched', 'comet')).focus();
    await page.keyboard.press('Enter');
    await expect(rowOf(page, 'watched', 'comet')).toHaveCount(0);
    await expect(bellOf(rowOf(page, 'trending', 'bridge'))).toBeFocused();
  });

  test('Undo brings back a watch with its posts, from another page too', async ({ page, fake }) => {
    await openPanel(page);
    await watchWithNewPost(page, fake.world, 'Only the watch has this one.');
    const { posts } = await watchRecord(page, 'bridge');

    await muteButton(rowOf(page, 'watched', 'bridge')).click();
    await expect(rowOf(page, 'watched', 'bridge')).toHaveCount(0);
    await expect(rowOf(page, 'muted', 'bridge')).toHaveCount(1);
    // Draws the lists anew
    await bellOf(rowOf(page, 'trending', 'comet')).click();
    await expect(rowOf(page, 'watched', 'comet')).toHaveCount(1);
    await undoButton(page).click();
    await expect(message(page)).toHaveCount(0);
    await expect(section(page, 'muted')).toHaveCount(0);
    await expect(rowOf(page, 'watched', 'bridge')).toContainText('1 new');
    expect((await watchRecord(page, 'bridge')).posts).toEqual(posts);

    await muteButton(rowOf(page, 'watched', 'bridge')).click();
    await expect(message(page)).toBeVisible();
    await page.locator("nav a[aria-label='Home']").first().click();
    await expect(page).toHaveURL('https://bsky.app/');
    await undoButton(page).click();
    await expect.poll(() => mutedIds(page)).toEqual([]);
    expect((await watchRecord(page, 'bridge')).posts).toEqual(posts);
    expect((await watchRecord(page, 'bridge')).removedAt).toBeNull();
  });

  test.describe('with 20 topics muted', () => {
    test.use({ gmValues: { [MUTES_KEY]: FULL } });

    test('a 21st is refused, with the reason by its button', async ({ page }) => {
      await openPanel(page);
      await expect(section(page, 'muted').locator('li')).toHaveCount(20);
      await bellOf(rowOf(page, 'trending', 'bridge')).click();
      for (const name of ['watched', 'trending'] as const) {
        const row = rowOf(page, name, 'bridge');
        await muteButton(row).click();
        await expect(row.getByRole('status')).toHaveText(LIMIT);
        await expect(panelOf(page).getByText(LIMIT)).toHaveCount(1);
      }
      await expect(message(page)).toHaveCount(0);
      // Still watched
      await expect(bellOf(rowOf(page, 'watched', 'bridge'))).toHaveAttribute(
        'aria-pressed',
        'true'
      );
      await unmuteButton(rowOf(page, 'muted', 'old3')).click();
      await expect(panelOf(page).getByText(LIMIT)).toHaveCount(0);
      await muteButton(rowOf(page, 'trending', 'bridge')).click();
      await expect(rowOf(page, 'muted', 'bridge')).toHaveCount(1);
    });
  });

  test.describe('with a long list', () => {
    test.use({
      world: base(Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, name: `Topic ${i}` }))),
    });

    test('holding Enter or Space on Mute or Unmute acts once', async ({ page }) => {
      await openPanel(page, 't0');
      await muteButton(rowOf(page, 'trending', 't5')).focus();
      await hold(page, 'Enter', () =>
        expect(muteButton(rowOf(page, 'trending', 't6'))).toBeFocused()
      );
      expect(await mutedIds(page)).toEqual(['t5']);
      // A new press counts
      await page.keyboard.press('Enter');
      await expect(muteButton(rowOf(page, 'trending', 't7'))).toBeFocused();
      await hold(page, 'Space');
      await expect(muteButton(rowOf(page, 'trending', 't8'))).toBeFocused();
      expect(await mutedIds(page)).toEqual(['t5', 't6', 't7']);

      await unmuteButton(rowOf(page, 'muted', 't7')).focus();
      await hold(page, 'Enter', () =>
        expect(unmuteButton(rowOf(page, 'muted', 't6'))).toBeFocused()
      );
      expect(await mutedIds(page)).toEqual(['t5', 't6']);
    });

    test('a double-click acts on the first topic only', async ({ page }) => {
      await openPanel(page, 't0');
      const doubleClick = async (button: Locator, ids: string[]) => {
        await button.scrollIntoViewIfNeeded();
        const { x, y, width, height } = (await button.boundingBox())!;
        const at = [x + width / 2, y + height / 2] as const;
        await page.mouse.click(...at);
        await expect(button).toHaveCount(0);
        // Another topic's button is there now
        const under = await page.evaluate(
          ([left, top]) => document.elementFromPoint(left, top)?.getAttribute('aria-label'),
          at
        );
        expect(under).toMatch(/^(Mute|Unmute) Topic/);
        // Only the second click; `click` with a count of 2 would send a first one again
        await page.mouse.down({ clickCount: 2 });
        await page.mouse.up({ clickCount: 2 });
        expect(await mutedIds(page)).toEqual(ids);
      };
      await doubleClick(muteButton(rowOf(page, 'trending', 't13')), ['t13']);
      await muteButton(rowOf(page, 'trending', 't12')).click();
      await muteButton(rowOf(page, 'trending', 't11')).click();
      await doubleClick(unmuteButton(rowOf(page, 'muted', 't11')), ['t12', 't13']);
    });

    test('Undo with the mouse leaves the page where it is', async ({ page }) => {
      await openPanel(page, 't0');
      await muteButton(rowOf(page, 'trending', 't2')).click();
      await expect(rowOf(page, 'muted', 't2')).toHaveCount(1);
      await page.evaluate(() => {
        (document.activeElement as HTMLElement).blur();
        window.scrollTo(0, document.body.scrollHeight);
      });
      const last = rowOf(page, 'trending', 't19');
      const top = async () => (await last.boundingBox())!.y;
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
      const before = await top();
      await undoButton(page).click();
      await expect(rowOf(page, 'trending', 't2')).toHaveCount(1);
      expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(1);
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    });

    test('the rows around a muted topic stay where they are', async ({ page }) => {
      await openPanel(page, 't0');
      const next = rowOf(page, 'trending', 't13');
      await next.scrollIntoViewIfNeeded();
      const top = async () => (await next.boundingBox())!.y;
      const before = await top();
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
      await muteButton(rowOf(page, 'trending', 't12')).click();
      await expect(rowOf(page, 'muted', 't12')).toHaveCount(1);
      await expect.poll(async () => Math.abs((await top()) - before)).toBeLessThanOrEqual(1);
    });
  });

  test.describe('with names that hold markup', () => {
    const EVIL = '"><img src=x onerror="window.wasRun=1">';
    test.use({ world: base([{ id: 'evil', name: EVIL }]) });

    test('they show as text', async ({ page }) => {
      await openPanel(page, 'evil');
      await muteButton(rowOf(page, 'trending', 'evil')).click();
      await expect(rowOf(page, 'muted', 'evil')).toContainText(EVIL);
      await expect(message(page)).toContainText(`Muted ${EVIL}`);
      await expect(page.locator('img[src="x"]')).toHaveCount(0);
      expect(await page.evaluate(() => 'wasRun' in window)).toBe(false);
    });
  });

  test.describe('375 px wide', () => {
    const LONG = 'Transcontinental infrastructure negotiations continue in Reykjavik';
    test.use({ mobile: true, world: base([{ id: 'long', name: LONG }, ...TRENDS]) });

    test('the buttons and the message fit', async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 812 });
      await ready(page, 'long');
      await page.evaluate(() =>
        document.dispatchEvent(new CustomEvent('bsky-nav-open-watched-tab'))
      );
      await expect(panelOf(page)).toBeVisible();
      // Tried again if a redraw replaces the element meanwhile
      const fits = (el: Locator) =>
        expect(async () => {
          const box = (await el.boundingBox())!;
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(375);
        }).toPass();
      await bellOf(rowOf(page, 'trending', 'long')).click();
      await fits(muteButton(rowOf(page, 'trending', 'long')));
      await fits(muteButton(rowOf(page, 'watched', 'long')));
      await muteButton(rowOf(page, 'watched', 'long')).click();
      await fits(unmuteButton(rowOf(page, 'muted', 'long')));
      await fits(message(page));
      await fits(undoButton(page));
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
      await undoButton(page).click();
      await expect(rowOf(page, 'watched', 'long')).toHaveCount(1);
    });
  });

  test.describe('with trending topics off', () => {
    test.use({
      settings: { ...OFF, trendingTopics: false },
      gmValues: { [MUTES_KEY]: mutesValue(muteOf('bridge', BRIDGE)) },
    });

    test('nothing of it shows, and the mute is kept', async ({ page }) => {
      await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
      await new FeedPage(page).pressKey('Alt+w');
      await expect(panelOf(page)).toBeVisible();
      await expect(panelOf(page)).toContainText('No watched threads.');
      await expect(panelOf(page)).not.toContainText(/mute/i);
      expect(await mutedIds(page)).toEqual(['bridge']);
    });
  });
});

test.describe('the message', () => {
  test('goes after 10 seconds, but not while hovered or focused', async ({ page }) => {
    await openPanel(page);
    await muteButton(rowOf(page, 'trending', 'bridge')).click();
    await expect(message(page)).toHaveAttribute('role', 'status');
    await expect(undoButton(page)).not.toBeFocused();
    await message(page).hover();
    await page.clock.fastForward(MINUTE);
    await expect(message(page)).toBeVisible();
    await page.mouse.move(5, 5);
    await undoButton(page).focus();
    await page.clock.fastForward(MINUTE);
    await expect(message(page)).toBeVisible();
    await undoButton(page).blur();
    await page.clock.fastForward(10 * SECOND);
    await expect(message(page)).toHaveCount(0);
    // It went without undoing anything
    expect(await mutedIds(page)).toEqual(['bridge']);
  });

  test('shows for 10 seconds when left alone', async ({ page }) => {
    await openPanel(page);
    // The clock stands still between the steps
    await page.clock.pauseAt((await pageNow(page)) + SECOND);
    await muteButton(rowOf(page, 'trending', 'bridge')).click();
    await page.clock.fastForward(8 * SECOND);
    await expect(message(page)).toBeVisible();
    await page.clock.fastForward(2 * SECOND);
    await expect(message(page)).toHaveCount(0);
  });

  test('waits on while the window is left with Undo focused', async ({ page }) => {
    await openPanel(page);
    await muteButton(rowOf(page, 'trending', 'bridge')).click();
    await expect(rowOf(page, 'muted', 'bridge')).toHaveCount(1);
    await undoButton(page).focus();
    // As a window that loses the focus does: the page keeps its focused element
    await undoButton(page).dispatchEvent('focusout');
    await page.clock.fastForward(MINUTE);
    await expect(undoButton(page)).toBeFocused();
  });

  test.describe('with changes by another tab', () => {
    test.use({ sharedGm: true });

    test('has no Undo for a topic that another tab had muted already', async ({ page }) => {
      await openPanel(page);
      await storeMutes(page, muteOf('bridge', BRIDGE));
      await muteButton(rowOf(page, 'trending', 'bridge')).click();
      await expect(message(page)).toHaveText(`Muted ${BRIDGE}`);
      await expect(undoButton(page)).toHaveCount(0);
      await expect(rowOf(page, 'muted', 'bridge')).toHaveCount(1);
    });

    test("Undo says so if another tab's change stands in its way", async ({ page }) => {
      await openPanel(page);
      await muteButton(rowOf(page, 'trending', 'bridge')).click();
      await expect(rowOf(page, 'muted', 'bridge')).toHaveCount(1);
      // Unmuted and muted again
      const nowMs = await pageNow(page);
      const at = (ms: number) => new Date(nowMs + ms).toISOString();
      await storeMutes(page, { ...muteOf('bridge', BRIDGE, at(20)), clearedAt: at(10) });
      await undoButton(page).focus();
      await page.keyboard.press('Enter');
      await expect(message(page)).toHaveText(`Couldn't undo: ${BRIDGE} was changed in another tab`);
      expect(await mutedIds(page)).toEqual(['bridge']);
      await expect(unmuteButton(rowOf(page, 'muted', 'bridge'))).toBeFocused();
    });

    test('going by itself, it hands the keyboard focus to its topic', async ({ page }) => {
      await openPanel(page);
      await muteButton(rowOf(page, 'trending', 'comet')).click();
      await expect(rowOf(page, 'muted', 'comet')).toHaveCount(1);
      await undoButton(page).focus();
      // Another tab unmutes the topic
      const at = new Date((await pageNow(page)) + 10).toISOString();
      await storeMutes(page, { ...muteOf('comet', COMET), updatedAt: at, removedAt: at });
      await page.clock.fastForward(MINUTE + SECOND);
      await expect(message(page)).toHaveCount(0);
      await expect(muteButton(rowOf(page, 'trending', 'comet'))).toBeFocused();
    });
  });

  test('holding Enter on Undo undoes, and mutes nothing', async ({ page }) => {
    await openPanel(page);
    await muteButton(rowOf(page, 'trending', 'comet')).click();
    await expect(rowOf(page, 'muted', 'comet')).toHaveCount(1);
    await undoButton(page).focus();
    await hold(page, 'Enter', () =>
      expect(muteButton(rowOf(page, 'trending', 'comet'))).toBeFocused()
    );
    expect(await mutedIds(page)).toEqual([]);
    await expect(message(page)).toHaveCount(0);
  });

  test('there is one at a time, and none for a topic no longer muted', async ({ page }) => {
    await openPanel(page);
    await muteButton(rowOf(page, 'trending', 'bridge')).click();
    await expect(message(page)).toContainText(BRIDGE);
    await muteButton(rowOf(page, 'trending', 'comet')).click();
    await expect(message(page)).toHaveCount(1);
    await expect(message(page)).toContainText(COMET);
    await unmuteButton(rowOf(page, 'muted', 'bridge')).click();
    await expect(message(page)).toContainText(COMET);
    await unmuteButton(rowOf(page, 'muted', 'comet')).click();
    await expect(message(page)).toHaveCount(0);
  });

  test('Undo by the keyboard leaves it on the topic that is back', async ({ page }) => {
    await openPanel(page);
    await muteButton(rowOf(page, 'trending', 'bakeoff')).focus();
    await page.keyboard.press('Enter');
    await expect(rowOf(page, 'muted', 'bakeoff')).toHaveCount(1);
    await expect(async () => {
      await page.keyboard.press('Tab');
      await expect(undoButton(page)).toBeFocused({ timeout: 1 });
    }).toPass({ intervals: [1] });
    await page.keyboard.press('Space');
    await expect(message(page)).toHaveCount(0);
    await expect(muteButton(rowOf(page, 'trending', 'bakeoff'))).toBeFocused();
    await expect(page).toHaveURL(/#watched$/);
  });

  test.describe('with notification toasts off', () => {
    test.use({ settings: { ...OFF, toastNotifications: false } });

    test('shows all the same', async ({ page }) => {
      await openPanel(page);
      await muteButton(rowOf(page, 'trending', 'bridge')).click();
      await expect(message(page)).toBeVisible();
      await undoButton(page).click();
      await expect(rowOf(page, 'trending', 'bridge')).toHaveCount(1);
    });
  });
});

test.describe('the topic menu', () => {
  test.use({ world: onHome(), settings: ON });

  test('Mute topic closes it and mutes, and Unmute topic ends that', async ({ page }) => {
    await openMenu(page, 2);
    await menuItem(page, 'Mute topic').click();
    await expect(menuOf(page)).toHaveCount(0);
    await expect(message(page)).toContainText(`Muted ${BRIDGE}`);
    expect(await mutedIds(page)).toEqual(['bridge']);

    // On a fresh page both posts are hidden; the count shows them, badges and all
    await page.reload();
    await expect(page.locator('.bsky-nav-muted-count')).toHaveText('2 in muted topics');
    await page.locator('.bsky-nav-muted-count').click();
    await openMenu(page, 2);
    await expect(menuItem(page, 'Watch')).toBeVisible();
    await menuItem(page, 'Unmute topic').click();
    await expect(menuOf(page)).toHaveCount(0);
    await expect(message(page)).toHaveCount(0);
    expect(await mutedIds(page)).toEqual([]);
    await expect(page.locator('.bsky-nav-muted-count')).toHaveCount(0);
  });

  test('Undo by the keyboard restores the watch and opens no post', async ({ page }) => {
    await openMenu(page, 2);
    await menuItem(page, 'Watch').click();
    await expect(menuItem(page, 'Stop watching')).toBeVisible();
    await expect(menuItem(page, 'Mute topic')).toBeVisible();
    await menuItem(page, 'Mute topic').click();
    expect((await watchRecord(page, 'bridge')).removedAt).toBeTruthy();
    await undoButton(page).focus();
    // Held a little long: the focus is no longer on Undo then
    await hold(page, 'Enter', () => expect(message(page)).toHaveCount(0));
    expect(await mutedIds(page)).toEqual([]);
    expect((await watchRecord(page, 'bridge')).removedAt).toBeNull();
    await expect(page).toHaveURL('https://bsky.app/');
    await expect(itemOf(page, 2)).toBeVisible();
  });

  const openers = {
    'its badge': async (page: Page) => {
      await badgeOf(page, 2).focus();
      await page.keyboard.press('Enter');
    },
    '#': async (page: Page) => {
      const selected = selectedNumber(new FeedPage(page));
      await expect(async () => {
        if ((await selected()) !== 2) await page.keyboard.press('j');
        expect(await selected()).toBe(2);
      }).toPass({ intervals: [100] });
      await page.keyboard.press('#');
    },
  };
  for (const [opener, open] of Object.entries(openers)) {
    test(`opened with ${opener}, a key held on Mute topic only mutes`, async ({ page }) => {
      await badgeShows(page, 2);
      for (const key of ['Enter', 'Space']) {
        await open(page);
        await expect(menuOf(page)).toBeVisible();
        await page.keyboard.press('End');
        await expect(menuItem(page, 'Mute topic')).toBeFocused();
        await hold(page, key, () => expect(menuOf(page)).toHaveCount(0));
        await expect(menuOf(page)).toHaveCount(0);
        await expect(page).toHaveURL('https://bsky.app/');
        expect(await mutedIds(page)).toEqual(['bridge']);
        await undoButton(page).click();
        await expect.poll(() => mutedIds(page)).toEqual([]);
        await expect(badgeOf(page, 2)).toBeVisible();
      }
    });
  }

  test('turning trending topics off takes the message away and keeps the mute', async ({
    page,
  }) => {
    await openMenu(page, 2);
    await menuItem(page, 'Mute topic').click();
    // As if the pointer stayed on it, so that it doesn't go by itself
    await message(page).dispatchEvent('pointerenter');
    await new FeedPage(page).pressKey('Alt+.');
    const modal = page.locator('.config-modal');
    await modal.getByRole('tab', { name: 'Topics' }).click();
    await page.clock.fastForward(MINUTE);
    await expect(message(page)).toHaveCount(1);
    await modal.locator('input[name="trendingTopics"]').setChecked(false);
    await modal.getByRole('button', { name: /Save/i }).click();
    await expect(modal).toBeHidden();
    await expect(message(page)).toHaveCount(0);
    expect(await mutedIds(page)).toEqual(['bridge']);
  });

  test.describe('with 20 topics muted', () => {
    test.use({ gmValues: { [MUTES_KEY]: FULL } });

    test('it stays open and says why not', async ({ page }) => {
      await openMenu(page, 2);
      await menuItem(page, 'Mute topic').click();
      await expect(menuOf(page).getByRole('status')).toHaveText(LIMIT);
      await expect(menuItem(page, 'Mute topic')).toBeVisible();
      await expect(message(page)).toHaveCount(0);
      expect(await mutedIds(page)).toHaveLength(20);
    });
  });

  test.describe('with another tab', () => {
    test.use({ sharedGm: true });

    test('it follows what is muted and watched there', async ({ page, fake }) => {
      await openMenu(page, 2);
      const other = await fake.openTab('/');
      await openPanel(other);
      await muteButton(rowOf(other, 'trending', 'bridge')).click();
      // A tab looks at what others stored once a minute
      await page.clock.fastForward(MINUTE + SECOND);
      await expect(menuItem(page, 'Unmute topic')).toBeVisible();
      await unmuteButton(rowOf(other, 'muted', 'bridge')).click();
      await bellOf(rowOf(other, 'trending', 'bridge')).click();
      await page.clock.fastForward(MINUTE + SECOND);
      await expect(menuItem(page, 'Mute topic')).toBeVisible();
      await expect(menuItem(page, 'Stop watching')).toBeVisible();
    });
  });
});

/**
 * The topics bar, the second line of the status bar, against the fake Bluesky
 * (src/bar/TopicTicker.js). Which topics it has, in which order, is in
 * tests/unit/tickerTopics.test.mjs.
 *
 * Most tests start from trends stored already, with alerts for new topics off. The page's clock runs
 * at normal speed, and a jump of it moves the timers but not the scrolling and rolling, which are
 * the browser's own animations.
 */

import type { Page } from '@playwright/test';
import { TRENDING_DID, timeAgo, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect, type Fake } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';
import {
  TRENDING_KEY,
  MUTES_KEY,
  ANNOUNCED_KEY,
  DISMISSED_KEY,
  TOPICS_KEY,
  trendsValue,
  mutesValue,
  trending,
  storeElsewhere,
  changeSettings,
  type Topic,
} from './topics-bar-helpers';

const BAR = '#bsky-navigator-global-statusbar';
const LINE = `${BAR} .bsky-nav-bar-topics`;
const ITEM = `${LINE} .bsky-nav-bar-topic-item:not(.bsky-nav-bar-topic-leaving)`;
const TEXT = `${ITEM} .bsky-nav-bar-topic-description`;
const POST = '[data-testid^="feedItem-by-"]';
const HOSTILE = '<img src=x onerror=alert(1)> "quoted" &amp;';
/** Longer than the line in a 1280px window, and much longer than on a phone. */
const LONG = `${'Crews reopened two lanes after the storm and more will follow. '.repeat(3)}The end.`;

const BRIDGE: Topic = { id: 'bridge', name: 'Harbor Bridge', description: LONG };
const COMET: Topic = { id: 'comet', name: 'Comet', description: 'Seen with the naked eye' };
const BAKE: Topic = { id: 'bake', name: 'Bake off', category: 'tv', isNew: true };
const RAIL: Topic = { id: 'rail', name: 'Rail strike' };

const ON = { hoverToFocus: false, topicAlerts: false, topicsBar: true, topicsBarSeconds: 2 };
const world = worldBuilder().withAccounts().withFeed(6);

test.use({ world, settings: ON, gmValues: trending(COMET, RAIL, BAKE) });

const line = (page: Page) => page.locator(LINE);
const link = (page: Page) => line(page).getByRole('link');
const nameOf = (page: Page) => page.locator(`${ITEM} .bsky-nav-bar-topic-name`);
const leaving = (page: Page) => page.locator('.bsky-nav-bar-topic-leaving');
const heightOf = async (page: Page, selector: string) =>
  (await page.locator(selector).boundingBox())!.height;
const barHeight = (page: Page) => heightOf(page, `${BAR} .bsky-nav-bar-summary`);
const frames = (page: Page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
  );

/** How far the text has scrolled, and how far its end is beyond the line, in px. */
const scrolling = (page: Page) =>
  page.evaluate((selector) => {
    const text = document.querySelector(selector)!;
    const view = text.closest('.bsky-nav-bar-topic-clip')!.getBoundingClientRect();
    const own = text.getBoundingClientRect();
    return { scrolled: view.left - own.left, beyond: own.right - view.right };
  }, TEXT);
const scrolled = async (page: Page) => (await scrolling(page)).scrolled;

/** Wait until the text is on its way, at least `px` in. */
const isScrolling = (page: Page, px = 5) =>
  expect.poll(() => scrolled(page), { intervals: [50] }).toBeGreaterThan(px);

type Frame = { ms: number; name: string; scrolled: number; beyond: number; isRolling: boolean };

/** Note in each frame what the line shows, until `stop`. */
async function record(page: Page) {
  await page.evaluate(
    ([textOf, lineOf]) => {
      const w = window as unknown as { __frames: object[]; __stop: boolean };
      w.__frames = [];
      w.__stop = false;
      const note = () => {
        const text = document.querySelector(textOf);
        if (text) {
          const view = text.closest('.bsky-nav-bar-topic-clip')!.getBoundingClientRect();
          const own = text.getBoundingClientRect();
          w.__frames.push({
            ms: Number(document.timeline.currentTime),
            name: text.closest('.bsky-nav-bar-topic-item')!.querySelector('strong')!.textContent,
            scrolled: view.left - own.left,
            beyond: own.right - view.right,
            isRolling: Boolean(document.querySelector(`${lineOf} .bsky-nav-bar-topic-leaving`)),
          });
        }
        if (!w.__stop) requestAnimationFrame(note);
      };
      note();
    },
    [TEXT, LINE] as const
  );
  return () =>
    page.evaluate(() => {
      const w = window as unknown as { __frames: Frame[]; __stop: boolean };
      w.__stop = true;
      return w.__frames;
    });
}

test.describe('as the settings come', () => {
  test.use({ settings: { hoverToFocus: false } });

  test('there is no line; the settings bring it and take it away at once', async ({ page }) => {
    await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
    await expect(line(page)).toBeHidden();
    const low = await barHeight(page);

    await page.keyboard.press('Alt+.');
    const modal = page.locator('.config-modal');
    await modal.getByRole('tab', { name: 'Topics' }).click();
    const seconds = modal.locator('input[name="topicsBarSeconds"]');
    await expect(seconds).toBeHidden();
    await modal.locator('input[name="topicsBar"]').check();
    await expect(seconds).toBeVisible();
    await expect(seconds).toHaveValue('5');
    await modal.getByRole('button', { name: /Save/i }).click();
    await expect(modal).toBeHidden();
    await expect(nameOf(page)).toHaveText('Bake off');
    expect(await barHeight(page)).toBeCloseTo(low + 27, 0);

    await changeSettings(page, { topicsBar: false });
    await expect(line(page)).toBeHidden();
    expect(await barHeight(page)).toBe(low);
    await changeSettings(page, { topicsBar: true });
    await expect(line(page)).toBeVisible();
    await changeSettings(page, { trendingTopics: false });
    await expect(line(page)).toBeHidden();
  });
});

test.describe('from the first round', () => {
  test.use({
    world: worldBuilder()
      .withAccounts()
      .withFeed(3)
      .withTrends([{ id: 'eclipse', name: 'Eclipse', category: 'science', posts: 1 }]),
    gmValues: {},
  });

  test('the trends are read with alerts for new topics off', async ({ page }) => {
    await page.clock.fastForward(60_000);
    await expect(line(page)).toBeVisible();
    await expect(nameOf(page)).toHaveText('Eclipse');
    await expect(link(page)).toHaveText(/^Eclipse\s+People are talking about Eclipse\.$/);
  });
});

test('the topics come one after the other, the new ones first, each for its seconds', async ({
  page,
}) => {
  await expect(nameOf(page)).toHaveText('Bake off');
  const stop = await record(page);
  const weight = await nameOf(page).evaluate((el) => Number(getComputedStyle(el).fontWeight));
  expect(weight).toBeGreaterThanOrEqual(700);
  await expect(link(page)).toHaveAccessibleName('Bake off new tv');
  await expect(link(page)).toHaveAttribute('href', `/profile/${TRENDING_DID}/feed/bake`);
  await expect(nameOf(page)).toHaveText('Comet');
  await expect(leaving(page)).toHaveCount(0);
  await expect(link(page)).toHaveAccessibleName('Comet Seen with the naked eye');
  await expect(nameOf(page)).toHaveText('Rail strike');
  await expect(leaving(page)).toHaveCount(0);
  await expect(link(page)).toHaveAccessibleName('Rail strike');
  await expect(nameOf(page)).toHaveText('Bake off');

  const seen = await stop();
  const comet = seen.filter(({ name }) => name === 'Comet');
  const still = comet.filter(({ isRolling }) => !isRolling);
  expect(comet.length).toBeGreaterThan(still.length);
  const shownMs = still.at(-1)!.ms - still[0].ms;
  expect(shownMs).toBeGreaterThan(1900);
  expect(shownMs).toBeLessThan(3500);
});

test.describe('with a long description', () => {
  test.use({ gmValues: trending(BRIDGE, COMET) });

  test('the topic stays past its seconds, until the end of the text has been shown', async ({
    page,
  }) => {
    test.slow();
    await expect(nameOf(page)).toHaveText('Harbor Bridge');
    const stop = await record(page);
    await expect(nameOf(page)).toHaveText('Comet', { timeout: 45_000 });
    const long = (await stop()).filter(({ name }) => name === 'Harbor Bridge');
    const last = long.at(-1)!;
    expect(Math.abs(last.beyond)).toBeLessThanOrEqual(1);
    expect(last.scrolled).toBeGreaterThan(20);
    // It never went back, and its end stood still for about 2.5 seconds
    for (const [i, { scrolled: px }] of long.entries()) {
      if (i > 0) expect(px).toBeGreaterThanOrEqual(long[i - 1].scrolled - 0.1);
    }
    const atEnd = long.filter(({ beyond }) => beyond <= 1);
    expect(last.ms - atEnd[0].ms).toBeGreaterThan(2300);
    const moving = long.filter((f) => f.scrolled > 0.5 && f.beyond > 1);
    const speed =
      (moving.at(-1)!.scrolled - moving[0].scrolled) / (moving.at(-1)!.ms - moving[0].ms);
    expect(speed * 1000).toBeGreaterThan(36);
    expect(speed * 1000).toBeLessThan(44);
  });

  test.describe('after another topic', () => {
    const longName = 'Regional elections in the north';
    const gmValues = trending(
      COMET,
      { id: 'tide', name: 'Tide', description: LONG },
      { id: 'vote', name: longName, description: LONG }
    );
    test.use({ gmValues });

    test('it stands still until its name can be read, longer for a long name', async ({ page }) => {
      test.slow();
      // Comet is shown for 2 seconds, which can be over before a slow page is looked at
      await expect(nameOf(page)).toHaveText('Tide', { timeout: 20_000 });
      const stop = await record(page);
      await storeElsewhere(page, MUTES_KEY, mutesValue(['tide'], [], 9));
      await expect(nameOf(page)).toHaveText(longName);
      await expect(leaving(page)).toHaveCount(0);
      await isScrolling(page);
      await storeElsewhere(page, MUTES_KEY, mutesValue(['vote'], ['tide'], 8));
      await expect(nameOf(page)).toHaveText('Tide');
      await expect(leaving(page)).toHaveCount(0);
      await isScrolling(page);
      const all = await stop();
      // Without Tide as it was at the start
      const seen = all.slice(all.findIndex(({ name }) => name === longName));
      const stillMs = (name: string) => {
        const still = seen.filter((f) => f.name === name && !f.isRolling && f.scrolled <= 0.5);
        return still.at(-1)!.ms - still[0].ms;
      };
      expect(stillMs('Tide')).toBeGreaterThan(2000);
      expect(stillMs('Tide')).toBeLessThan(3200);
      expect(stillMs(longName)).toBeGreaterThan(3300);
    });
  });

  test('its name stays in place while the description scrolls', async ({ page }) => {
    await expect(nameOf(page)).toHaveText('Harbor Bridge');
    await expect(leaving(page)).toHaveCount(0);
    const before = await nameOf(page).boundingBox();
    await isScrolling(page, 20);
    expect(await nameOf(page).boundingBox()).toEqual(before);
    expect(await nameOf(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  });

  test('neither its seconds nor news while it scrolls end or restart it', async ({ page }) => {
    await isScrolling(page);
    await page.clock.fastForward(60_000);
    let before = await scrolled(page);
    for (let i = 0; i < 5; i++) {
      await page.evaluate(() => document.dispatchEvent(new Event('bsky-nav-topics-changed')));
      await frames(page);
      const now = await scrolled(page);
      expect(now).toBeGreaterThan(before);
      before = now;
    }
    await expect(nameOf(page)).toHaveText('Harbor Bridge');
    await expect(leaving(page)).toHaveCount(0);
  });

  test('the mouse over it holds it where it is, and it goes on from there', async ({ page }) => {
    test.slow();
    // Before the scrolling: it comes while the mouse is there, and stays at its start
    await storeElsewhere(page, MUTES_KEY, mutesValue(['bridge'], [], 9));
    await expect(nameOf(page)).toHaveText('Comet');
    await link(page).hover();
    await storeElsewhere(page, MUTES_KEY, mutesValue(['comet'], ['bridge'], 8));
    await expect(nameOf(page)).toHaveText('Harbor Bridge');
    await storeElsewhere(page, MUTES_KEY, mutesValue([], ['comet', 'bridge'], 7));
    await page.clock.runFor(10_000);
    expect(await scrolled(page)).toBeLessThanOrEqual(0.5);
    await page.mouse.move(400, 200);
    await isScrolling(page, 20);

    await link(page).hover();
    await frames(page);
    const held = await scrolled(page);
    await page.clock.runFor(10_000);
    await page.waitForTimeout(500);
    expect(await scrolled(page)).toBeCloseTo(held, 0);
    await expect(nameOf(page)).toHaveText('Harbor Bridge');

    await page.mouse.move(400, 200);
    await frames(page);
    const { scrolled: after, beyond } = await scrolling(page);
    expect(after).toBeGreaterThanOrEqual(held - 0.5);
    expect(after).toBeLessThan(held + 60);
    expect(beyond).toBeGreaterThan(0);
    await expect(nameOf(page)).toHaveText('Comet', { timeout: 45_000 });
  });

  test('the keyboard focus and a hidden tab hold it too', async ({ page }) => {
    await isScrolling(page);
    await link(page).focus();
    await frames(page);
    const held = await scrolled(page);
    await page.waitForTimeout(400);
    expect(await scrolled(page)).toBeCloseTo(held, 0);
    await link(page).blur();
    await isScrolling(page, held + 3);

    const setHidden = (isHidden: boolean) =>
      page.evaluate((value) => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
        document.dispatchEvent(new Event('visibilitychange'));
      }, isHidden);
    await setHidden(true);
    await frames(page);
    const left = await scrolled(page);
    await page.waitForTimeout(400);
    expect(await scrolled(page)).toBeCloseTo(left, 0);
    await setHidden(false);
    await isScrolling(page, left + 3);
  });

  test('muting it brings the next at once, scrolling or held', async ({ page }) => {
    await isScrolling(page);
    await storeElsewhere(page, MUTES_KEY, mutesValue(['bridge'], [], 9));
    await expect(nameOf(page)).toHaveText('Comet', { timeout: 1500 });
    await storeElsewhere(page, MUTES_KEY, mutesValue(['bridge', 'comet'], [], 8));
    await expect(line(page)).toBeHidden();

    const stop = await record(page);
    await storeElsewhere(page, MUTES_KEY, mutesValue(['comet'], ['bridge'], 7));
    await expect(line(page)).toBeVisible();
    await expect(nameOf(page)).toHaveText('Harbor Bridge');
    await frames(page);
    const back = (await stop()).find(({ name }) => name === 'Harbor Bridge')!;
    expect(back.scrolled).toBeLessThanOrEqual(0.5);
    await isScrolling(page);
    await link(page).hover();
    await storeElsewhere(page, MUTES_KEY, mutesValue(['bridge'], ['comet'], 6));
    await expect(nameOf(page)).toHaveText('Comet', { timeout: 1500 });
    await expect(leaving(page)).toHaveCount(0);
  });

  test('a window of another width changes how far it scrolls', async ({ page }) => {
    await isScrolling(page, 20);
    const before = await scrolling(page);
    await page.setViewportSize({ width: 1100, height: 720 });
    await expect
      .poll(async () => {
        const { scrolled: px, beyond } = await scrolling(page);
        return px + beyond;
      })
      .toBeGreaterThan(before.scrolled + before.beyond + 50);
    await frames(page);
    expect(await scrolled(page)).toBeGreaterThanOrEqual(before.scrolled);

    // Now all of it fits, and there is nothing to wait for but its seconds
    await page.setViewportSize({ width: 2600, height: 720 });
    await expect.poll(() => scrolled(page)).toBeLessThanOrEqual(0.5);
    await expect(nameOf(page)).toHaveText('Comet', { timeout: 6000 });
  });

  test.describe('with reduced motion', () => {
    test.use({ settings: { ...ON, reducedMotion: 'Always' } });

    test('nothing moves, and the tooltip has all of the text', async ({ page }) => {
      await expect(nameOf(page)).toHaveText('Harbor Bridge');
      await expect(link(page)).toHaveAttribute('title', `Harbor Bridge ${LONG}`);
      const style = await page.locator(TEXT).evaluate((el) => {
        const { textOverflow } = getComputedStyle(el);
        return { textOverflow, isCut: el.scrollWidth > el.clientWidth };
      });
      expect(style).toEqual({ textOverflow: 'ellipsis', isCut: true });
      const stop = await record(page);
      await expect(nameOf(page)).toHaveText('Comet', { timeout: 6000 });
      await expect(link(page)).not.toHaveAttribute('title');
      for (const frame of await stop()) {
        expect(frame.isRolling).toBe(false);
        expect(Math.abs(frame.scrolled)).toBeLessThanOrEqual(0.5);
      }
    });
  });

  test.describe('and no other topic', () => {
    test.use({ gmValues: trending(BRIDGE) });

    test('it scrolls again from the start, without rolling', async ({ page }) => {
      test.slow();
      await isScrolling(page, 20);
      const stop = await record(page);
      await expect
        .poll(() => scrolled(page), { timeout: 45_000, intervals: [100] })
        .toBeLessThanOrEqual(0.5);
      await isScrolling(page);
      const seen = await stop();
      expect(seen.some(({ isRolling }) => isRolling)).toBe(false);
      expect(seen.some(({ beyond }) => Math.abs(beyond) <= 1)).toBe(true);
    });
  });
});

test('names and descriptions stay text', async ({ page }) => {
  await storeElsewhere(
    page,
    TRENDING_KEY,
    trendsValue([{ id: 'evil', name: HOSTILE, description: HOSTILE }])
  );
  await expect(nameOf(page)).toHaveText(HOSTILE, { timeout: 1500 });
  await expect(link(page)).toHaveText(`${HOSTILE} ${HOSTILE}`);
  await expect(line(page).locator('img')).toHaveCount(0);
});

test('the line is a link to the page, for clicks with Ctrl; others are in topics-list.spec.ts', async ({
  page,
}) => {
  await expect(nameOf(page)).toHaveText('Bake off');
  const isPrevented = await link(page).evaluate((el) => {
    let prevented = true;
    // The last to hear of it, which also keeps the browser from opening it
    window.addEventListener('click', (event) => {
      prevented = event.defaultPrevented;
      event.preventDefault();
    });
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
    return prevented;
  });
  expect(isPrevented).toBe(false);
  await expect(page.locator('#bsky-nav-topics-list')).toBeHidden();
});

const panelOf = (page: Page) => page.locator('#bsky-nav-bar-panel');
const trendNames = (page: Page) => panelOf(page).locator('.bsky-nav-bar-trend .bsky-nav-bar-name');
const summary = (page: Page) => page.locator('.bsky-nav-bar-toggle');

test.describe("with What's new", () => {
  /** Harbor Bridge matched the reader's keywords; Rail strike came with the hourly others. */
  const announced = JSON.stringify({
    version: 1,
    topics: [
      { topicId: 'rail', name: 'Rail strike', link: '', at: timeAgo(40) },
      { topicId: 'bridge', name: 'Harbor Bridge', link: '', at: timeAgo(30), isMatch: true },
    ],
  });
  test.use({
    settings: { ...ON, topicAlerts: true, topicsBarSeconds: 60 },
    gmValues: { ...trending(RAIL, BRIDGE, COMET), [ANNOUNCED_KEY]: announced },
  });

  test('a match is listed, and another new topic only once the topics bar is off', async ({
    page,
  }) => {
    await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
    await expect(nameOf(page)).toHaveText('Rail strike');
    await expect(summary(page)).toContainText('1 new');
    await expect(summary(page)).toContainText('Harbor Bridge');
    await expect(summary(page)).not.toContainText('Rail strike');
    await page.keyboard.press('b');
    await expect(panelOf(page)).toContainText('1 new trending topic');
    await expect(trendNames(page)).toHaveText(['Harbor Bridge']);
    await page.keyboard.press('b');
    await expect(panelOf(page)).toBeHidden();

    await changeSettings(page, { topicsBar: false });
    await expect(summary(page)).toContainText('2 new trending topics');
    await page.keyboard.press('b');
    await expect(trendNames(page)).toHaveText(['Harbor Bridge', 'Rail strike']);
  });

  test('"Mark all" and closing the list leave the topics it does not list', async ({ page }) => {
    await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
    await page.keyboard.press('b');
    await panelOf(page).locator('[data-bar-action="clear-all"]').click();
    await expect(trendNames(page)).toHaveCount(0);
    await expect(summary(page)).not.toContainText('new');
    await page.clock.runFor(15_000);
    await expect(page.locator('.bsky-nav-mute-toast')).toHaveCount(0);
    await page.keyboard.press('b');
    await expect(panelOf(page)).toBeHidden();
    await changeSettings(page, { topicsBar: false });
    await expect(summary(page)).toContainText('Rail strike');
    await expect(summary(page)).not.toContainText('Harbor Bridge');
  });

  test('a topic watched in the line keeps its row in the open list until that closes', async ({
    page,
  }) => {
    await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
    await page.keyboard.press('b');
    await expect(trendNames(page)).toHaveText(['Harbor Bridge']);
    await storeElsewhere(page, MUTES_KEY, mutesValue(['rail']));
    await expect(nameOf(page)).toHaveText('Harbor Bridge');
    await watchOf(page).click();
    await expect(watchOf(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(panelOf(page).locator('.bsky-nav-bar-trend')).toHaveClass(/bsky-nav-bar-read/);
    await summary(page).click();
    await expect(panelOf(page)).toBeHidden();
    await summary(page).click();
    await expect(panelOf(page)).toBeVisible();
    await expect(trendNames(page)).toHaveCount(0);
  });
});

const watchOf = (page: Page) => line(page).getByRole('button', { name: /^Watch / });
const muteOf = (page: Page) => line(page).getByRole('button', { name: /^Mute topic: / });
const dismissOf = (page: Page) => line(page).getByRole('button', { name: /^Dismiss: / });
const undo = (page: Page) => page.locator('.bsky-nav-mute-toast-undo');
const message = (page: Page) => page.locator('.bsky-nav-mute-toast-message');
const opacityOf = (page: Page, button: 'watch' | 'mute' | 'remove') =>
  page.locator(`${LINE} .bsky-nav-bar-${button}`).evaluate((el) => getComputedStyle(el).opacity);

test.describe('the buttons in the line', () => {
  test.use({
    settings: { ...ON, topicsBarSeconds: 60 },
    gmValues: trending(COMET, RAIL, BRIDGE),
  });

  const liveIds = async (fake: Fake, key: string, part: 'topics' | 'mutes') => {
    const records = JSON.parse(((await fake.gm())[key] as string | undefined) ?? '{}')[part] ?? {};
    return Object.values(records as Record<string, { topicId: string; removedAt: string | null }>)
      .filter(({ removedAt }) => !removedAt)
      .map(({ topicId }) => topicId)
      .sort();
  };
  const mutedIds = (fake: Fake) => liveIds(fake, MUTES_KEY, 'mutes');
  const watchedIds = (fake: Fake) => liveIds(fake, TOPICS_KEY, 'topics');

  test('they come with the mouse, and nothing moves by that', async ({ page }) => {
    await expect(nameOf(page)).toHaveText('Comet');
    const places = () =>
      page.evaluate(
        (selector) =>
          [...document.querySelectorAll(`${selector}, ${selector} *`)].map((el) => {
            const { x, y, width, height } = el.getBoundingClientRect();
            return [x, y, width, height].join();
          }),
        LINE
      );
    await page.mouse.move(400, 200);
    expect(await opacityOf(page, 'watch')).toBe('0');
    expect(await opacityOf(page, 'mute')).toBe('0');
    expect(await opacityOf(page, 'remove')).toBe('0');
    const before = await places();
    await link(page).hover();
    expect(await opacityOf(page, 'watch')).toBe('1');
    expect(await opacityOf(page, 'mute')).toBe('1');
    expect(await opacityOf(page, 'remove')).toBe('1');
    expect(await places()).toEqual(before);
  });

  test('the bell watches the topic, which stays, and stops that', async ({ page, fake }) => {
    await expect(watchOf(page)).toHaveAccessibleName('Watch Comet');
    await expect(watchOf(page)).toHaveAttribute('aria-pressed', 'false');
    await watchOf(page).click();
    await expect(watchOf(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(nameOf(page)).toHaveText('Comet');
    await expect.poll(() => watchedIds(fake)).toEqual(['comet']);
    // It always shows then
    await page.mouse.move(400, 200);
    expect(await opacityOf(page, 'watch')).toBe('1');
    expect(await opacityOf(page, 'mute')).toBe('0');
    await expect(watchOf(page)).not.toBeFocused();
    await watchOf(page).click();
    await expect(watchOf(page)).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => watchedIds(fake)).toEqual([]);
  });

  test('Mute brings the next topic at once, and Undo the muted one back', async ({
    page,
    fake,
  }) => {
    await expect(nameOf(page)).toHaveText('Comet');
    await muteOf(page).click();
    await expect(nameOf(page)).toHaveText('Rail strike', { timeout: 1500 });
    await expect(muteOf(page)).toHaveAccessibleName('Mute topic: Rail strike');
    await expect(message(page)).toHaveText('Muted Comet');
    await expect.poll(() => mutedIds(fake)).toEqual(['comet']);
    await undo(page).click();
    await expect.poll(() => mutedIds(fake)).toEqual([]);
    await expect(nameOf(page)).toHaveText('Rail strike');
  });

  test('a double click mutes only one; a later click the next', async ({ page, fake }) => {
    await expect(nameOf(page)).toHaveText('Comet');
    await muteOf(page).dblclick();
    await expect(nameOf(page)).toHaveText('Rail strike');
    await frames(page);
    expect(await mutedIds(fake)).toEqual(['comet']);
    await page.waitForTimeout(700);
    await muteOf(page).click();
    await expect(nameOf(page)).toHaveText('Harbor Bridge');
    await expect.poll(() => mutedIds(fake)).toEqual(['comet', 'rail']);
  });

  test('× dismisses the topic, and the next comes at once; a double click or a held key only one', async ({
    page,
    fake,
  }) => {
    const dismissedIds = async () =>
      JSON.parse((await fake.gm())[DISMISSED_KEY] as string).topics.map(
        ({ topicId }: { topicId: string }) => topicId
      );
    await expect(nameOf(page)).toHaveText('Comet');
    await expect(dismissOf(page)).toHaveAccessibleName('Dismiss: Comet');
    await expect(dismissOf(page)).toHaveAttribute('title', 'Dismiss');
    await dismissOf(page).dblclick();
    await expect(nameOf(page)).toHaveText('Rail strike');
    await frames(page);
    expect(await dismissedIds()).toEqual(['comet']);
    expect(await mutedIds(fake)).toEqual([]);
    await expect(message(page)).toHaveCount(0);

    await muteOf(page).focus();
    await page.keyboard.press('Tab');
    await expect(dismissOf(page)).toBeFocused();
    await page.keyboard.down('Enter');
    for (let i = 0; i < 3; i++) await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect(nameOf(page)).toHaveText('Harbor Bridge');
    await expect(dismissOf(page)).toBeFocused();
    expect(await dismissedIds()).toEqual(['comet', 'rail']);
    await page.keyboard.press('Enter');
    await expect(line(page)).toBeHidden();
    await expect(summary(page)).toBeFocused();
  });

  test('two quick taps, which count as one click each, mute only one', async ({ page, fake }) => {
    await expect(nameOf(page)).toHaveText('Comet');
    await muteOf(page).evaluate((el) => {
      for (let i = 0; i < 2; i++) {
        const options = { bubbles: true, pointerType: 'touch' };
        el.dispatchEvent(new PointerEvent('pointerdown', options));
        el.dispatchEvent(new PointerEvent('pointerup', options));
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
      }
    });
    await expect(nameOf(page)).toHaveText('Rail strike');
    expect(await mutedIds(fake)).toEqual(['comet']);
  });

  test('a press is for the topic it began on', async ({ page, fake }) => {
    await expect(nameOf(page)).toHaveText('Comet');
    const dispatch = (type: string) =>
      muteOf(page).evaluate((el, name) => {
        const isClick = name === 'click';
        const Kind = isClick ? MouseEvent : PointerEvent;
        const options = isClick ? { detail: 1 } : { pointerType: 'touch' };
        el.dispatchEvent(new Kind(name, { bubbles: true, ...options }));
      }, type);
    await dispatch('pointerdown');
    // Its time is over meanwhile
    await page.clock.runFor(70_000);
    await expect(nameOf(page)).toHaveText('Comet');
    // It stops trending under the finger
    await storeElsewhere(page, TRENDING_KEY, trendsValue([RAIL, BRIDGE]));
    await expect(nameOf(page)).toHaveText('Rail strike');
    await dispatch('click');
    await expect.poll(() => mutedIds(fake)).toEqual(['comet']);
    await expect(nameOf(page)).toHaveText('Rail strike');
  });

  test('a press during a roll is for the topic that comes', async ({ page, fake }) => {
    await expect(nameOf(page)).toHaveText('Comet');
    await page.evaluate((selector) => {
      const observer = new MutationObserver(() => {
        if (!document.querySelector(`${selector} .bsky-nav-bar-topic-leaving`)) return;
        observer.disconnect();
        document
          .querySelector(`${selector} .bsky-nav-bar-mute`)!
          .dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
      });
      observer.observe(document.querySelector(selector)!, { childList: true, subtree: true });
    }, LINE);
    await page.clock.fastForward(61_000);
    await expect.poll(() => mutedIds(fake)).toEqual(['rail']);
    await expect(nameOf(page)).toHaveText('Harbor Bridge');
    await expect(leaving(page)).toHaveCount(0);
  });

  test('Tab goes link, bell, mute; the focus holds the topic and stays after a mute', async ({
    page,
    fake,
  }) => {
    await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
    await link(page).focus();
    await page.keyboard.press('Tab');
    await expect(watchOf(page)).toBeFocused();
    expect(await opacityOf(page, 'mute')).toBe('1');
    await page.clock.runFor(70_000);
    await expect(nameOf(page)).toHaveText('Comet');
    await page.keyboard.press('Enter');
    await expect(watchOf(page)).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Tab');
    await expect(muteOf(page)).toBeFocused();

    // Held down, a key presses once
    await page.keyboard.down('Enter');
    await expect(nameOf(page)).toHaveText('Rail strike');
    for (let i = 0; i < 3; i++) await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await frames(page);
    expect(await mutedIds(fake)).toEqual(['comet']);
    await expect(muteOf(page)).toBeFocused();
    await page.clock.runFor(70_000);
    await expect(nameOf(page)).toHaveText('Rail strike');
    await page.keyboard.press('Space');
    await expect(nameOf(page)).toHaveText('Harbor Bridge');

    // With the last one the line goes, and the focus to the bar's own button
    await page.keyboard.press('Enter');
    await expect(line(page)).toBeHidden();
    await expect(summary(page)).toBeFocused();
    await undo(page).focus();
    await page.keyboard.press('Enter');
    await expect(nameOf(page)).toHaveText('Harbor Bridge');
    await expect(muteOf(page)).toBeFocused();
  });

  test.describe('at the limit', () => {
    test.use({
      gmValues: {
        ...trending(COMET, RAIL),
        [MUTES_KEY]: JSON.stringify(mutesValue(Array.from({ length: 20 }, (_, i) => `m${i}`))),
      },
    });

    test('a mute is refused with the reason, and the topic stays', async ({ page }) => {
      await expect(nameOf(page)).toHaveText('Comet');
      await muteOf(page).click();
      await expect(page.getByText('You can mute up to 20 topics. Unmute one first.')).toBeVisible();
      await expect(nameOf(page)).toHaveText('Comet');
    });
  });

  test.describe('on a phone', () => {
    test.use({ mobile: true });

    test('both always show, 40px to tap', async ({ page, fake }) => {
      await expect(nameOf(page)).toHaveText('Comet');
      for (const button of [watchOf(page), muteOf(page)]) {
        const box = (await button.boundingBox())!;
        expect([box.width, box.height]).toEqual([40, 40]);
        expect(box.x + box.width).toBeLessThanOrEqual(390);
      }
      expect(await opacityOf(page, 'watch')).toBe('1');
      expect(await opacityOf(page, 'mute')).toBe('1');
      // × is in the list
      await expect(page.locator(`${LINE} .bsky-nav-bar-remove`)).toBeHidden();
      await muteOf(page).tap();
      await expect(nameOf(page)).toHaveText('Rail strike');
      expect(await mutedIds(fake)).toEqual(['comet']);
    });
  });
});

for (const mobile of [false, true]) {
  test.describe(mobile ? 'on a phone' : 'on a desktop', () => {
    test.use({ mobile, settings: { ...ON, fitPostsToScreen: true } });

    test('the line counts in the room for posts and at the end of the page', async ({ page }) => {
      await expect(line(page)).toBeVisible();
      expect(await heightOf(page, LINE)).toBeCloseTo(mobile ? 41 : 27, 0);
      const fitHeight = () =>
        page.evaluate(() =>
          parseFloat(document.documentElement.style.getPropertyValue('--bsky-nav-fit-height'))
        );
      const overlap = () =>
        page.evaluate(
          ([bar, post]) => {
            window.scrollTo(0, document.documentElement.scrollHeight);
            const bottoms = [...document.querySelectorAll<HTMLElement>(post)]
              .filter((el) => el.offsetParent)
              .map((el) => el.getBoundingClientRect().bottom);
            return Math.max(...bottoms) - document.querySelector(bar)!.getBoundingClientRect().top;
          },
          [BAR, POST] as const
        );
      await expect.poll(overlap).toBeLessThanOrEqual(0);
      await expect
        .poll(() =>
          page.evaluate(() =>
            parseFloat(document.documentElement.style.getPropertyValue('--bsky-nav-page-end'))
          )
        )
        .toBeCloseTo(await barHeight(page), 0);

      await expect.poll(fitHeight).toBeGreaterThan(0);
      const withLine = await fitHeight();
      const lineHeight = await heightOf(page, LINE);
      await storeElsewhere(page, MUTES_KEY, mutesValue(['comet', 'rail', 'bake']));
      await expect(line(page)).toBeHidden();
      await expect.poll(async () => (await fitHeight()) - withLine).toBeCloseTo(lineHeight, 0);
    });
  });
}

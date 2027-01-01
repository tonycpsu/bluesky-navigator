/**
 * The topics bar in the toolbar at the top of the page, against the fake Bluesky
 * (src/bar/TopicsBarPlace.js). What the line and its list do is in topics-bar.spec.ts and
 * topics-list.spec.ts, which have them in the status bar.
 */

import type { Locator, Page } from '@playwright/test';
import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';
import { changeSettings, trending, type Topic } from './topics-bar-helpers';

const TOOLBAR = '#bsky-navigator-toolbar';
const BAR = '#bsky-navigator-global-statusbar';
const SUMMARY = `${BAR} .bsky-nav-bar-summary`;
const LINE = '.bsky-nav-bar-topics';
const MAP = '.feed-map-wrapper';
const TOP = 'Top toolbar';
const BOTTOM = 'Bottom status bar';

const LONG = `${'Crews reopened two lanes after the storm and more will follow. '.repeat(3)}The end.`;
const BRIDGE: Topic = { id: 'bridge', name: 'Harbor Bridge', description: LONG };
const COMET: Topic = { id: 'comet', name: 'Comet', description: 'Seen with the naked eye' };
const RAIL: Topic = { id: 'rail', name: 'Rail strike', category: 'politics' };
const MANY: Topic[] = Array.from({ length: 25 }, (_, i) => ({ id: `t${i}`, name: `Topic ${i}` }));

const ON = {
  hoverToFocus: false,
  topicsBar: true,
  topicsBarPosition: TOP,
  topicsBarSeconds: 60,
  feedMapPosition: TOP,
};
const world = worldBuilder().withAccounts().withFeed(12).withReplies(0, 2);
const [, , AUTHOR, , RKEY] = world.refs().feed[0].split('/');

test.use({ world, settings: ON, gmValues: trending(COMET, RAIL), persistGm: true });

const line = (page: Page) => page.locator(LINE);
const link = (page: Page) => line(page).getByRole('link');
const nameOf = (page: Page) =>
  page.locator(
    `${LINE} .bsky-nav-bar-topic-item:not(.bsky-nav-bar-topic-leaving) .bsky-nav-bar-topic-name`
  );
const list = (page: Page) => page.locator('#bsky-nav-topics-list');
const rows = (page: Page) => list(page).locator('.bsky-nav-bar-trend');
const news = (page: Page) => page.locator('#bsky-nav-bar-panel');
const press = (page: Page, key: string) => page.keyboard.press(key);
const boxOf = async (locator: Locator) => (await locator.boundingBox())!;
const ready = (page: Page) => expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
const frames = (page: Page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
  );

/** Wait until the one line is in the toolbar, as the last thing in it, or in the status bar. */
async function expectAt(page: Page, place: 'top' | 'bottom') {
  await expect(page.locator(`${place === 'top' ? TOOLBAR : SUMMARY} ${LINE}`)).toBeVisible();
  await expect(line(page)).toHaveCount(1);
  const gap = async () => {
    const parent = await boxOf(page.locator(place === 'top' ? TOOLBAR : SUMMARY));
    const own = await boxOf(line(page));
    return Math.abs(parent.y + parent.height - own.y - own.height);
  };
  await expect.poll(gap).toBeLessThanOrEqual(1.5);
}

/** Go to a page through bsky.app's own navigation, without a page load. */
async function follow(page: Page, href: string) {
  await page.locator(`nav a[href="${href}"]`).filter({ visible: true }).first().click();
  await expect(page).toHaveURL(`https://bsky.app${href}`);
}

/** How far the text has scrolled. */
const scrolled = (page: Page) =>
  page.evaluate((selector) => {
    const clip = document.querySelector(`${selector} .bsky-nav-bar-topic-clip`)!;
    return clip.getBoundingClientRect().left - clip.firstElementChild!.getBoundingClientRect().left;
  }, LINE);

test('it is below the feed map in the toolbar, as wide as that, and sticks to the top', async ({
  page,
}) => {
  await ready(page);
  await expectAt(page, 'top');
  const map = await boxOf(page.locator(`${TOOLBAR} ${MAP}`));
  const own = await boxOf(line(page));
  expect(own.y).toBeGreaterThanOrEqual(map.y + map.height - 1.5);
  expect(own.width).toBeCloseTo((await boxOf(page.locator(TOOLBAR))).width, 0);
  await page.evaluate(() => window.scrollTo(0, 800));
  await expect.poll(async () => (await boxOf(page.locator(TOOLBAR))).y).toBeCloseTo(0, 0);
  await expectAt(page, 'top');
  // Nothing of it is left in the status bar
  const row = await boxOf(page.locator(`${BAR} .bsky-nav-bar-row`));
  expect((await boxOf(page.locator(SUMMARY))).height).toBeCloseTo(row.height + 1, 0);
});

for (const feedMapPosition of [BOTTOM, 'Hidden']) {
  test.describe(`with the feed map set to ${feedMapPosition}`, () => {
    test.use({ settings: { ...ON, feedMapPosition } });

    test('it is below the row of the toolbar', async ({ page }) => {
      await ready(page);
      await expectAt(page, 'top');
      await expect(page.locator(`${TOOLBAR} ${MAP}`)).toHaveCount(0);
      const row = await boxOf(page.locator(`${TOOLBAR} .toolbar-row`));
      expect((await boxOf(line(page))).y).toBeCloseTo(row.y + row.height, 0);
    });
  });
}

test('the feed map changes places in the settings, and the line stays below all', async ({
  page,
}) => {
  await ready(page);
  await expectAt(page, 'top');
  await press(page, 'Alt+.');
  const modal = page.locator('.config-modal');
  await modal.getByText('Feed Map', { exact: true }).first().click();
  const position = modal.locator('[name="feedMapPosition"]');
  for (const place of [BOTTOM, TOP, 'Hidden', TOP]) {
    await position.selectOption(place);
    await expect(page.locator(`${TOOLBAR} ${MAP}`)).toHaveCount(place === TOP ? 1 : 0);
    await expectAt(page, 'top');
    expect(await page.locator(TOOLBAR).evaluate((el) => el.lastElementChild!.className)).toBe(
      'bsky-nav-topics-place'
    );
  }
});

test('the setting moves it at once, with the topic shown, and closes the list', async ({
  page,
}) => {
  await ready(page);
  await page.clock.fastForward(61_000);
  await expect(nameOf(page)).toHaveText('Rail strike');
  await expectAt(page, 'top');
  await changeSettings(page, { topicsBarPosition: BOTTOM });
  await expectAt(page, 'bottom');
  await expect(nameOf(page)).toHaveText('Rail strike');
  await press(page, 't');
  const up = await boxOf(list(page));
  expect(up.y + up.height).toBeCloseTo((await boxOf(page.locator(BAR))).y, 0);
  await press(page, 't');
  await changeSettings(page, { topicsBarPosition: TOP });
  await expectAt(page, 'top');
  await expect(nameOf(page)).toHaveText('Rail strike');
  await changeSettings(page, { topicsBar: false });
  await expect(line(page)).toBeHidden();
});

test('is in the toolbar of the saved posts, also coming from Home and going back', async ({
  page,
}) => {
  await ready(page);
  await expectAt(page, 'top');
  await page.locator('nav a[href="/saved"]').first().click();
  await expect(page).toHaveURL(/\/saved$/);
  await expectAt(page, 'top');
  await press(page, 't');
  await expect(rows(page)).toHaveCount(2);
  await press(page, 'Escape');
  await expect(list(page)).toBeHidden();
  await page.goBack();
  await ready(page);
  await expectAt(page, 'top');
});

test('pages with a toolbar have it there, the others in the status bar', async ({ page }) => {
  await ready(page);
  await expectAt(page, 'top');
  await follow(page, '/notifications');
  await expectAt(page, 'bottom');
  await press(page, 't');
  await expect(list(page)).toBeVisible();
  const box = await boxOf(list(page));
  expect(box.y + box.height).toBeCloseTo((await boxOf(page.locator(BAR))).y, 0);
  // It goes with the page
  await follow(page, '/');
  await expectAt(page, 'top');
  await expect(list(page)).toBeHidden();

  await ready(page);
  // Enter would press Bluesky's Home link, which has the focus now
  await press(page, 'o');
  await expect(page).toHaveURL(new RegExp(`/post/${RKEY}$`));
  await expectAt(page, 'bottom');
  await page.goBack();
  await expectAt(page, 'top');
  await page.locator('nav a[aria-label="Profile"]').first().click();
  await expect(page).toHaveURL(/\/profile\/[^/]+$/);
  await expect(page.locator(TOOLBAR)).toBeVisible();
  await expectAt(page, 'top');
  await expect(nameOf(page)).toHaveText('Comet');
});

test('it survives a window as narrow as a phone, and wide again', async ({ page }) => {
  await ready(page);
  for (const width of [390, 1280, 390, 1280]) {
    await page.setViewportSize({ width, height: 720 });
    await expect(page.locator(TOOLBAR)).toHaveCount(1);
    await expectAt(page, 'top');
  }
  // Home tries a last time to place its toolbar 10 seconds after it opened
  await page.clock.runFor(11_000);
  await expectAt(page, 'top');
});

test('it is never away or doubled for a frame as the toolbar is made again', async ({ page }) => {
  await ready(page);
  await expectAt(page, 'top');
  const counts = await page.evaluate(
    async ([toolbar, selector]) => {
      const seen = new Set<number>();
      const note = () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => {
            const lines = [...document.querySelectorAll(selector)];
            seen.add(lines.filter((el) => el.getClientRects().length > 0).length);
            done();
          })
        );
      for (let i = 0; i < 3; i++) {
        document.querySelector(toolbar)!.remove();
        for (let n = 0; n < 15; n++) await note();
      }
      return [...seen];
    },
    [TOOLBAR, LINE] as const
  );
  expect(counts).toEqual([1]);
  await expectAt(page, 'top');
});

test.describe('with a long description', () => {
  test.use({ gmValues: trending(BRIDGE, COMET), settings: { ...ON, topicsBarSeconds: 2 } });

  test('it goes on after a move, also if the mouse or the focus was on it', async ({ page }) => {
    test.slow();
    await ready(page);
    const isScrolling = () =>
      expect.poll(() => scrolled(page), { intervals: [50] }).toBeGreaterThan(5);
    await isScrolling();
    const remove = () => page.evaluate((id) => document.querySelector(id)!.remove(), TOOLBAR);
    const isMoving = async () => {
      await frames(page);
      const from = await scrolled(page);
      await expect.poll(() => scrolled(page), { intervals: [50] }).toBeGreaterThan(from + 3);
    };
    await remove();
    await expectAt(page, 'top');
    await expect(nameOf(page)).toHaveText('Harbor Bridge');
    await isMoving();

    // The mouse is where the line was, and then over nothing of it
    await link(page).hover();
    await page.evaluate((id) => {
      const toolbar = document.querySelector<HTMLElement>(id)!;
      toolbar.remove();
    }, TOOLBAR);
    await page.mouse.move(400, 500);
    await expectAt(page, 'top');
    await isMoving();
    await link(page).focus();
    await remove();
    await expectAt(page, 'top');
    await expect(link(page)).not.toBeFocused();
    await isMoving();

    // And it still waits for the mouse
    await link(page).hover();
    await frames(page);
    const held = await scrolled(page);
    await page.waitForTimeout(500);
    expect(await scrolled(page)).toBeCloseTo(held, 0);
    await page.mouse.move(400, 500);
    await expect(nameOf(page)).toHaveText('Comet', { timeout: 45_000 });
  });
});

test.describe('its list', () => {
  test.use({ gmValues: trending(COMET, RAIL, ...MANY) });

  /** What is on top in the middle of a row. */
  const isOnTop = (row: Locator) =>
    row.evaluate((el) => {
      const { left, top, width, height } = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(left + width / 2, top + height / 2));
    });

  test('opens downward over the feed, above the status bar, with its keys', async ({ page }) => {
    await ready(page);
    await expectAt(page, 'top');
    const pageEnd = () =>
      page.evaluate(() =>
        document.documentElement.style.getPropertyValue('--bsky-nav-bar-panel-height')
      );
    const before = await pageEnd();
    await link(page).click();
    await expect(rows(page)).toHaveCount(27);
    const own = await boxOf(line(page));
    const box = await boxOf(list(page));
    expect(box.y).toBeCloseTo(own.y + own.height, 0);
    expect(box.width).toBeCloseTo(own.width, 0);
    expect(box.y + box.height).toBeLessThanOrEqual((await boxOf(page.locator(BAR))).y + 1);
    expect(box.height).toBeGreaterThan(300);
    expect(parseFloat((await pageEnd()) || '0')).toBe(parseFloat(before || '0'));
    for (const i of [0, 3, 8]) expect(await isOnTop(rows(page).nth(i))).toBe(true);
    await expect(rows(page).first().locator('[data-bar-focus]')).toBeFocused();
    await press(page, 'End');
    await expect(rows(page).last()).toBeInViewport({ ratio: 1 });
    expect(await isOnTop(rows(page).last())).toBe(true);
    await press(page, 'Home');
    const { y } = await boxOf(rows(page).first());
    await press(page, 'x');
    await expect(rows(page)).toHaveCount(26);
    await expect(rows(page).first()).toContainText('Rail strike');
    await expect(rows(page).first().locator('[data-bar-focus]')).toBeFocused();
    expect((await boxOf(rows(page).first())).y).toBeCloseTo(y, 0);
    expect(await selectedNumber(new FeedPage(page))()).toBe(1);
    await press(page, 'Escape');
    await expect(list(page)).toBeHidden();
  });

  test("What's new closes it, and the other way round", async ({ page }) => {
    await ready(page);
    await press(page, 't');
    await expect(list(page)).toBeVisible();
    await press(page, 'b');
    await expect(news(page)).toBeVisible();
    await expect(list(page)).toBeHidden();
    await press(page, 't');
    await expect(list(page)).toBeVisible();
    await expect(news(page)).toBeHidden();
  });

  test('closes if the toolbar goes, and a lower window makes it lower', async ({ page }) => {
    await ready(page);
    await press(page, 't');
    await page.setViewportSize({ width: 1280, height: 500 });
    await expect
      .poll(async () => {
        const box = await boxOf(list(page));
        return box.y + box.height - (await boxOf(page.locator(BAR))).y;
      })
      .toBeLessThanOrEqual(1);
    await page.evaluate((id) => document.querySelector(id)!.remove(), TOOLBAR);
    await expect(list(page)).toBeHidden();
    await expectAt(page, 'top');
    await press(page, 't');
    await expect(list(page)).toBeVisible();
  });

  test('has room on a profile, whose toolbar is below the header', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 480 });
    await ready(page);
    await page.locator('nav a[aria-label="Profile"]').first().click();
    await expect(page.locator(TOOLBAR)).toBeVisible();
    await expectAt(page, 'top');
    await press(page, 't');
    await expect(list(page)).toBeVisible();
    await expect.poll(async () => (await boxOf(list(page))).height).toBeGreaterThan(150);
    const box = await boxOf(list(page));
    expect(box.y + box.height).toBeLessThanOrEqual((await boxOf(page.locator(BAR))).y + 1);
  });

  test.describe('with the fixed sidecar on', () => {
    test.use({ settings: { ...ON, showReplySidecar: true, fixedSidecar: 'Fixed' } });

    test('is not covered by it where there is no room beside the feed', async ({ page }) => {
      await page.setViewportSize({ width: 900, height: 720 });
      await ready(page);
      const sidecar = page.locator('#fixed-sidecar-panel');
      await expect(sidecar).toHaveClass(/visible/);
      await press(page, 't');
      await expect(list(page)).toBeVisible();
      await expect
        .poll(() =>
          rows(page)
            .nth(4)
            .evaluate((el) => {
              const { right, top, height } = el.getBoundingClientRect();
              return el.contains(document.elementFromPoint(right - 12, top + height / 2));
            })
        )
        .toBe(true);
      await press(page, 't');
      await expect(sidecar).not.toHaveClass(/no-room/);
    });
  });
});

test.describe('the room for posts', () => {
  test.use({ settings: { ...ON, fitPostsToScreen: true } });

  test('the line counts as part of the toolbar', async ({ page }) => {
    await ready(page);
    await expectAt(page, 'top');
    const fitHeight = () =>
      page.evaluate(() =>
        parseFloat(document.documentElement.style.getPropertyValue('--bsky-nav-fit-height'))
      );
    const withLine = await fitHeight();
    const { height } = await boxOf(line(page));
    for (let i = 0; i < 5; i++) await press(page, 'j');
    const selected = page.locator('.item-selection-active');
    const gap = async () => {
      const toolbar = await boxOf(page.locator(TOOLBAR));
      return (await boxOf(selected)).y - toolbar.y - toolbar.height;
    };
    await expect.poll(gap).toBeGreaterThanOrEqual(0);
    await changeSettings(page, { topicsBar: false });
    await expect.poll(async () => (await fitHeight()) - withLine).toBeCloseTo(height, 0);
  });
});

test.describe('on a phone', () => {
  test.use({ mobile: true, gmValues: trending(COMET, RAIL, ...MANY) });

  test('it is in the toolbar too, and its list opens downward', async ({ page }) => {
    await expectAt(page, 'top');
    expect((await boxOf(line(page))).height).toBeCloseTo(41, 0);
    await link(page).tap();
    await expect(rows(page)).toHaveCount(27);
    const box = await boxOf(list(page));
    const own = await boxOf(line(page));
    expect(box.y).toBeCloseTo(own.y + own.height, 0);
    expect(box.y + box.height).toBeLessThanOrEqual((await boxOf(page.locator(BAR))).y + 1);
    expect((await boxOf(rows(page).first())).height).toBeGreaterThanOrEqual(40);
    await link(page).tap();
    await expect(list(page)).toBeHidden();
  });
});

test('a page opened anew has it in its place', async ({ page }) => {
  await page.goto(`https://bsky.app/profile/${AUTHOR}/post/${RKEY}`);
  await expect(page.locator('.item-selection-active')).toBeVisible();
  await expectAt(page, 'bottom');
  await page.goto('https://bsky.app/');
  await ready(page);
  await expectAt(page, 'top');
});

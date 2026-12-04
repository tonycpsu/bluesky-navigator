/**
 * Timestamp age highlighting against the fake Bluesky. The page's clock starts at FAKE_NOW and
 * the world's posts are whole minutes (plus 30 s) before it (`timeAgo`), so every post's age,
 * and so its level, is known.
 *
 * Levels for the default one-week period (src/timestampAge.js, timestampAgeLevel): under 1 hour
 * 0, under 6 hours 1, under a day 2, under 3.5 days 3, under a week 4, a week or more 5.
 */

import type { Page } from '@playwright/test';
import { FAKE_NOW, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';

const HOUR_MS = 3600e3;
const POSTS = 15;
const HOURS_APART = 12;

// Feed post i is 1 + 12 i hours old (withFeed starts an hour back); the thread's one post, at
// the top, 20 minutes.
const WORLD = worldBuilder()
  .withAccounts()
  .withFeed(POSTS, { minutesApart: HOURS_APART * 60 })
  .withSelfThread({ length: 1 });

const levelOf = (hours: number) =>
  hours < 1 ? 0 : hours < 6 ? 1 : hours < 24 ? 2 : hours < 84 ? 3 : hours < 168 ? 4 : 5;
const FEED_LEVELS = [...Array(POSTS).keys()].map((i) => levelOf(1 + HOURS_APART * i));

/** The age level on each feed post's time, keyed by the post's "(post N)" number. */
const feedLevels = (page: Page) => () =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-testid^="feedItem-by-"]')]
      .filter((el) => /\(post \d+\)/.test(el.textContent ?? ''))
      .map((el) =>
        el.querySelector('[data-bsky-nav-age-level]')?.getAttribute('data-bsky-nav-age-level')
      )
      .map(Number)
  );

const threadTime = (page: Page) =>
  page
    .locator('[data-testid^="feedItem-by-"]', { hasText: '(1/1)' })
    .locator('[data-bsky-nav-age-level]')
    .first();

/** Open the config modal on the Display tab, change it with `edit`, and save. */
async function editDisplay(
  page: Page,
  edit: (modal: ReturnType<Page['locator']>) => Promise<void>
): Promise<void> {
  await new FeedPage(page).pressKey('Alt+.');
  const modal = page.locator('.config-modal');
  await expect(modal).toBeVisible();
  await modal.getByRole('tab', { name: /Display/i }).click();
  await edit(modal);
  await modal.getByRole('button', { name: /Save/i }).click();
  await expect(modal).toBeHidden();
}

test.use({ world: WORLD });

test.describe('turning it on and off', () => {
  test('the setting tags every post time with its level, and turns the styling off', async ({
    page,
  }) => {
    const html = page.locator('html');
    await expect(html).not.toHaveAttribute('data-bsky-nav-ts-age');
    await editDisplay(page, (modal) =>
      modal.locator('input[name="timestampAgeHighlight"]').setChecked(true)
    );
    await expect(html).toHaveAttribute('data-bsky-nav-ts-age', '');
    await expect.poll(feedLevels(page)).toEqual(FEED_LEVELS);
    await expect(threadTime(page)).toHaveAttribute('data-bsky-nav-age-level', '0');

    await editDisplay(page, (modal) =>
      modal.locator('input[name="timestampAgeHighlight"]').setChecked(false)
    );
    await expect(html).not.toHaveAttribute('data-bsky-nav-ts-age');
  });
});

test.describe('with the highlight on', () => {
  test.use({ settings: { timestampAgeHighlight: true } });

  test('every level from fresh to old, by the fixed clock', async ({ page }) => {
    expect(new Set(FEED_LEVELS)).toEqual(new Set([1, 2, 3, 4, 5]));
    await expect.poll(feedLevels(page)).toEqual(FEED_LEVELS);
    await expect(threadTime(page)).toHaveAttribute('data-bsky-nav-age-level', '0');
  });

  test('levels move on as time passes (the one-minute refresh)', async ({ page }) => {
    await expect.poll(feedLevels(page)).toEqual(FEED_LEVELS);
    // Six hours on: the thread's post (6 h 20 m) and the first feed post (7 h) are past six hours.
    const pageNow = await page.evaluate(() => Date.now());
    await page.clock.fastForward(Date.parse(FAKE_NOW) + 6 * HOUR_MS - pageNow);
    await expect(threadTime(page)).toHaveAttribute('data-bsky-nav-age-level', '2');
    const later = [...Array(POSTS).keys()].map((i) => levelOf(7 + HOURS_APART * i));
    await expect.poll(feedLevels(page)).toEqual(later);
  });

  test('a custom fresh color sets the variable and colors a level-0 time', async ({ page }) => {
    const readVar = () =>
      page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--bsky-nav-ts-fresh').trim()
      );
    const fresh = threadTime(page);
    await expect(fresh).toHaveAttribute('data-bsky-nav-age-level', '0');

    await editDisplay(page, async (modal) => {
      await modal.locator('input[name="timestampAgeThemeColors"]').setChecked(false);
      await modal.locator('input[name="timestampAgeFreshColor"]').fill('#ff0000');
    });
    expect(await readVar()).toBe('#ff0000');
    await expect(fresh).toHaveCSS('color', /^(rgb\(255, 0, 0\)|color\(srgb 1 0 0\))$/);

    await editDisplay(page, (modal) =>
      modal.locator('input[name="timestampAgeThemeColors"]').setChecked(true)
    );
    await expect.poll(readVar).toBe('');
  });
});

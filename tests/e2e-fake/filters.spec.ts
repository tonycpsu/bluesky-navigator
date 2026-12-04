/**
 * The quick filter box (/), the filter pill, rules from the Rules setting and Alt+0, against the
 * fake Bluesky. The world has six feed posts by three authors in turn (post 1 and 4 by orla.test,
 * 2 and 5 by tobias.test, 3 and 6 by pellmill.test) and one older post by orla.test that says
 * "kestrel" (labelled "kestrel" below; it is not numbered).
 */

import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';

const WORLD = worldBuilder().withAccounts(3).withFeed(6).withMutedWord('kestrel');
const ALL = [1, 2, 3, 4, 5, 6, 'kestrel'];

/** The feed posts not hidden by the script, in DOM order: their numbers, or "kestrel". */
const visible = (feed: FeedPage) => async () =>
  feed.page.evaluate(() =>
    [...document.querySelectorAll('[data-testid^="feedItem-by-"]')]
      .filter((el) => !el.closest('.filtered') && !el.classList.contains('filtered'))
      .map((el) => {
        const text = el.textContent ?? '';
        const n = text.match(/\(post (\d+)\)/)?.[1];
        return n ? Number(n) : text.includes('kestrel') ? 'kestrel' : text.slice(0, 40);
      })
  );

const search = (feed: FeedPage) => feed.page.locator('#bsky-navigator-search');
const pill = (feed: FeedPage) => feed.page.locator('#bsky-navigator-filter-pill');

/** Focus the box with /, type, and press Enter. */
const applyFilter = async (feed: FeedPage, text: string) => {
  await feed.pressKey('/');
  await expect(search(feed)).toBeFocused();
  await feed.page.keyboard.type(text);
  await feed.page.keyboard.press('Enter');
};

test.describe('quick filter', () => {
  test.use({ world: WORLD });

  test('the toolbar has the box, and / focuses it', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect(search(feed)).toBeVisible();
    await expect(search(feed)).not.toBeFocused();
    await feed.pressKey('/');
    await expect(search(feed)).toBeFocused();
  });

  test('a word shows only the posts that say it, highlighted; the pill clears it', async ({
    page,
    fake,
  }) => {
    const feed = new FeedPage(page);
    await expect.poll(visible(feed)).toEqual(ALL);

    await applyFilter(feed, 'kestrel');
    await expect.poll(visible(feed)).toEqual(['kestrel']);
    await expect(pill(feed)).toContainText('kestrel');
    await expect(page.locator('mark.filter-highlight').first()).toHaveText(/kestrel/i);

    await pill(feed).locator('.filter-pill-clear').click();
    await expect.poll(visible(feed)).toEqual(ALL);
    await expect(pill(feed)).toHaveCount(0);
    await expect(search(feed)).toHaveValue('');
    expect(fake.problems()).toEqual([]);
  });

  test('Alt+0 clears the filter', async ({ page }) => {
    const feed = new FeedPage(page);
    await applyFilter(feed, 'kestrel');
    await expect.poll(visible(feed)).toEqual(['kestrel']);

    await feed.pressKey('Alt+0');
    await expect.poll(visible(feed)).toEqual(ALL);
    await expect(pill(feed)).toHaveCount(0);
  });

  test('Escape in the box with the filter applied clears it', async ({ page }) => {
    const feed = new FeedPage(page);
    await applyFilter(feed, 'kestrel');
    await expect.poll(visible(feed)).toEqual(['kestrel']);

    await feed.pressKey('/');
    await expect(search(feed)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect.poll(visible(feed)).toEqual(ALL);
    await expect(pill(feed)).toHaveCount(0);
  });

  test('@ matches the author, % matches only the post text', async ({ page }) => {
    const feed = new FeedPage(page);

    await applyFilter(feed, '@tobias');
    await expect.poll(visible(feed)).toEqual([2, 5]);

    await feed.pressKey('Alt+0');
    await expect.poll(visible(feed)).toEqual(ALL);

    // "bench" is in post 2's text only.
    await applyFilter(feed, '%bench');
    await expect.poll(visible(feed)).toEqual([2]);

    // Handles are not post text: % never matches an author.
    await feed.pressKey('Alt+0');
    await applyFilter(feed, '%tobias');
    await expect.poll(visible(feed)).toEqual([]);
  });

  test('several terms must all match', async ({ page }) => {
    const feed = new FeedPage(page);
    // orla.test wrote posts 1, 4 and the kestrel one; only the last says "meeting".
    await applyFilter(feed, '@orla meeting');
    await expect.poll(visible(feed)).toEqual(['kestrel']);
  });
});

test.describe('a filter already saved at startup', () => {
  test.use({
    world: WORLD,
    gmValues: {
      bluesky_state: JSON.stringify({
        filter: '@pellmill',
        seen: {},
        lastUpdated: '2026-06-01T15:00:00.000Z',
      }),
    },
  });

  test('applies on load, and clearing restores the feed', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect.poll(visible(feed)).toEqual([3, 6]);
    await expect(search(feed)).toHaveValue('@pellmill');

    await feed.pressKey('Alt+0');
    await expect.poll(visible(feed)).toEqual(ALL);
  });

  // Script bug: activate() restores the pill (FeedItemHandler.updateFilterPill) right after
  // refreshToolbars(), before the toolbar's .search-wrapper exists, so `.after(pill)` has
  // nothing to attach to and the pill never appears until the filter is changed.
  test.fixme('shows the filter pill on load', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect.poll(visible(feed)).toEqual([3, 6]);
    await expect(pill(feed)).toContainText('@pellmill');
  });
});

test.describe('rules from the settings', () => {
  // Order matters: Alt+1 is the first category. Handles are the fake accounts'.
  const RULES = `[birds]
allow content kestrel

[workshop]
allow from @tobias.test
allow from @pellmill.test
`;
  test.use({ world: WORLD, settings: { rulesConfig: RULES } });

  test('Alt+1 shows the rule matches, Alt+Shift+1 the rest, Alt+0 everything', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect.poll(visible(feed)).toEqual(ALL);

    await feed.pressKey('Alt+1');
    await expect(search(feed)).toHaveValue('$birds');
    await expect.poll(visible(feed)).toEqual(['kestrel']);

    await feed.pressKey('Alt+Shift+1');
    await expect(search(feed)).toHaveValue('!$birds');
    await expect.poll(visible(feed)).toEqual([1, 2, 3, 4, 5, 6]);

    await feed.pressKey('Alt+0');
    await expect.poll(visible(feed)).toEqual(ALL);
  });

  test('a rule can be typed in the box and matches by author', async ({ page }) => {
    const feed = new FeedPage(page);
    await applyFilter(feed, '$workshop');
    await expect.poll(visible(feed)).toEqual([2, 3, 5, 6]);

    await feed.pressKey('Alt+2');
    await expect.poll(visible(feed)).toEqual([2, 3, 5, 6]);
    await feed.pressKey('Alt+Shift+2');
    await expect.poll(visible(feed)).toEqual([1, 4, 'kestrel']);
  });
});

/**
 * Most-blocked accounts against the fake Bluesky. The script fetches Skylens' stats.json
 * (src/StateManager.js, updateBlockList) at most once an hour and marks the handles of authors on
 * its all-time list (`teasers.alltime.blocked`) and last-24-hours list (`top.blocked24h`). The
 * fake (tools/fake-bluesky/fake/skylens.mjs) answers it from `world.skylens`, which
 * `withMostBlocked` fills by account index.
 *
 * Feed post i is by account i % 3, so post 1 is by account 0, post 2 by account 1 and post 3 by
 * account 2. Default colors (src/components/ConfigModal.js, Most Blocked tab): Background,
 * #ff8080 for the all-time list and #cc4040 for the last-24-hours one. Accounts the user follows
 * aren't marked by default, so the world unfollows all three (block-count.spec.ts covers that).
 */

import type { Page } from '@playwright/test';
import { FAKE_NOW, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';

const STATE_KEY = 'bluesky_state';
const ALL_COLOR = 'rgb(255, 128, 128)';
const RECENT_COLOR = 'rgb(204, 64, 64)';
const HOUR_MS = 3600e3;

const WORLD = worldBuilder()
  .withAccounts(3)
  .withFeed(3)
  .withUnfollowed([0, 1, 2])
  .withMostBlocked({ all: [0], recent: [1] });

// The accounts' handles and DIDs, in feed order (DIDs are derived from handles, so every build
// of the world has the same ones).
const SAMPLE = worldBuilder().withAccounts(3).withFeed(3);
const SAMPLE_WORLD = SAMPLE.build();
const ACCOUNTS = SAMPLE.refs().feed.map((uri: string) => {
  const did = SAMPLE_WORLD.posts.get(uri).authorDid as string;
  return { did, handle: SAMPLE_WORLD.accounts.get(did).handle as string };
});

/** The background colors of the author's profile links in their feed item. */
const linkColors = (page: Page, handle: string) => () =>
  page.evaluate(
    (handle) =>
      [
        ...(document
          .querySelector(`[data-testid="feedItem-by-${handle}"]`)
          ?.querySelectorAll('a[aria-label="View profile"]') ?? []),
      ].map((link) => window.getComputedStyle(link).backgroundColor),
    handle
  );

/** The box-shadow of the author's avatar in their feed item (the mark's ring). */
const avatarRing = (page: Page, handle: string) => () =>
  page.evaluate(
    (handle) =>
      document
        .querySelector(`[data-testid="feedItem-by-${handle}"] div[data-testid="userAvatarImage"]`)
        ?.getAttribute('style')
        ?.match(/box-shadow:[^;]*/)?.[0] ?? '',
    handle
  );

/** Select the second post and back (j, k): both are styled again (applyItemStyle). */
const restyle = async (page: Page) => {
  const feed = new FeedPage(page);
  const selected = selectedNumber(feed);
  await expect.poll(selected).toBe(1);
  await feed.pressKey('j');
  await expect.poll(selected).toBe(2);
  await feed.pressKey('k');
  await expect.poll(selected).toBe(1);
};

const isMarked = (colors: string[]) => colors.includes(ALL_COLOR) || colors.includes(RECENT_COLOR);

/** The saved state with the block lists cached `ageMs` before FAKE_NOW. */
const stateWithBlocks = (ageMs: number, all: string[], recent: string[]) => {
  const updated = Date.parse(FAKE_NOW) - ageMs;
  return {
    [STATE_KEY]: JSON.stringify({
      blocks: { all: { updated, dids: all }, recent: { updated, dids: recent } },
      lastUpdated: new Date(updated).toISOString(),
    }),
  };
};

test.use({ world: WORLD });

test('marks authors on the all-time and last-24-hours lists from stats.json', async ({ page }) => {
  const [allTime, recent, neither] = ACCOUNTS;
  await expect.poll(linkColors(page, allTime.handle)).toContain(ALL_COLOR);
  await expect.poll(linkColors(page, recent.handle)).toContain(RECENT_COLOR);
  expect(isMarked(await linkColors(page, neither.handle)())).toBe(false);
});

test.describe('lists cached under an hour ago', () => {
  // The cache puts account 2 on the all-time list; stats.json would put account 0 there.
  test.use({ gmValues: stateWithBlocks(HOUR_MS / 2, [ACCOUNTS[2].did], []) });

  test('are used without fetching stats.json again', async ({ page }) => {
    await expect.poll(linkColors(page, ACCOUNTS[2].handle)).toContain(ALL_COLOR);
    expect(isMarked(await linkColors(page, ACCOUNTS[0].handle)())).toBe(false);
    expect(isMarked(await linkColors(page, ACCOUNTS[1].handle)())).toBe(false);
  });
});

test.describe('lists cached over an hour ago', () => {
  test.use({ gmValues: stateWithBlocks(2 * HOUR_MS, [ACCOUNTS[2].did], []) });

  test('are replaced from stats.json', async ({ page }) => {
    await expect.poll(linkColors(page, ACCOUNTS[0].handle)).toContain(ALL_COLOR);
    await expect.poll(linkColors(page, ACCOUNTS[1].handle)).toContain(RECENT_COLOR);
    expect(isMarked(await linkColors(page, ACCOUNTS[2].handle)())).toBe(false);
  });
});

test.describe('turned off', () => {
  test.use({ settings: { clearskyEnabled: false } });

  test('marks no one', async ({ page }) => {
    await expect.poll(linkColors(page, ACCOUNTS[0].handle)).not.toEqual([]);
    for (const { handle } of ACCOUNTS) {
      expect(isMarked(await linkColors(page, handle)())).toBe(false);
    }
  });
});

// A post is styled again on every selection, hover and read change; the mark (on each profile
// link and the avatar ring) has to survive that, and wins over an author rule's color, as in the
// feed map (src/handlers/feedMapUtils.js).
test.describe('a marked author, styled again', () => {
  const author = ACCOUNTS[0].handle;

  test('keeps the mark on every profile link and the avatar', async ({ page }) => {
    await expect.poll(linkColors(page, author)).toContain(ALL_COLOR);
    await restyle(page);
    expect(await linkColors(page, author)()).toEqual([ALL_COLOR, ALL_COLOR]);
    expect(await avatarRing(page, author)()).toContain(ALL_COLOR);
  });

  test.describe('with rule colors on and an author rule for them', () => {
    test.use({
      settings: {
        ruleColorCoding: true,
        rulesConfig: `[people]\nallow from @${author}\nallow from @${ACCOUNTS[2].handle}\n`,
      },
    });

    test('shows the mark, not the rule color', async ({ page }) => {
      await expect.poll(linkColors(page, author)).toContain(ALL_COLOR);
      await restyle(page);
      expect(await linkColors(page, author)()).toEqual([ALL_COLOR, ALL_COLOR]);
      expect(await avatarRing(page, author)()).toContain(ALL_COLOR);
      // Account 2, not marked, keeps the rule's ring
      const ring = await avatarRing(page, ACCOUNTS[2].handle)();
      expect(ring).toMatch(/box-shadow: rgb/);
      expect(ring).not.toContain(ALL_COLOR);
      expect(ring).not.toContain(RECENT_COLOR);
    });
  });
});

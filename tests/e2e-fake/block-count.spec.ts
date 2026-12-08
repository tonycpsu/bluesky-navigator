/**
 * Authors blocked by at least N accounts, against the fake Bluesky. With **Mark accounts blocked
 * by many** (`blockCountEnabled`, off by default) on, the script asks Constellation how many
 * accounts block each author (src/blockCounts.js) and marks those at or over
 * `blockCountThreshold` (default 1000). The fake (tools/fake-bluesky/fake/constellation.mjs)
 * answers from `world.blockCounts`, which `withBlockCounts` fills by account index; any other
 * account counts 0.
 *
 * Feed post i is by account i % 3, so post 1 is by account 0, post 2 by account 1 and post 3 by
 * account 2. Default style (src/components/ConfigModal.js, Most Blocked tab): Background,
 * #ffb366. The most-blocked lists take precedence over the threshold (see most-blocked.spec.ts).
 */

import type { Page } from '@playwright/test';
import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';

const COUNT_COLOR = 'rgb(255, 179, 102)';
const ALL_COLOR = 'rgb(255, 128, 128)';

const counts = () =>
  worldBuilder()
    .withAccounts(3)
    .withFeed(3)
    // Account 2 isn't given a count, so it is blocked by no one.
    .withBlockCounts({ 0: 21439, 1: 999 });

// The accounts' handles in feed order (the same for every build of the world).
const SAMPLE = worldBuilder().withAccounts(3).withFeed(3);
const SAMPLE_WORLD = SAMPLE.build();
const HANDLES = SAMPLE.refs().feed.map((uri: string) => {
  const did = SAMPLE_WORLD.posts.get(uri).authorDid as string;
  return SAMPLE_WORLD.accounts.get(did).handle as string;
});

/** The background colors and titles of the author's profile links in their feed item. */
const links = (page: Page, handle: string) => () =>
  page.evaluate(
    (handle) =>
      [
        ...(document
          .querySelector(`[data-testid="feedItem-by-${handle}"]`)
          ?.querySelectorAll('a[aria-label="View profile"]') ?? []),
      ].map((link) => ({
        color: window.getComputedStyle(link).backgroundColor,
        title: link.getAttribute('title'),
      })),
    handle
  );

const colors = (page: Page, handle: string) => async () =>
  (await links(page, handle)()).map((link) => link.color);

test.describe('turned on', () => {
  test.use({ world: counts(), settings: { blockCountEnabled: true } });

  test('marks authors blocked by at least the threshold, with the count', async ({ page }) => {
    const [over, under, none] = HANDLES;
    await expect.poll(colors(page, over)).toContain(COUNT_COLOR);
    const titles = (await links(page, over)()).map((link) => link.title);
    expect(titles).toContain('Blocked by 21,439 accounts');
    expect(await colors(page, under)()).not.toContain(COUNT_COLOR);
    expect(await colors(page, none)()).not.toContain(COUNT_COLOR);
  });
});

test.describe('with a lower threshold', () => {
  test.use({ world: counts(), settings: { blockCountEnabled: true, blockCountThreshold: 999 } });

  test('marks an author blocked exactly that many times', async ({ page }) => {
    await expect.poll(colors(page, HANDLES[1])).toContain(COUNT_COLOR);
    expect(await colors(page, HANDLES[2])()).not.toContain(COUNT_COLOR);
  });
});

test.describe('turned off (the default)', () => {
  test.use({ world: counts() });

  test('marks no one', async ({ page }) => {
    await expect.poll(colors(page, HANDLES[0])).not.toEqual([]);
    for (const handle of HANDLES) {
      expect(await colors(page, handle)()).not.toContain(COUNT_COLOR);
    }
  });
});

test.describe('an author also on a most-blocked list', () => {
  test.use({
    world: counts().withMostBlocked({ all: [0] }),
    settings: { blockCountEnabled: true, blockCountThreshold: 999 },
  });

  test("gets the list's style, not the threshold's", async ({ page }) => {
    await expect.poll(colors(page, HANDLES[0])).toContain(ALL_COLOR);
    // Account 1 is over this threshold, so counts have arrived by the time it is marked
    await expect.poll(colors(page, HANDLES[1])).toContain(COUNT_COLOR);
    expect(await colors(page, HANDLES[0])()).not.toContain(COUNT_COLOR);
  });
});

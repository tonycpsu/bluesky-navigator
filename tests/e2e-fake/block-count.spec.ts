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
 *
 * In Block share mode (`blockCountMode`) the script also asks for follower counts
 * (`withFollowerCounts`) and marks authors whose blocks / (blocks + followers) is at least
 * `blockShareThreshold` percent (default 35), ignoring authors under `blockShareMinBlocks`
 * blocks. A share mark's hover text also gives the share using Bluesky's own follower count
 * (the API's getProfiles, set by `withProfileFollowerCounts`).
 *
 * Accounts the user follows get no mark unless `blockMarksApplyToFollowed` is on; the follow
 * list comes from the API login (the fake's getFollows). Every world here unfollows the accounts
 * a test expects marked (`withUnfollowed`), except the tests of that setting. The list is kept in
 * GM storage (`bluesky_navigator_follows`, src/followedAccounts.js) and used from there while
 * under an hour old.
 */

import type { Page } from '@playwright/test';
import { FAKE_NOW, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';

const COUNT_COLOR = 'rgb(255, 179, 102)';
const ALL_COLOR = 'rgb(255, 128, 128)';

const counts = () =>
  worldBuilder()
    .withAccounts(3)
    .withFeed(3)
    .withUnfollowed([0, 1, 2])
    // Account 2 isn't given a count, so it is blocked by no one.
    .withBlockCounts({ 0: 21439, 1: 999 });

const shares = () =>
  worldBuilder()
    .withAccounts(3)
    .withFeed(3)
    .withUnfollowed([0, 1, 2])
    // 0: 40% (marked; 10% with Bluesky's 39,204 followers); 1: 30%, under the 35% default;
    // 2: 100%, but under the 100 minimum blocks
    .withBlockCounts({ 0: 4356, 1: 600, 2: 99 })
    .withFollowerCounts({ 0: 6534, 1: 1400 })
    .withProfileFollowerCounts({ 0: 39204 });

// The accounts' handles in feed order (the same for every build of the world).
const SAMPLE = worldBuilder().withAccounts(3).withFeed(3);
const SAMPLE_WORLD = SAMPLE.build();
const DIDS = SAMPLE.refs().feed.map(
  (uri: string) => SAMPLE_WORLD.posts.get(uri).authorDid as string
);
const HANDLES = DIDS.map((did: string) => SAMPLE_WORLD.accounts.get(did).handle as string);
const FOLLOWS_KEY = 'bluesky_navigator_follows';

/** The follow list the script stored, parsed (or undefined). */
const storedFollows = (page: Page) => () =>
  page.evaluate((key) => {
    const raw = (
      window as unknown as { __fakeGm: { dump: () => Record<string, unknown> } }
    ).__fakeGm.dump()[key];
    return typeof raw === 'string' ? JSON.parse(raw) : undefined;
  }, FOLLOWS_KEY);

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

test.describe('block share mode', () => {
  test.use({
    world: shares(),
    settings: { blockCountEnabled: true, blockCountMode: 'Block share' },
  });

  test('marks authors over the default 35% share, not under it or under the minimum blocks', async ({
    page,
  }) => {
    const [over, under, few] = HANDLES;
    await expect.poll(colors(page, over)).toContain(COUNT_COLOR);
    // The hover text gets the share using Bluesky's follower count once getProfiles answers
    await expect
      .poll(async () => (await links(page, over)()).map((link) => link.title))
      .toContain('Blocked by 4,356 accounts · 40% block share (10% using all 39,204 followers)');
    // 30%: marked at 20, not at the default 35
    expect(await colors(page, under)()).not.toContain(COUNT_COLOR);
    expect(await colors(page, few)()).not.toContain(COUNT_COLOR);
  });
});

test.describe('block share mode at 30%', () => {
  test.use({
    world: shares(),
    settings: { blockCountEnabled: true, blockCountMode: 'Block share', blockShareThreshold: 30 },
  });

  test('marks the 30% author the default leaves alone', async ({ page }) => {
    await expect.poll(colors(page, HANDLES[1])).toContain(COUNT_COLOR);
    await expect
      .poll(async () => (await links(page, HANDLES[1])()).map((link) => link.title))
      .toContainEqual(expect.stringMatching(/^Blocked by 600 accounts · 30% block share \(/));
  });
});

test.describe('block share mode with a lower threshold and floor', () => {
  test.use({
    world: shares(),
    settings: {
      blockCountEnabled: true,
      blockCountMode: 'Block share',
      blockShareThreshold: 10,
      blockShareMinBlocks: 50,
    },
  });

  test('marks every author over both', async ({ page }) => {
    for (const handle of HANDLES) {
      await expect.poll(colors(page, handle)).toContain(COUNT_COLOR);
    }
  });
});

test.describe('count mode with share counts in the world', () => {
  test.use({ world: shares(), settings: { blockCountEnabled: true, blockCountThreshold: 500 } });

  test('still compares the block count alone', async ({ page }) => {
    const [, overCount, under] = HANDLES;
    await expect.poll(colors(page, HANDLES[0])).toContain(COUNT_COLOR);
    // 30% share, but 600 blocks
    await expect.poll(colors(page, overCount)).toContain(COUNT_COLOR);
    expect((await links(page, HANDLES[0])()).map((link) => link.title)).toContain(
      'Blocked by 4,356 accounts'
    );
    expect(await colors(page, under)()).not.toContain(COUNT_COLOR);
  });
});

// Account 0 is over the block count and account 1 on the all-time list, both followed; account
// 2, not followed and over the count, shows the marks have been applied.
const followedWorld = () =>
  worldBuilder()
    .withAccounts(3)
    .withFeed(3)
    .withUnfollowed([2])
    .withBlockCounts({ 0: 21439, 2: 5000 })
    .withMostBlocked({ all: [1] });

test.describe('accounts you follow (the default)', () => {
  test.use({ world: followedWorld(), settings: { blockCountEnabled: true } });

  test('get no mark, from the lists or the count', async ({ page }) => {
    const [followedOver, followedListed, notFollowed] = HANDLES;
    await expect.poll(colors(page, notFollowed)).toContain(COUNT_COLOR);
    const followed = [
      ...(await colors(page, followedOver)()),
      ...(await colors(page, followedListed)()),
    ];
    expect(followed).not.toContain(COUNT_COLOR);
    expect(followed).not.toContain(ALL_COLOR);
  });

  test('the follow list is stored for the logged-in account', async ({ page }) => {
    await expect.poll(colors(page, HANDLES[2])).toContain(COUNT_COLOR);
    const stored = await storedFollows(page)();
    expect(stored.did).toBe(SAMPLE_WORLD.me);
    expect([...stored.dids].sort()).toEqual([DIDS[0], DIDS[1]].sort());
  });
});

test.describe('a follow list stored under an hour ago', () => {
  // The world follows no one, but the stored list (10 minutes old) says account 0 is followed.
  const fetchedAt = Date.parse(FAKE_NOW) - 10 * 60e3;
  test.use({
    world: followedWorld().withUnfollowed([0, 1, 2]),
    settings: { blockCountEnabled: true },
    gmValues: {
      [FOLLOWS_KEY]: JSON.stringify({ v: 1, did: SAMPLE_WORLD.me, dids: [DIDS[0]], fetchedAt }),
    },
  });

  test('is used without fetching it again', async ({ page }) => {
    await expect.poll(colors(page, HANDLES[2])).toContain(COUNT_COLOR);
    await expect.poll(colors(page, HANDLES[1])).toContain(ALL_COLOR);
    expect(await colors(page, HANDLES[0])()).not.toContain(COUNT_COLOR);
    // A fetch would have replaced it with the world's (empty) list
    expect(await storedFollows(page)()).toEqual({
      v: 1,
      did: SAMPLE_WORLD.me,
      dids: [DIDS[0]],
      fetchedAt,
    });
  });
});

test.describe("another account's stored follow list", () => {
  test.use({
    world: followedWorld().withUnfollowed([0, 1, 2]),
    settings: { blockCountEnabled: true },
    gmValues: {
      [FOLLOWS_KEY]: JSON.stringify({
        v: 1,
        did: 'did:plc:someoneelse',
        dids: [DIDS[0]],
        fetchedAt: Date.parse(FAKE_NOW) - 60e3,
      }),
    },
  });

  test("isn't used; the logged-in account's is fetched", async ({ page }) => {
    await expect.poll(colors(page, HANDLES[0])).toContain(COUNT_COLOR);
    await expect.poll(storedFollows(page)).toMatchObject({ did: SAMPLE_WORLD.me, dids: [] });
  });
});

test.describe('accounts you follow, with "Also mark accounts you follow" on', () => {
  test.use({
    world: followedWorld(),
    settings: { blockCountEnabled: true, blockMarksApplyToFollowed: true },
  });

  test('are marked like anyone else', async ({ page }) => {
    const [followedOver, followedListed, notFollowed] = HANDLES;
    await expect.poll(colors(page, followedOver)).toContain(COUNT_COLOR);
    await expect.poll(colors(page, followedListed)).toContain(ALL_COLOR);
    await expect.poll(colors(page, notFollowed)).toContain(COUNT_COLOR);
  });
});

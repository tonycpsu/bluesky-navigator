/**
 * bsky.app's beta channel (its Settings > Beta features), against the fake Bluesky.
 *
 * The beta channel turns on a handful of GrowthBook features, among them a virtualized feed list
 * that renders only the rows near the viewport (the rest are `hidden="until-found"`
 * placeholders), which the script's navigation doesn't work with. The script turns that one
 * feature off (src/bskyFeatureOverride.js) and leaves the others on, unless "Allow Bluesky's
 * virtualized feed" is on; then it warns once that some navigation may not work.
 */

import type { Page } from '@playwright/test';
import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect, BETA_CHANNEL_FEATURES, type Fake } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { ThreadPage } from '../shared/pages/ThreadPage';
import { selectedNumber } from './helpers';

const VIRTUALIZATION = 'web_list:virtualization:enable';
// More than bsky.app's first timeline page (30), so U has a page to load
const POSTS = 45;
const FIRST_PAGE = 30;

const placeholders = (page: Page) => page.locator('[data-list-row] ~ [hidden="until-found"]');
const warningToast = (page: Page) => page.locator('.bsky-nav-virtualized-warning');
/** The feed list's length: its rendered rows (posts and bsky.app's own) and placeholders. */
const listLength = (page: Page) =>
  page.evaluate(() => {
    const list = document.querySelector('[data-list-row]')?.parentElement;
    return list
      ? [...list.children].filter((el) => el.matches('[data-list-row], [hidden="until-found"]'))
          .length
      : 0;
  });

/** The feature definitions GrowthBook gets from /gb/, through the page's own fetch. */
const gbFeatures = (page: Page) =>
  page.evaluate(async () => {
    const res = await fetch('https://events.bsky.app/gb/api/features/sdk-test');
    return (await res.json()).features as Record<
      string,
      { defaultValue: unknown; rules?: { force?: unknown }[] }
    >;
  });

test.describe('beta channel, default settings', () => {
  test.use({
    world: worldBuilder().withAccounts().withFeed(POSTS),
    betaChannel: true,
    settings: { disableLoadMoreOnScroll: true },
  });

  test('turns off only the virtualized list in what GrowthBook gets', async ({ page }) => {
    const features = await gbFeatures(page);
    expect(features[VIRTUALIZATION].defaultValue).toBe(false);
    // The rules stay (bsky.app's Beta features screen lists features by them), turned off
    expect(features[VIRTUALIZATION].rules?.length).toBeGreaterThan(0);
    expect(features[VIRTUALIZATION].rules?.every((rule) => rule.force === false)).toBe(true);
    for (const key of BETA_CHANNEL_FEATURES.filter((k) => k !== VIRTUALIZATION)) {
      expect(
        features[key].rules?.every((rule) => rule.force === true),
        key
      ).toBe(true);
    }
    // The page's bootstrap copy too, when bsky.app's live page has the feature in it
    const bootstrap = await page.evaluate(() => {
      const text = document.getElementById('bsky-app-config')?.textContent;
      return text ? (JSON.parse(text).payload?.features ?? null) : null;
    });
    if (bootstrap?.[VIRTUALIZATION]) {
      const rules: { force?: unknown }[] = bootstrap[VIRTUALIZATION].rules ?? [];
      expect(rules.every((rule) => rule.force === false)).toBe(true);
    }
  });

  test('every row renders, j/k and U work, and there is no warning', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect(feed.feedItems).toHaveCount(FIRST_PAGE);
    await expect(placeholders(page)).toHaveCount(0);

    const selected = selectedNumber(feed);
    await expect.poll(selected).toBe(1);
    await feed.pressKey('j');
    await expect.poll(selected).toBe(2);
    await feed.pressKey('j');
    await expect.poll(selected).toBe(3);
    await feed.pressKey('k');
    await expect.poll(selected).toBe(2);

    await feed.pressKey('Shift+U');
    await expect(feed.feedItems).toHaveCount(POSTS);
    await expect(placeholders(page)).toHaveCount(0);
    await expect(warningToast(page)).toHaveCount(0);
  });
});

test.describe('beta channel, virtualized list allowed', () => {
  test.use({
    world: worldBuilder().withAccounts().withFeed(POSTS),
    betaChannel: true,
    settings: { allowBskyListVirtualization: true, disableLoadMoreOnScroll: true },
  });

  test('bsky.app virtualizes the feed, and the script warns once', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect(placeholders(page).first()).toBeAttached();
    await expect(warningToast(page)).toHaveCount(1);
    await expect(warningToast(page)).toContainText('virtualized feed');

    // More item loads don't warn again
    const selected = selectedNumber(feed);
    await expect.poll(selected).toBe(1);
    for (let n = 2; n <= 4; n++) {
      await feed.pressKey('j');
      await expect.poll(selected).toBe(n);
    }
    await feed.pressKey('Shift+U');
    await expect.poll(() => listLength(page)).toBeGreaterThanOrEqual(POSTS);
    await expect(warningToast(page)).toHaveCount(1);

    // A reload warns in the console again, but the toast is once per session
    const warnings: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'warning' && message.text().includes('virtualized feed list')) {
        warnings.push(message.text());
      }
    });
    await page.reload();
    await page.locator('body.bsky-nav-feed-ready').waitFor({ state: 'attached' });
    await expect(placeholders(page).first()).toBeAttached();
    await expect.poll(() => warnings.length).toBe(1);
    await expect(warningToast(page)).toHaveCount(0);
  });
});

test.describe('beta channel, script injected late on the first load', () => {
  // A script manager may run the script after bsky.app has read its feature config (seen on
  // Android). The override then can't take effect on that load: the script reloads once.
  test.use({
    world: worldBuilder().withAccounts().withFeed(POSTS),
    betaChannel: true,
    lateInjection: 'first-load',
    settings: { disableLoadMoreOnScroll: true },
  });

  test('reloads once, then every row renders and there is no warning', async ({ page, fake }) => {
    const feed = new FeedPage(page);
    await expect.poll(fake.pageLoads).toBe(2);
    await page.locator('body.bsky-nav-feed-ready').waitFor({ state: 'attached' });
    await expect(feed.feedItems).toHaveCount(FIRST_PAGE);
    await expect(placeholders(page)).toHaveCount(0);
    await expect(warningToast(page)).toHaveCount(0);
    // No second reload
    await page.waitForTimeout(1000);
    expect(fake.pageLoads()).toBe(2);
  });
});

test.describe('beta channel, script always injected late', () => {
  test.use({
    world: worldBuilder().withAccounts().withFeed(POSTS),
    betaChannel: true,
    lateInjection: 'always',
    settings: { disableLoadMoreOnScroll: true },
  });

  test('reloads only once, then warns', async ({ page, fake }) => {
    await expect.poll(fake.pageLoads).toBe(2);
    await page.locator('body.bsky-nav-feed-ready').waitFor({ state: 'attached' });
    await expect(placeholders(page).first()).toBeAttached();
    await expect(warningToast(page)).toHaveCount(1);
    await page.waitForTimeout(1000);
    expect(fake.pageLoads()).toBe(2);
  });
});

test.describe('stable channel', () => {
  test.use({ world: worldBuilder().withAccounts().withFeed(POSTS), betaChannel: false });

  test('no virtualized list, no warning', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect(feed.feedItems).toHaveCount(FIRST_PAGE);
    await expect(placeholders(page)).toHaveCount(0);
    await expect(warningToast(page)).toHaveCount(0);
  });
});

// ----- a post's page: the beta channel's view counts and edit marks -----

const REPLIES = 2;
const VIEWS = 4321;

/**
 * Mark demo.test's own post (bsky.app shows view counts only to the author) viewed and edited,
 * open its page and wait for bsky.app's thread.
 */
async function openOwnPost(page: Page, fake: Fake) {
  const uri = fake.refs.selfThread[0];
  const post = fake.world.posts.get(uri);
  post.viewCount = VIEWS;
  post.editedAt = new Date(Date.parse(post.createdAt) + 5 * 60 * 1000).toISOString();
  await page.goto(`https://bsky.app/profile/demo.test/post/${uri.split('/').pop()}`);
  await expect(page.locator('[data-testid^="postThreadItem-by-"]')).toHaveCount(REPLIES + 1);
}

const threadWorld = () =>
  worldBuilder().withAccounts().withFeed(3).withSelfThread({ author: 'demo.test', length: 1 });

for (const betaChannel of [true, false]) {
  test.describe(`a post's page, ${betaChannel ? 'beta' : 'stable'} channel`, () => {
    test.use({
      world: threadWorld(),
      betaChannel,
      settings: { showReplySidecar: true, hoverToFocus: false },
    });

    test(`view count ${betaChannel ? 'shows' : 'is off'}; the script reads the post`, async ({
      page,
      fake,
    }) => {
      // Replies from someone else, reply 1 first (bsky.app sorts them by likes)
      const uri = fake.refs.selfThread[0];
      for (let n = 1; n <= REPLIES; n++) {
        fake.world.addPost({
          author: 'orla.test',
          text: `Own post reply (reply ${n})`,
          minutesAgo: 1,
          likeCount: REPLIES - n,
          replyTo: uri,
          timeline: false,
        });
      }
      await openOwnPost(page, fake);

      const viewCount = page.locator('[data-testid="postViewCount"]');
      if (betaChannel) {
        await expect(viewCount).toContainText('4.3K');
        await expect(viewCount).toContainText('views');
      } else {
        await expect(viewCount).toHaveCount(0);
      }
      await expect(page.getByText('Edited').first()).toBeVisible();

      // The script still parses the page: it selects the post, its sidecar lists the replies
      // with working footers, and j moves on to a reply
      const thread = new ThreadPage(page);
      await expect(thread.replies).toHaveCount(REPLIES);
      await expect(
        thread.replies.first().locator('button.sidecar-action[data-action="like"]')
      ).toBeVisible();
      await expect(page.locator('.item-selection-active')).toContainText(
        fake.world.posts.get(uri).text
      );
      await new FeedPage(page).pressKey('j');
      await expect(page.locator('.item-selection-active')).toContainText('(reply 1)');
    });
  });
}

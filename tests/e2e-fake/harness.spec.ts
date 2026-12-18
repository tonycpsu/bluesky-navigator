import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { FAKE_PDS } from '../../tools/fake-bluesky/browser/session.mjs';
import { test, expect } from '../fixtures/fake';

const readState = (uris: string[]) => ({
  bluesky_state: JSON.stringify({
    feedHideRead: true,
    seen: Object.fromEntries(uris.map((uri) => [uri.split('/').pop(), '2026-06-01T15:00:00.000Z'])),
    lastUpdated: '2026-06-01T15:00:00.000Z',
  }),
});

test.describe('fake harness', () => {
  test("loads the script and shows the world's feed in order", async ({ page, fake }) => {
    await expect(page.locator('#bsky-navigator-global-statusbar')).toBeAttached();
    const items = page.locator('[data-testid^="feedItem-by-"]');
    await expect(items).toHaveCount(5);
    for (let i = 0; i < 5; i++) {
      await expect(items.nth(i)).toContainText(`(post ${i + 1})`);
    }
    expect(fake.refs.feed).toHaveLength(5);
    expect(fake.problems()).toEqual([]);
  });

  test("exposes the script's GM values", async ({ fake }) => {
    const values = await fake.gm();
    expect(JSON.parse(values.bluesky_navigator_config as string)).toMatchObject({
      atprotoIdentifier: 'demo.test',
    });
  });

  test.describe('a post whose image has no vendored JPEG', () => {
    // The harness rule: the fake crashes answering the image. The fixture then requires that
    // problem (by its key) instead of failing on it; any other outcome fails this test.
    test.use({
      world: worldBuilder().withAccounts().withFeed(2).withImage(0, 'no-such-photo'),
      expectHarnessFailure: 'no-such-photo',
    });

    test('fails the run', async ({ fake }) => {
      await expect.poll(() => fake.problems().join('\n')).toContain('no-such-photo');
    });
  });

  test.describe('every post read with hide-read on at startup', () => {
    // No post is ever visible: the fixture's readiness must not wait for a visible feed item.
    const builder = worldBuilder().withAccounts().withFeed(3);
    test.use({ world: builder, gmValues: readState(builder.refs().feed) });

    test('the fixture becomes ready and the empty state shows', async ({ page, fake }) => {
      await expect(page.locator('body.bsky-nav-feed-ready')).toBeAttached();
      await expect(page.locator('[data-testid^="feedItem-by-"]')).toHaveCount(3);
      await expect(page.locator('[data-testid^="feedItem-by-"]:visible')).toHaveCount(0);
      await expect(page.locator('.feed-map-empty')).toBeVisible();
      expect(fake.problems()).toEqual([]);
    });
  });

  test('no bsky.app announcement dialog covers the page', async ({ page }) => {
    // demo.test's preferences list every announcement ("NUX") as seen. A dialog here means
    // bsky.app added a new one: see "When bsky.app shows a new announcement dialog" in
    // tools/fake-bluesky/README.md.
    await expect(page.locator('body.bsky-nav-feed-ready')).toBeAttached();
    await page.waitForTimeout(1000);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test.describe('with the announcements unseen', () => {
    test.use({ unseenNuxs: true });

    test('bsky.app shows one and marks it seen through putPreferences', async ({ page, fake }) => {
      // Needs bsky.app to have at least one announcement queued for an existing account.
      await expect(page.getByRole('dialog')).toBeVisible();
      await expect
        .poll(async () => {
          const res = await page.evaluate(async (pds) => {
            const r = await fetch(`${pds}/xrpc/app.bsky.actor.getPreferences`);
            return r.json();
          }, FAKE_PDS);
          const appState = res.preferences.find(
            (p: { $type: string }) => p.$type === 'app.bsky.actor.defs#bskyAppStatePref'
          );
          return appState.nuxs.filter((n: { completed: boolean }) => n.completed).length;
        })
        .toBe(1);
      expect(fake.problems()).toEqual([]);
    });
  });

  test.describe('each test gets a fresh world', () => {
    test.describe.configure({ mode: 'serial' });
    test.use({ world: worldBuilder().withAccounts().withFeed(2) });

    test("a like through the fake changes this test's world", async ({ page, fake }) => {
      const uri = fake.refs.feed[0];
      const status = await page.evaluate(
        async ({ pds, uri, cid }) => {
          const res = await fetch(`${pds}/xrpc/com.atproto.repo.createRecord`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              repo: 'demo.test',
              collection: 'app.bsky.feed.like',
              record: { subject: { uri, cid }, createdAt: new Date().toISOString() },
            }),
          });
          return res.status;
        },
        { pds: FAKE_PDS, uri, cid: fake.world.posts.get(uri).cid }
      );
      expect(status).toBe(200);
      expect(fake.world.posts.get(uri).viewer.like).toBeTruthy();
    });

    test("the next test doesn't see it", async ({ fake }) => {
      const post = fake.world.posts.get(fake.refs.feed[0]);
      expect(post.viewer.like).toBeUndefined();
    });
  });
});

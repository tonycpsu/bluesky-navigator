/**
 * The replies sidecar of a post its author continued in a thread, against the fake Bluesky.
 *
 * It lists the replies to the author's later posts too, each marked with the post it answers. The
 * thread is longer than one getPostThread answer (6 levels), so the script has to load the rest.
 */

import type { Page } from '@playwright/test';
import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect, type Fake } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { ThreadPage } from '../shared/pages/ThreadPage';

const LENGTH = 9;

const world = () =>
  worldBuilder()
    .withAccounts(4)
    .withFeed(1)
    .withEdit((built) => {
      const add = (author: string, minutesAgo: number, text: string, more = {}) =>
        built.addPost({ author: `${author}.test`, minutesAgo, text, timeline: false, ...more });
      const posts: string[] = [];
      for (let n = 1; n <= LENGTH; n++) {
        // The newest on Home, so selected at the start.
        posts.push(
          add('orla', 30 - n, `Chain ${n} of nine.`, {
            replyTo: posts[n - 2],
            timeline: n <= 2,
          })
        );
      }
      add('tobias', 15, 'Reply to the first.', { replyTo: posts[0] });
      const third = add('tobias', 14, 'Reply to the third.', { replyTo: posts[2] });
      add('sunita', 13, 'Reply to that reply.', { replyTo: third });
      add('sunita', 12, 'Reply to the last.', { replyTo: posts[LENGTH - 1] });
      return { posts };
    });

const postsOf = (fake: Fake) => (fake.refs as unknown as { posts: string[] }).posts;
const PANEL = '#fixed-sidecar-panel';

/** The sidecar's replies as "text > mark", in order. */
const listed = (page: Page, scope: string) => () =>
  page.locator(`${scope} .sidecar-post`).evaluateAll((posts) =>
    posts.map((post) => {
      const text = post.textContent?.match(/Reply to (the|that) \w+|Chain \d/)?.[0];
      const mark = post.querySelector('.sidecar-post-target')?.textContent;
      return mark ? `${text} > ${mark}` : text;
    })
  );

const ALL = [
  'Reply to the first > to post 1',
  'Reply to the third > to post 3',
  `Reply to the last > to post ${LENGTH}`,
];
const base = { showReplySidecar: true, hoverToFocus: false };

for (const style of ['Fixed', 'Inline']) {
  test.describe(`an unrolled thread, ${style} sidecar`, () => {
    test.use({ world: world(), settings: { ...base, unrollThreads: true, fixedSidecar: style } });

    test('lists the replies to every post of the thread', async ({ page, fake }) => {
      const scope = style === 'Fixed' ? PANEL : `.sidecar-replies:not(${PANEL} *)`;
      await expect(new ThreadPage(page).unrolledPosts).toHaveCount(LENGTH - 1);
      await expect.poll(listed(page, scope)).toEqual(ALL);
      const mark = page.locator(`${scope} .sidecar-post-target`).last();
      await expect(mark).toBeVisible();
      await expect(mark).toHaveAttribute(
        'href',
        new RegExp(`${postsOf(fake)[LENGTH - 1].split('/').pop()}$`)
      );
      await expect(mark).toHaveAttribute('title', `Chain ${LENGTH} of nine.`);
    });
  });
}

test.describe('an unrolled thread', () => {
  test.use({ world: world(), settings: { ...base, unrollThreads: true } });

  test('a reply to a later post can be drilled into, and back', async ({ page }) => {
    const feed = new FeedPage(page);
    const thread = new ThreadPage(page);
    await expect.poll(listed(page, PANEL)).toEqual(ALL);
    await feed.pressKey('ArrowRight');
    await expect(thread.focusedReply).toContainText('Reply to the first');
    await feed.pressKey('j');
    await expect(thread.focusedReply).toContainText('Reply to the third');
    await feed.pressKey('ArrowRight');
    await expect(thread.focusedReply).toContainText('Reply to that reply');
    await feed.pressKey('ArrowLeft');
    await expect.poll(listed(page, PANEL)).toEqual(ALL);
    await expect(thread.focusedReply).toContainText('Reply to the third');
  });

  test('the full-screen post view lists them too', async ({ page }) => {
    await expect.poll(listed(page, PANEL)).toEqual(ALL);
    await new FeedPage(page).pressKey('v');
    await expect.poll(listed(page, '.post-view-modal-sidecar-content')).toEqual(ALL);
  });
});

test.describe('the sidecar hidden', () => {
  test.use({
    world: world(),
    settings: { ...base, unrollThreads: true, fixedSidecarVisible: false },
  });

  test('its button counts the replies it would list', async ({ page }) => {
    await expect(page.locator('#fixed-sidecar-toggle .fixed-sidecar-toggle-count')).toHaveText('3');
  });
});

// As in threads.spec.ts: a filter hides the first post, so the item for the second one shows the
// whole thread
test.describe('a thread unrolled from its second post', () => {
  test.use({
    world: worldBuilder()
      .withAccounts(4)
      .withFeed(3)
      .withSelfThread({ length: 3 })
      .withEdit((built, refs) => {
        const reply = (author: string, text: string, replyTo: string) =>
          built.addPost({ author, minutesAgo: 5, text, replyTo, timeline: false });
        reply('tobias.test', 'Reply to the first.', refs.selfThread[0]);
        reply('sunita.test', 'Reply to the last.', refs.selfThread[2]);
        return {};
      }),
    settings: { ...base, unrollThreads: true },
    gmValues: {
      bluesky_state: JSON.stringify({
        filter: 'radiator',
        seen: {},
        lastUpdated: '2026-06-01T15:00:00.000Z',
      }),
    },
  });

  test('lists the replies to the posts above it as well', async ({ page }) => {
    await expect(new ThreadPage(page).proactiveRoot).toHaveCount(1);
    // The first is the post it continues from ("Replying to")
    await expect
      .poll(async () => (await listed(page, PANEL)()).slice(1))
      .toEqual(['Reply to the first > to post 1', 'Reply to the last > to post 3']);
  });
});

test.describe('on the thread page', () => {
  test.use({ world: world(), settings: base });

  test("lists the replies to the author's later posts, after the next post", async ({
    page,
    fake,
  }) => {
    await expect(page.locator('body.bsky-nav-feed-ready')).toBeAttached();
    await page.goto(`https://bsky.app/profile/orla.test/post/${postsOf(fake)[2].split('/').pop()}`);
    await expect
      .poll(listed(page, PANEL))
      .toEqual(['Chain 2', 'Chain 4', 'Reply to the third > to post 3', ALL[2]]);
  });
});

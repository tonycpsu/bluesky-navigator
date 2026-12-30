/**
 * Thread unrolling and the replies sidecar against the fake Bluesky.
 *
 * With "Unroll threads" on, a self-thread shows as one item with its later posts folded in
 * (`.unrolled-reply`), each post once and in order. With "Show replies sidecar" on, the fixed
 * panel beside the selected post lists its replies. In src/handlers/ItemHandler.js `t` toggles
 * that panel and `;` expands the item (unrolls it and fills the sidecar); the plan's "; opens
 * the sidecar" is not what the script does.
 */

import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { ThreadPage } from '../shared/pages/ThreadPage';
import { selectedNumber } from './helpers';

const THREAD_LENGTH = 3;
const REPLIES = 3;

test.describe('unrolling a self-thread', () => {
  test.use({
    world: worldBuilder().withAccounts().withFeed(3).withSelfThread({ length: THREAD_LENGTH }),
    settings: { unrollThreads: true },
  });

  test('shows each post of the thread once, in order', async ({ page }) => {
    const thread = new ThreadPage(page);
    await expect(thread.unrolledPosts).toHaveCount(THREAD_LENGTH - 1);
    await expect(thread.unrolledItem).toHaveCount(1);
    const text = (await thread.unrolledItem.textContent()) ?? '';
    const positions = [1, 2, 3].map((n) => {
      const found = [...text.matchAll(new RegExp(`\\(${n}/${THREAD_LENGTH}\\)`, 'g'))];
      expect(found, `post ${n}/${THREAD_LENGTH} appears once`).toHaveLength(1);
      return found[0].index!;
    });
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    // Nor is any of them also a visible item of its own (the script hides the duplicate).
    for (let n = 1; n <= THREAD_LENGTH; n++) {
      await expect(thread.visibleText(`(${n}/${THREAD_LENGTH})`)).toHaveCount(1);
    }
  });
});

test.describe('; on a thread', () => {
  test.use({
    world: worldBuilder().withAccounts().withFeed(3).withSelfThread({ length: THREAD_LENGTH }),
    settings: { unrollThreads: true },
  });

  // Selecting an item unrolls it on its own; `;` expands the selected item again, which is what
  // brings a thread back when bsky.app's React re-render has dropped the script's unrolled posts.
  test('unrolls the selected thread again after its unrolled posts are gone', async ({ page }) => {
    const feed = new FeedPage(page);
    const thread = new ThreadPage(page);
    await expect(thread.unrolledPosts).toHaveCount(THREAD_LENGTH - 1);
    await thread.unrolledPosts.first().evaluate((el) => el.closest('.unrolled-replies')!.remove());
    await expect(thread.unrolledPosts).toHaveCount(0);
    await feed.pressKey(';');
    await expect(thread.unrolledPosts).toHaveCount(THREAD_LENGTH - 1);
    await expect(thread.unrolledItem).toHaveCount(1);
  });
});

// The script unrolls from a later post when the thread's first post is not among the visible
// feed items (src/handlers/ItemHandler.js, proactive unroll): the commit that added it names a
// root that is "filtered/read". Here a saved filter matches the later posts only (the word is
// only in them), so the first post is hidden and the item shown is the second.
test.describe('unrolling a thread whose first post is hidden', () => {
  test.use({
    world: worldBuilder().withAccounts().withFeed(3).withSelfThread({ length: THREAD_LENGTH }),
    settings: { unrollThreads: true },
    gmValues: {
      bluesky_state: JSON.stringify({
        filter: 'radiator',
        seen: {},
        lastUpdated: '2026-06-01T15:00:00.000Z',
      }),
    },
  });

  // Regression for 5a137f17: the item for the thread's second post showed that post twice, its
  // own copy and the unrolled one.
  test('shows each post once', async ({ page }) => {
    const thread = new ThreadPage(page);
    // The path under test, not the usual one with the root among the items.
    await expect(thread.proactiveRoot).toHaveCount(1);
    await expect(thread.unrolledItem).toHaveCount(1);
    for (let n = 1; n <= THREAD_LENGTH; n++) {
      await expect(
        thread.unrolledItem.getByText(`(${n}/${THREAD_LENGTH})`).filter({ visible: true })
      ).toHaveCount(1);
      await expect(thread.visibleText(`(${n}/${THREAD_LENGTH})`)).toHaveCount(1);
    }
  });

  // bsky.app's author row and action row belong to the item's own post, which is hidden (it is
  // one of the unrolled posts). The author row heads the thread, without that post's time; the
  // action row ends it, as a thread-level row of bookmark / share / menu / watch only.
  test('heads the thread with the author and ends it with the thread actions', async ({ page }) => {
    const thread = new ThreadPage(page);
    const item = thread.unrolledItem;
    await expect(thread.proactiveRoot).toHaveCount(1);
    await expect(thread.unrolledPosts).toHaveCount(THREAD_LENGTH - 1);
    const box = async (locator: Locator) => (await locator.boundingBox())!;

    const author = item.getByRole('link', { name: 'View profile' }).first();
    await expect(author).toBeVisible();
    const authorBox = await box(author);
    expect(authorBox.y + authorBox.height).toBeLessThanOrEqual((await box(thread.proactiveRoot)).y);
    // Spaced from the author row as bsky.app spaces a post's text: 20px from the name to the
    // first line, not pressed up against it
    const firstLine = await box(thread.proactiveRoot.locator('.sidecar-post-content').first());
    expect(firstLine.y - (authorBox.y + authorBox.height)).toBeGreaterThanOrEqual(16);

    // The hidden post's time (bsky.app's timestamp link, " · " included) is not shown; each
    // unrolled post shows its own
    await expect(
      item
        .locator('a[data-tooltip*=" at "]:not(.proactive-unroll-root *):not(.unrolled-replies *)')
        .filter({ visible: true })
    ).toHaveCount(0);
    await expect(item.getByText('·').filter({ visible: true })).toHaveCount(0);

    // No bsky.app reply / repost / like buttons with the hidden post's counts
    for (const id of ['replyBtn', 'repostBtn', 'likeBtn']) {
      await expect(item.locator(`button[data-testid="${id}"]`)).toBeHidden();
    }

    // The thread-level row, after the last unrolled post
    const lastPost = await box(thread.unrolledPosts.last());
    for (const control of [
      item.locator('button[data-testid="postBookmarkBtn"]'),
      item.locator('button[data-testid="postShareBtn"]'),
      item.locator('button[data-testid="postDropdownBtn"]'),
      // Bluesky's row has one; each unrolled post has its own
      item.locator('.bsky-nav-watch-wrap .bsky-nav-watch-btn'),
    ]) {
      await expect(control).toBeVisible();
      expect((await box(control)).y).toBeGreaterThanOrEqual(lastPost.y + lastPost.height);
    }
  });
});

test.describe('unrolling a thread from its first post', () => {
  test.use({
    world: worldBuilder().withAccounts().withFeed(3).withSelfThread({ length: THREAD_LENGTH }),
    settings: { unrollThreads: true },
  });

  // The ordinary unroll: bsky.app's rows belong to the first post, and stay with it.
  test("keeps the first post's author and action rows above the unrolled posts", async ({
    page,
  }) => {
    const thread = new ThreadPage(page);
    const item = thread.unrolledItem;
    await expect(thread.unrolledPosts).toHaveCount(THREAD_LENGTH - 1);
    const firstUnrolled = (await thread.unrolledPosts.first().boundingBox())!;
    for (const control of [
      item.locator('a[data-tooltip*=" at "]:not(.unrolled-replies *)'),
      item.locator('button[data-testid="likeBtn"]'),
      item.locator('button[data-testid="postDropdownBtn"]'),
    ]) {
      await expect(control).toBeVisible();
      const controlBox = (await control.boundingBox())!;
      expect(controlBox.y + controlBox.height).toBeLessThanOrEqual(firstUnrolled.y);
    }
  });
});

test.describe('unrolling a thread whose first post is not in the timeline', () => {
  test.use({
    world: worldBuilder()
      .withAccounts()
      .withFeed(3)
      .withSelfThread({ length: THREAD_LENGTH, firstInFeed: false }),
    settings: { unrollThreads: true },
  });

  // bsky.app still shows the first post as the reply context of the later ones, so this is the
  // ordinary unroll, not the proactive one above.
  test('shows each post once', async ({ page }) => {
    const thread = new ThreadPage(page);
    await expect(thread.unrolledPosts).toHaveCount(THREAD_LENGTH - 1);
    for (let n = 1; n <= THREAD_LENGTH; n++) {
      await expect(thread.visibleText(`(${n}/${THREAD_LENGTH})`)).toHaveCount(1);
    }
  });
});

test.describe('replies sidecar', () => {
  test.use({
    world: worldBuilder().withAccounts().withFeed(3).withReplies(0, REPLIES),
    settings: { showReplySidecar: true },
  });

  test('t toggles the panel, listing the replies to the selected post', async ({ page }) => {
    const feed = new FeedPage(page);
    const thread = new ThreadPage(page);
    await expect(thread.replies).toHaveCount(REPLIES);
    for (let n = 1; n <= REPLIES; n++) {
      await expect(thread.panel).toContainText(`(reply ${n})`);
    }
    await feed.pressKey('t');
    await expect(thread.panel).not.toHaveClass(/visible/);
    await feed.pressKey('t');
    await expect(thread.panel).toHaveClass(/visible/);
    await expect(thread.replies).toHaveCount(REPLIES);
  });

  test('arrow keys move between the replies', async ({ page }) => {
    const feed = new FeedPage(page);
    const thread = new ThreadPage(page);
    await expect(thread.replies).toHaveCount(REPLIES);
    await feed.pressKey('ArrowRight');
    await expect(thread.focusedReply).toContainText('(reply 1)');
    await feed.pressKey('ArrowDown');
    await expect(thread.focusedReply).toContainText('(reply 2)');
    await feed.pressKey('ArrowDown');
    await expect(thread.focusedReply).toContainText('(reply 3)');
    await feed.pressKey('ArrowUp');
    await expect(thread.focusedReply).toContainText('(reply 2)');
    await feed.pressKey('ArrowLeft');
    await expect(thread.focusedReply).toHaveCount(0);
  });
});

// Each post has its own number of replies, so the count tells whose replies the panel shows.
test.describe('replies sidecar with a slow thread fetch', () => {
  test.use({
    world: worldBuilder()
      .withAccounts()
      .withFeed(4)
      .withReplies(0, 3)
      .withReplies(1, 1)
      .withReplies(2, 2),
    settings: { showReplySidecar: true },
  });

  // Moving on while the selected post's thread is still loading must not let that late
  // response paint the panel over the post selected since.
  test('shows the replies of the post selected last', async ({ page, fake }) => {
    const feed = new FeedPage(page);
    const thread = new ThreadPage(page);
    await expect(thread.replies).toHaveCount(3);

    // Hold the fetch of post 1's thread until post 2's replies are shown
    const slowRkey = fake.refs.feed[1].split('/').pop()!;
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let held = false;
    await page.route('**/xrpc/app.bsky.feed.getPostThread*', async (route) => {
      const uri = new URL(route.request().url()).searchParams.get('uri') ?? '';
      if (uri.endsWith(`/${slowRkey}`)) {
        held = true;
        await released;
      }
      await route.fallback();
    });

    await feed.pressKey('j');
    await expect.poll(() => held).toBe(true);
    await feed.pressKey('j');
    await expect(thread.replies).toHaveCount(2);

    release();
    // Let the late response arrive and render
    await page.waitForResponse(
      (r) => r.url().includes('getPostThread') && r.url().includes(slowRkey)
    );
    await page.waitForTimeout(1000);
    await expect(thread.replies).toHaveCount(2);
    await expect(thread.panel).toContainText('(reply 2)');
  });
});

// Hiding the selected post moves the selection to the post that takes its place, at the same
// index: the panel must follow it, not keep the hidden post's replies.
test.describe('replies sidecar when the selected post is hidden', () => {
  const world = () => worldBuilder().withAccounts().withFeed(4).withReplies(0, 3).withReplies(1, 1);
  test.use({
    world: world(),
    settings: { showReplySidecar: true },
    gmValues: {
      bluesky_state: JSON.stringify({
        seen: { [world().refs().feed[0].split('/').pop()!]: '2026-06-01T15:00:00.000Z' },
        lastUpdated: '2026-06-01T15:00:00.000Z',
      }),
    },
  });

  test('shows the replies of the post selected in its place', async ({ page }) => {
    const feed = new FeedPage(page);
    const thread = new ThreadPage(page);
    await expect(thread.replies).toHaveCount(3);
    await feed.pressKey('Shift+"');
    await expect(thread.replies).toHaveCount(1);
    await expect(thread.panel).toContainText('(reply 1)');
  });
});

// Post N has N replies, so the count tells whose replies the panel shows.
test.describe('replies sidecar after scrolling', () => {
  const POSTS = 10;
  let world = worldBuilder().withAccounts().withFeed(POSTS);
  for (let i = 0; i < POSTS; i++) world = world.withReplies(i, i + 1);
  test.use({ world, settings: { showReplySidecar: true } });

  // Scroll-to-focus moves the selection without the sidecar; once the scroll settles the panel
  // must catch up with the post selected
  const expectPanelToFollowScroll = async (page: Page) => {
    const feed = new FeedPage(page);
    const thread = new ThreadPage(page);
    const selected = selectedNumber(feed);
    await expect.poll(selected).toBe(1);
    await expect(thread.replies).toHaveCount(1);

    // Away from the posts, so hovering one doesn't select it
    await page.mouse.move(5, 400);
    // Scroll-to-focus skips selecting while the script is loading items: scroll until it selects
    await expect(async () => {
      await page.mouse.wheel(0, 600);
      await expect.poll(selected, { timeout: 1000 }).toBeGreaterThan(1);
    }).toPass();
    await expect.poll(async () => (await thread.replies.count()) === (await selected())).toBe(true);
  };

  test('shows the replies of the post the scroll selected', async ({ page }) => {
    await expectPanelToFollowScroll(page);
  });

  // Firefox sends none for some wheel scrolls, and older Safari never does
  test('does so in a browser that sends no scrollend event', async ({ page }) => {
    await page.evaluate(() =>
      window.addEventListener('scrollend', (event) => event.stopImmediatePropagation(), true)
    );
    await expectPanelToFollowScroll(page);
  });
});

/** What has a ring: 'item' for the thread's item, N for its Nth post. */
const ringed = (thread: ThreadPage) => () =>
  thread.unrolledItem.evaluate((item) => {
    const hasRing = (el: Element | null) => !!el && getComputedStyle(el).outlineStyle === 'solid';
    const posts = [
      item.querySelector('.proactive-unroll-root') ??
        item.querySelector('div[data-testid="contentHider-post"]'),
      ...item.querySelectorAll('.unrolled-reply'),
    ];
    return [
      ...(hasRing(item) ? ['item'] : []),
      ...posts.flatMap((post, i) => (hasRing(post) ? [i + 1] : [])),
    ];
  });

// The ring marks the selected unrolled post. While the sidecar has focus the post gives its ring
// up (`.reply-selection-child-focused` hides it), and leaving the thread from there must not
// leave that behind: the post would show no ring whenever it was selected again.
test.describe('the focus ring in an unrolled thread', () => {
  test.use({
    world: worldBuilder()
      .withAccounts()
      .withFeed(3)
      .withSelfThread({ length: THREAD_LENGTH, otherReplyAt: 0 }),
    settings: { unrollThreads: true, unrolledPostSelection: true, showReplySidecar: true },
  });

  for (const key of ['J', 'G']) {
    test(`comes back to a post left with ${key} from the sidecar`, async ({ page }) => {
      const feed = new FeedPage(page);
      const thread = new ThreadPage(page);
      await expect.poll(ringed(thread)).toEqual([1]);
      await expect(page.locator('.sidecar-post').first()).toBeVisible();
      await feed.pressKey('ArrowRight');
      await expect.poll(ringed(thread)).toEqual([]);
      await feed.pressKey(key);
      await expect(thread.unrolledItem).toHaveClass(/item-selection-inactive/);
      await feed.pressKey('g');
      await feed.pressKey('g');
      await expect.poll(ringed(thread)).toEqual([1]);
    });
  }

  test('is on the post alone after returning from the sidecar', async ({ page }) => {
    const feed = new FeedPage(page);
    const thread = new ThreadPage(page);
    await expect.poll(ringed(thread)).toEqual([1]);
    await expect(page.locator('.sidecar-post').first()).toBeVisible();
    await feed.pressKey('ArrowRight');
    await expect.poll(ringed(thread)).toEqual([]);
    await feed.pressKey('ArrowLeft');
    await expect.poll(ringed(thread)).toEqual([1]);
  });

  test('leaves the thread with the selection', async ({ page }) => {
    const feed = new FeedPage(page);
    const thread = new ThreadPage(page);
    await expect.poll(ringed(thread)).toEqual([1]);
    for (let i = 0; i < 10; i++) {
      if (/item-selection-inactive/.test((await thread.unrolledItem.getAttribute('class')) ?? ''))
        break;
      await feed.pressKey('j');
    }
    await expect(thread.unrolledItem).toHaveClass(/item-selection-inactive/);
    await expect.poll(ringed(thread)).toEqual([]);
  });
});

/** Wait until the page has stopped scrolling. */
const scrollingStopped = async (page: Page) => {
  let scrollY = -1;
  await expect
    .poll(
      async () => {
        const before = scrollY;
        scrollY = await page.evaluate(() => window.scrollY);
        return scrollY === before;
      },
      { intervals: [300] }
    )
    .toBe(true);
};

// An author answers someone in a conversation they opened, then goes on replying to themselves.
// bsky.app shows the opening post and the newest two of those replies; with the opening post read
// and hidden, the script unrolls the replies into the first row left: from that row's own post if
// it starts them, else with the first one rendered above it (the proactive unroll).
for (const { length, row } of [
  { length: 3, row: 'a later post' },
  { length: 2, row: 'the first post' },
]) {
  test.describe(`a thread continued inside a conversation, shown from ${row}`, () => {
    const world = worldBuilder()
      .withAccounts()
      .withFeed(3)
      .withSelfThread({ length, conversation: true });
    world.build();
    const opening = world.refs().conversation[0].split('/').pop()!;

    test.use({
      world,
      settings: { unrollThreads: true, unrolledPostSelection: true, hoverToFocus: false },
      gmValues: {
        bluesky_state: JSON.stringify({
          seen: { [opening]: '2026-06-01T15:00:00.000Z' },
          feedHideRead: true,
          lastUpdated: '2026-06-01T15:00:00.000Z',
        }),
      },
    });

    test('down and up step through each post, the ring on that post alone', async ({ page }) => {
      // The arrows move as j and k do, without marking posts read: read posts are hidden here, so
      // a feed reload partway (on a slow machine) would take the thread away
      const feed = new FeedPage(page);
      const thread = new ThreadPage(page);
      // From the first post, either unroll can come last, depending on timing: both will do
      if (row === 'a later post') await expect(thread.proactiveRoot).toHaveCount(1);
      await expect(thread.unrolledPosts).toHaveCount(length - 1);
      await expect.poll(ringed(thread)).toEqual([1]);
      for (let n = 2; n <= length; n++) {
        await feed.pressKey('ArrowDown');
        await expect.poll(ringed(thread)).toEqual([n]);
      }
      await feed.pressKey('ArrowDown');
      await expect(thread.unrolledItem).toHaveClass(/item-selection-inactive/);
      await expect.poll(ringed(thread)).toEqual([]);
      // Back in from below: at the last post. Going back in scrolls the page too, so wait before
      // each press: one while the page still scrolls only brings the selected post into view
      for (let n = length; n >= 1; n--) {
        await scrollingStopped(page);
        await feed.pressKey('ArrowUp');
        await expect.poll(ringed(thread)).toEqual([n]);
      }
    });
  });
}

test.describe('a thread shown from a later post, without unrolled post selection', () => {
  test.use({
    world: worldBuilder().withAccounts().withFeed(3).withSelfThread({ length: THREAD_LENGTH }),
    settings: { unrollThreads: true, unrolledPostSelection: false, hoverToFocus: false },
    gmValues: {
      bluesky_state: JSON.stringify({
        filter: 'radiator',
        seen: {},
        lastUpdated: '2026-06-01T15:00:00.000Z',
      }),
    },
  });

  // The item is one post to j/k, and to the read state: its own, not the thread's first.
  test('keeps the ring around the whole item', async ({ page }) => {
    const thread = new ThreadPage(page);
    await expect(thread.proactiveRoot).toHaveCount(1);
    await expect.poll(ringed(thread)).toEqual(['item']);
  });
});

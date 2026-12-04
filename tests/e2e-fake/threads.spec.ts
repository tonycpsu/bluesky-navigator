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
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { ThreadPage } from '../shared/pages/ThreadPage';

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

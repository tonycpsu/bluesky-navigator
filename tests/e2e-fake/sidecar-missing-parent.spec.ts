/**
 * The replies sidecar of a reply whose parent is gone, against the fake Bluesky.
 *
 * For a deleted parent, getPostThread sends a `parent` that holds no post (notFoundPost; a blocked
 * one, blockedPost, holds none either). The reply's own replies must still show, rather than the
 * loading skeleton forever.
 */

import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';

const ANSWER = 'An answer to something deleted since.';

const world = () =>
  worldBuilder()
    .withAccounts(4)
    .withFeed(2)
    .withEdit((built, refs) => {
      const add = (author: string, minutesAgo: number, text: string, more = {}) =>
        built.addPost({ author: `${author}.test`, minutesAgo, text, timeline: false, ...more });
      const parent = add('orla', 300, 'Deleted since.', { replyTo: refs.feed[0] });
      const answer = add('tobias', 290, ANSWER, { replyTo: parent });
      // Home leaves out a reply whose parent is gone, unless someone reposted it
      built.addRepost({ by: 'sunita.test', uri: answer, minutesAgo: 260 });
      add('sunita', 280, 'First reply to the answer.', { replyTo: answer });
      add('pellmill', 270, 'Second reply to the answer.', { replyTo: answer });
      built.posts.delete(parent);
      return {};
    });

for (const style of ['Fixed', 'Inline']) {
  test.describe(`${style} sidecar`, () => {
    test.use({
      world: world(),
      settings: { showReplySidecar: true, fixedSidecar: style, hoverToFocus: false },
    });

    test('shows the replies to a post whose parent was deleted', async ({ page }) => {
      const feed = new FeedPage(page);
      const answer = page.locator('[data-testid^="feedItem-by-"]', { hasText: ANSWER });
      await expect(answer).toBeVisible();
      await expect.poll(() => feed.getSelectedIndex()).toBeGreaterThanOrEqual(0);
      await expect(async () => {
        if (!(await answer.evaluate((el) => el.classList.contains('item-selection-active')))) {
          await feed.pressKey('j');
        }
        await expect(answer).toHaveClass(/item-selection-active/, { timeout: 500 });
      }).toPass({ timeout: 10_000 });

      const sidecar = page.locator(
        style === 'Fixed' ? '#fixed-sidecar-panel' : '.sidecar-replies:not(#fixed-sidecar-panel *)'
      );
      await expect(sidecar.getByText('First reply to the answer.')).toBeVisible();
      await expect(sidecar.locator('.sidecar-post')).toHaveCount(2);
      await expect(page.locator('.sidecar-skeleton')).toHaveCount(0);
    });
  });
}

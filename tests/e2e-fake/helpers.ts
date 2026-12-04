import type { FeedPage } from '../shared/pages/FeedPage';

/** The N of the selected post's "(post N)" text, or null while nothing is selected. */
export const selectedNumber = (feed: FeedPage) => async () =>
  feed.page.evaluate(() => {
    const text = document.querySelector('.item-selection-active')?.textContent ?? '';
    const match = text.match(/\(post (\d+)\)/);
    return match ? Number(match[1]) : null;
  });

/** The numbers of the feed posts not hidden by the script (no `.filtered`), in DOM order. */
export const visiblePosts = (feed: FeedPage) => async () =>
  feed.page.evaluate(() =>
    [...document.querySelectorAll('[data-testid^="feedItem-by-"]')]
      .filter((el) => !el.closest('.filtered') && !el.classList.contains('filtered'))
      .map((el) => Number(el.textContent?.match(/\(post (\d+)\)/)?.[1]))
  );

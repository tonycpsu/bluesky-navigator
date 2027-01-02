/** What topics-bar.spec.ts and topics-list.spec.ts share: stored trends and mutes, and settings. */

import { expect, type Page } from '@playwright/test';
import { TRENDING_DID, timeAgo } from '../../tools/fake-bluesky/index.mjs';

export const TRENDING_KEY = 'bluesky_navigator_topic_trending';
export const MEMORY_KEY = 'bluesky_navigator_topic_memory';
export const ROUND_KEY = 'bluesky_navigator_topic_round';
export const DISMISSED_KEY = 'bluesky_navigator_topic_dismissed';
export const MUTES_KEY = 'bluesky_navigator_topic_mutes';
export const ANNOUNCED_KEY = 'bluesky_navigator_topic_announced';
export const TOPICS_KEY = 'bluesky_navigator_topic_watches';

export type Topic = {
  id: string;
  name: string;
  description?: string;
  category?: string;
  isNew?: boolean;
};

export const trendsValue = (topics: Topic[]) => ({
  version: 1,
  status: 'ok',
  trends: topics.map(({ id, name, description = '', category = '' }, i) => ({
    topicId: id,
    name,
    description,
    category,
    status: 'trending',
    link: `/profile/${TRENDING_DID}/feed/${id}`,
    startedAt: timeAgo(180),
    postCount: 10,
    rank: i + 1,
  })),
});
/** The stored mutes, changed `minutesAgo`; those of `unmuted` ended then. */
export const mutesValue = (muted: string[], unmuted: string[] = [], minutesAgo = 1) => ({
  version: 1,
  mutes: Object.fromEntries(
    [...muted, ...unmuted].map((topicId) => [
      topicId,
      {
        topicId,
        name: topicId,
        description: '',
        category: '',
        mutedAt: timeAgo(muted.includes(topicId) ? minutesAgo : 60),
        updatedAt: timeAgo(minutesAgo),
        removedAt: muted.includes(topicId) ? null : timeAgo(minutesAgo),
        clearedAt: null,
        lastActiveAt: null,
      },
    ])
  ),
});

/** GM values with these trends, by rank, as the last round left them. */
export const trending = (...topics: Topic[]) => ({
  [TRENDING_KEY]: JSON.stringify(trendsValue(topics)),
  [MEMORY_KEY]: JSON.stringify({
    version: 1,
    ids: Object.fromEntries(
      topics.map(({ id, isNew }) => {
        const firstSeenAt = timeAgo(isNew ? 30 : 600);
        return [id, { firstSeenAt, lastSeenAt: timeAgo(1) }];
      })
    ),
    pending: [],
  }),
  // The next round is 9 minutes away
  [ROUND_KEY]: JSON.stringify({ startedAt: Date.parse(timeAgo(1)), tabId: 'closed' }),
});

/** Store a value as another tab would, and have this page read it. */
export const storeElsewhere = (page: Page, key: string, value: object) =>
  page.evaluate(
    ([name, text]) => {
      (window as unknown as { GM_setValue(k: string, v: string): void }).GM_setValue(name, text);
      document.dispatchEvent(new Event('visibilitychange'));
    },
    [key, JSON.stringify(value)] as const
  );

/** Change settings in the script's own dialog, on Home. */
export async function changeSettings(page: Page, values: Record<string, boolean | string>) {
  await page.keyboard.press('Alt+.');
  const modal = page.locator('.config-modal');
  await modal.getByRole('tab', { name: 'Topics' }).click();
  for (const [name, value] of Object.entries(values)) {
    const input = modal.locator(`[name="${name}"]`);
    if (typeof value === 'boolean') await input.setChecked(value);
    else if (await input.evaluate((el) => el.matches('select'))) await input.selectOption(value);
    else await input.fill(value);
  }
  await modal.getByRole('button', { name: /Save/i }).click();
  await expect(modal).toBeHidden();
}

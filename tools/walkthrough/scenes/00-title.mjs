/* global URLSearchParams */

// The opening title card.

const params = new URLSearchParams({
  title: 'Bluesky Navigator',
  line: 'Keyboard navigation, read tracking and more for bsky.app',
});

export default {
  id: 'title',
  title: 'Bluesky Navigator',
  chapter: true,
  // A card, not the feed: record.mjs opens this instead of https://bsky.app/.
  url: `https://bsky.app/__walkthrough/card?${params}`,
  setup() {},
  async run({ page, ov }) {
    await page.waitForTimeout(ov.wait(4000));
  },
};

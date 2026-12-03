/* global URLSearchParams */

// The closing card.

const params = new URLSearchParams({
  title: 'Bluesky Navigator',
  line: 'Install: github.com/tonycpsu/bluesky-navigator',
});

export default {
  id: 'outro',
  title: 'Install',
  chapter: false,
  url: `https://bsky.app/__walkthrough/card?${params}`,
  setup() {},
  async run({ page, ov }) {
    await page.waitForTimeout(ov.wait(4000));
  },
};

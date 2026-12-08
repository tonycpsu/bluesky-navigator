// Most-blocked accounts: authors on Skylens' most-blocked lists (all-time and last 24 hours) get
// their handle marked in the feed, in colors set in the Most Blocked settings tab. The lists are
// answered by the fake (fake-bluesky/fake/skylens.mjs) from the invented world: two invented
// accounts are on them. The scene keeps its old id, `clearsky`, so links to `#clearsky` work.

const ALL_TIME = 'rafferty.test';
const RECENT = 'calder.test';
const POSTS = [
  [RECENT, 3, 'Starting a 40-post thread on why my opinions are correct. Mute me now if you must.'],
  [ALL_TIME, 7, 'Reply if you agree. Reply if you don’t. Replying is the point.'],
];

// The script's defaults (src/components/ConfigModal.js, Most Blocked tab): Background style,
// #ff8080 for the all-time list and #cc4040 for the last-24-hours one.
const ALL_COLOR = 'rgb(255, 128, 128)';
const RECENT_COLOR = 'rgb(204, 64, 64)';

export default {
  id: 'clearsky',
  title: 'Most-blocked accounts',
  intro: 'Spot accounts that many people block, from Skylens’ public lists',
  chapter: true,
  // "Mark most-blocked accounts" is on by default (ConfigModal.js); the shared settings turn it
  // off for the other scenes, so this scene puts the default back.
  settings: { clearskyEnabled: true },
  setup(world) {
    for (const [author, minutesAgo, text] of POSTS) {
      world.addPost({ author, minutesAgo, text, repostCount: 0, quoteCount: 0, timeline: true });
    }
    world.skylens.all.push({ handle: ALL_TIME, blockCount: 4210 });
    world.skylens.recent.push({ handle: RECENT, blockCount: 312 });
  },
  async run({ page, ov }) {
    await page.locator('body.bsky-nav-feed-ready .item-selection-active').waitFor({
      timeout: 30_000,
    });
    // The script colors the author's name link once the lists are in and the handle is
    // resolved (src/handlers/ItemHandler.js, applyBlockStatusWithDid).
    const marked = (handle, color) =>
      page
        .waitForFunction(
          ({ handle, color }) => {
            const item = document.querySelector(`[data-testid="feedItem-by-${handle}"]`);
            // bsky.app has two such links, the name and the handle; the style goes on both.
            const links = [...(item?.querySelectorAll('a[aria-label="View profile"]') ?? [])];
            return links.some((link) => window.getComputedStyle(link).backgroundColor === color);
          },
          { handle, color },
          { timeout: 15_000 }
        )
        .catch(() => {
          throw new Error(`${handle} was never marked ${color}`);
        });
    await marked(RECENT, RECENT_COLOR);
    await marked(ALL_TIME, ALL_COLOR);
    await page.waitForTimeout(ov.wait(800));

    const item = (handle) => page.locator(`[data-testid="feedItem-by-${handle}"]`).first();
    await ov.showAnnotation(
      page,
      'Authors on Skylens’ most-blocked lists have their handle marked in color',
      3200
    );
    await ov.spotlightWith(
      page,
      item(ALL_TIME),
      'On the all-time most-blocked list: light red',
      2800,
      { scrim: false }
    );
    await ov.spotlightWith(page, item(RECENT), 'On the last-24-hours list: dark red', 2800, {
      scrim: false,
    });

    // The Most Blocked tab: the switch and the style and color of each list's mark.
    await ov.pressKey(page, 'Alt+.', 'Alt+.: open the settings window');
    const modal = page.locator('.config-modal');
    await modal.waitFor({ state: 'visible', timeout: 5000 });
    await ov.hoverAndClick(page, modal.locator('.config-tab[data-tab="Most Blocked"]'));
    const panel = modal.locator('.config-panel.active[data-panel="Most Blocked"]');
    await panel.waitFor({ timeout: 5000 });
    await ov.spotlightWith(
      page,
      panel,
      'The Most Blocked settings: on by default, with a style and color for each list',
      3500,
      { scrim: false }
    );
    await ov.pressKey(page, 'Escape', 'Esc: close the settings window');
    await modal.waitFor({ state: 'detached', timeout: 5000 }).catch(async () => {
      await modal.waitFor({ state: 'hidden', timeout: 2000 });
    });
    await page.waitForTimeout(ov.wait(800));
  },
};

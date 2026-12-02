// The settings window: opened with Alt+., a tour of a few of its tabs, closed with Esc.

export default {
  id: 'settings',
  title: 'Settings',
  intro: 'Where features are turned on and off, and tuned',
  chapter: true,
  // The shared base is the script's defaults plus the fake login, which is what the tour shows.
  setup() {},
  async run({ page, ov }) {
    await page.locator('body.bsky-nav-feed-ready .item-selection-active').waitFor({
      timeout: 30_000,
    });
    await page.waitForTimeout(ov.wait(1000));

    // Alt+. opens the config modal (src/handlers/Handler.js:83-85); the status bar's
    // preferences icon does too (src/components/UIManager.js:120-123). The window's title is
    // "Settings" (src/components/ConfigModal.js:946).
    await ov.pressKey(
      page,
      'Alt+.',
      'Alt+.: open the settings window (the preferences icon in the status bar does too)'
    );
    const modal = page.locator('.config-modal');
    await modal.waitFor({ state: 'visible', timeout: 5000 });
    await page.waitForTimeout(ov.wait(800));

    // Tabs, named as the window labels them (ConfigModal.js, CONFIG_SCHEMA keys).
    const tab = (name) => modal.locator(`.config-tab[data-tab="${name}"]`);
    const panel = (name) => modal.locator(`.config-panel.active[data-panel="${name}"]`);
    const visit = async (name, caption, ms = 3500) => {
      await ov.hoverAndClick(page, tab(name));
      await panel(name).waitFor({ timeout: 5000 });
      await ov.showAnnotation(page, caption, 0);
      await page.waitForTimeout(ov.wait(ms));
    };

    await ov.showAnnotation(page, 'The settings are grouped in tabs down the left', 0);
    await page.waitForTimeout(ov.wait(2200));
    await visit('Display', 'Display: post width, timestamp format, layout, and more');
    await visit('Feed Map', 'Feed Map: its position, style, size and color theme');
    await visit(
      'Threads & Sidecar',
      '“Unroll threads” and “Show replies sidecar” (both off by default) are in Threads & Sidecar',
      4500
    );
    await visit('Rules', 'Rules: the filter rules used for filtering posts');

    // State Sync (beta; README "Remote State Sync (beta)", doc/remote_state.md): off by default
    // and left that way; no server is configured or contacted. It syncs the seen (read) entries
    // and the rest of the script's state except the filter and rules, timeouts included
    // (src/StateManager.js, remoteStateFields), to a SurrealDB database.
    await visit(
      'State Sync',
      'State Sync (beta, off by default): read state and timeouts, carried across browsers through a SurrealDB database you set up',
      5000
    );

    // The AT Protocol tab: only the fake service and demo.test, and the password masked.
    await visit(
      'AT Protocol',
      'AT Protocol: service, handle and App Password (masked), used by the replies sidecar, unrolled threads and watched-thread checks',
      5500
    );
    const password = panel('AT Protocol').locator('input[name="atprotoPassword"]');
    if ((await password.getAttribute('type')) !== 'password') {
      throw new Error('the app password field is not masked');
    }

    await ov.hideAnnotation(page);
    await ov.pressKey(page, 'Escape', 'Esc: close the settings window');
    await modal.waitFor({ state: 'detached', timeout: 5000 }).catch(async () => {
      await modal.waitFor({ state: 'hidden', timeout: 2000 });
    });
    await page.waitForTimeout(ov.wait(1000));
  },
};

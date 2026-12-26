/**
 * Real-server smoke suite: the script under real Tampermonkey, on the real bsky.app, with the
 * test account from tests/.env. Everything else is tested against the fake Bluesky
 * (tests/e2e-fake); this only checks what the fake can't: that the built script loads under
 * Tampermonkey, drives the real bsky.app page, and logs in to the real bsky.social with an
 * App Password.
 *
 * Rules for these tests:
 *  - Nothing depends on what the account's feed holds or on the profile's read marks. They
 *    assert presence and relative movement only.
 *  - Nothing writes to the account: no likes, reposts, posts, follows or settings sync. The
 *    script's own settings and read marks live in Tampermonkey's storage in the test profile
 *    (tests/user-data-firefox), never on the server. The only server calls the script makes
 *    are reads, and the App Password login (createSession), which opens a session and changes
 *    no account data.
 *  - Run with `npm run test:real` (serial, headed Firefox). Not part of `npm test`.
 */

import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures/index.js';
import { FeedPage } from '../shared/pages/FeedPage.js';
import { ThreadPage } from '../shared/pages/ThreadPage.js';
import { describePageState } from '../shared/pageState.js';

const SERVICE = 'https://bsky.social';

type Setting = { tab: string; name: string; value: string | boolean };

/**
 * Hide-read must be off, or a profile with read marks left over from an earlier run could hide
 * the first post. The script has no way to clear read marks from the page, and with hide-read
 * off they only change a post's styling, so this is the whole reset. The `"` key toggles it;
 * the toolbar's filter indicator says which way it is set.
 */
async function showReadPosts(feed: FeedPage): Promise<void> {
  const indicator = feed.page.locator('#filterIndicator');
  await expect(indicator).toHaveAttribute('title', /currently (all|unread)/);
  if ((await indicator.getAttribute('title'))?.includes('currently unread')) {
    await feed.pressKey('"');
    await expect(indicator).toHaveAttribute('title', /currently all/);
  }
}

/** Open the script's settings (Alt+.) and wait for the modal. */
async function openSettings(feed: FeedPage) {
  await feed.pressKey('Alt+.');
  const modal = feed.page.locator('.config-modal');
  await expect(modal).toBeVisible();
  return modal;
}

/**
 * Set script settings through the settings modal, save, and reload so the script starts with
 * them (it reads its API credentials once, at start). With `force` false, a modal that already
 * holds every value is closed without saving and the page is left alone. The App Password
 * comes from the environment and is never logged.
 */
async function applySettings(
  page: Page,
  feed: FeedPage,
  settings: Setting[],
  { force = false } = {}
): Promise<void> {
  const modal = await openSettings(feed);
  let changed = force;
  for (const { tab, name, value } of settings) {
    await modal.locator(`button.config-tab[data-tab="${tab}"]`).click();
    const input = modal.locator(`[name="${name}"]`);
    if (typeof value === 'boolean') {
      if ((await input.isChecked()) !== value) {
        await input.setChecked(value);
        changed = true;
      }
    } else if ((await input.inputValue()) !== value || force) {
      // Clear first: the modal records a change only on a `change` event, and filling in the
      // value the field already holds fires none, so Save would write nothing.
      await input.fill('');
      await input.fill(value);
      changed = true;
    }
  }
  if (!changed) {
    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();
    return;
  }
  await modal.getByRole('button', { name: /Save/i }).click();
  await expect(modal).toBeHidden();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await feed.waitForReady();
  await showReadPosts(feed);
}

const appPasswordSettings = (): Setting[] => {
  const identifier = process.env.BSKY_IDENTIFIER;
  const password = process.env.BSKY_APP_PASSWORD;
  if (!identifier || !password) throw new Error('Missing BSKY_IDENTIFIER or BSKY_APP_PASSWORD');
  return [
    { tab: 'AT Protocol', name: 'atprotoService', value: SERVICE },
    { tab: 'AT Protocol', name: 'atprotoIdentifier', value: identifier },
    { tab: 'AT Protocol', name: 'atprotoPassword', value: password },
  ];
};

const sidecarSettings = (): Setting[] => [
  ...appPasswordSettings(),
  { tab: 'Threads & Sidecar', name: 'showReplySidecar', value: true },
];

/**
 * Wait for the replies sidecar to hold the selected post's thread. A post without replies leaves
 * the panel blank, but only a thread that was read puts this element, with the post's id, in it.
 */
async function expectSidecarLoaded(page: Page, feed: FeedPage): Promise<void> {
  const thread = new ThreadPage(page);
  // The panel may be remembered as closed from an earlier run; t toggles it.
  const opened = await expect(thread.panel)
    .toHaveClass(/visible/, { timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  if (!opened) await feed.pressKey('t');
  await expect(thread.panel).toHaveClass(/visible/);
  await expect(thread.panel.locator('.sidecar-replies[id^="sidecar-replies-"]')).toBeAttached({
    timeout: 20000,
  });
  await expect(thread.panel.locator('.sidecar-skeleton')).toHaveCount(0);
  await expect(page.locator('.bsky-nav-status-toast-error')).toHaveCount(0);
}

/** The script's own log lines saying its API login failed, from now on. */
function collectLoginFailures(page: Page): string[] {
  const failures: string[] = [];
  page.on('console', (msg) => {
    if (msg.text().includes('Bluesky API login failed')) failures.push(msg.text());
  });
  return failures;
}

/**
 * Fail fast if the profile syncs state to a remote service: j and `"` would then push read
 * marks and settings there. Only reads the settings modal; changes nothing.
 */
async function expectStateSyncOff(page: Page, feed: FeedPage): Promise<void> {
  const modal = await openSettings(feed);
  await modal.locator('button.config-tab[data-tab="State Sync"]').click();
  const enabled = await modal.locator('[name="stateSyncEnabled"]').isChecked();
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  if (enabled) {
    throw new Error(
      'The test profile has "Enable cloud sync" (State Sync) on, so these tests would push ' +
        'read marks and settings to the sync service. Turn it off in the profile (tests/user-data-firefox).'
    );
  }
}

test.describe('real-server smoke', () => {
  let feed: FeedPage;

  test.beforeEach(async ({ authenticatedPage: page }) => {
    feed = new FeedPage(page);
    await feed.waitForReady();
    await expectStateSyncOff(page, feed);
    await showReadPosts(feed);
  });

  // The job keeps no screenshots (they could show login values), so say what was on the page
  test.afterEach(async ({ authenticatedPage: page }, testInfo) => {
    if (testInfo.status === testInfo.expectedStatus) return;
    const state = await describePageState(page).catch((error: Error) => error.message);
    console.log(`[Page state after "${testInfo.title}" failed]\n${state}`);
  });

  test('the logged-in home feed appears', async ({ authenticatedPage: page }) => {
    await expect(page.locator('[data-testid="homeScreenFeedTabs"]')).toBeVisible();
    await expect(feed.feedItems.first()).toBeVisible();
  });

  // On the feed the script shows #statusBar; the global statusbar is hidden there by design.
  test("the script's statusbar appears (the script loads under Tampermonkey)", async ({
    authenticatedPage: page,
  }) => {
    await expect(page.locator('#statusBar')).toBeVisible();
  });

  test('j then k moves the selection down and back', async () => {
    expect(
      await feed.feedItems.count(),
      "precondition: the test account's home feed needs at least 2 posts"
    ).toBeGreaterThanOrEqual(2);
    await feed.pressKey('Home');
    await expect.poll(() => feed.getSelectedIndex()).not.toBeNull();
    const start = (await feed.getSelectedIndex())!;

    // The posts are whatever the account's feed holds now, some taller than the view
    expect(await feed.pressUntilMoved('j')).toBeGreaterThan(start);
    expect(await feed.pressUntilMoved('k')).toBe(start);
    await expect(feed.selectedPost).toHaveCount(1);
  });

  test("the replies sidecar loads the selected post's replies through the script's API client", async ({
    authenticatedPage: page,
  }) => {
    const loginFailures = collectLoginFailures(page);
    await applySettings(page, feed, sidecarSettings());
    await feed.pressKey('Home');
    await expectSidecarLoaded(page, feed);
    // The script logs a failed login
    expect(loginFailures).toEqual([]);
  });

  test('an App Password in settings logs the script in', async ({ authenticatedPage: page }) => {
    const loginFailures = collectLoginFailures(page);
    const sessionStatuses: number[] = [];
    page.on('response', (res) => {
      if (res.url().includes('com.atproto.server.createSession'))
        sessionStatuses.push(res.status());
    });

    // Clear and re-enter the credentials even if they are already stored, so the save really
    // writes them, then restart the script so it logs in from them.
    await applySettings(page, feed, sidecarSettings(), { force: true });

    // A failed login is logged by the script. (Whether the request is visible to Playwright
    // depends on how Tampermonkey makes it, so a missing createSession is not a failure; any
    // that is seen must have succeeded.)
    expect(loginFailures).toEqual([]);
    for (const status of sessionStatuses) expect(status).toBe(200);

    // A session is what lets the script read threads: with no login, the sidecar's thread
    // request is refused and the panel never fills.
    await feed.pressKey('Home');
    await expectSidecarLoaded(page, feed);
  });
});

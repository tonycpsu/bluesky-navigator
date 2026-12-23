/**
 * Playwright fixtures for the fake-backed projects (`fake`, `fake-firefox`).
 *
 * Every test gets a fresh browser context in which bsky.app's own frontend loads from the
 * internet, every API, CDN and link-card request is answered by the fake Bluesky
 * (tools/fake-bluesky) from an invented world, the page's clock starts at FAKE_NOW, the user is
 * already logged in as demo.test, and the built userscript (tests/.fake-build, made by
 * tests/fake-setup.mjs) is injected with GM_* stand-ins. No Tampermonkey, no credentials.
 *
 * A test fails afterwards if a request was blocked, the fake answered an error it shouldn't (or
 * crashed), the fake saw an XRPC method it doesn't know, or the page threw.
 *
 * Options (`test.use`):
 *   world     a worldBuilder() chain (default: withAccounts().withFeed(5)). Pass the builder
 *             itself, not a callback (Playwright treats a function option as a fixture) and not a
 *             World: the fake mutates its world, so each test builds a fresh one from the builder.
 *   settings  script config overrides, merged into scriptSettings()
 *   gmValues  extra GM values (read marks, state) seeded per test
 *   startPath the path opened first (default "/")
 *   mobile    a phone-size touch context (390x844); default false
 *   betaChannel  bsky.app's beta channel (its Settings > Beta features) on: demo.test's
 *             preferences say isBetaUser (also cached in the page's localStorage, as bsky.app
 *             does), and GrowthBook answers with the features bsky.app turns on for beta users,
 *             among them its virtualized web list (which the script turns off unless its
 *             allowBskyListVirtualization setting is on). Default: on when FAKE_BETA_CHANNEL=1,
 *             so the whole suite can be run on it (npm run test:fake-beta)
 *   unseenNuxs  bsky.app announcements ("NUXs", ids from KNOWN_NUXS in the fake) to leave unseen,
 *             or true for all; by default demo.test has seen them all, so none covers the page
 *   lateInjection  run the script only once bsky.app has rendered a feed item, as a script
 *             manager that injects late would: 'always', 'first-load' (the tab's first load
 *             only) or 'none' (default: at document-start)
 *   persistGm keep the script's GM values across the tab's page loads (reloads, full
 *             navigations), as a real script manager does; default false: every load starts
 *             again from the seeded values
 *   sharedGm  share the script's GM values between the tabs of the context (`fake.openTab`), as a
 *             real script manager does; they last across page loads too. Default false
 *   expectHarnessFailure  for testing the harness itself: the test passes only if the
 *             collected problems include this text (instead of failing because there are any)
 *
 * On a failure, a screenshot of the page is attached before the context closes.
 */

import { test as base, type BrowserContext, type Page } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  FAKE_NOW,
  FAKE_PDS,
  World,
  createFakeBluesky,
  installRoutes,
  scriptSettings,
  sessionInitScript,
  userscriptInitScript,
  worldBuilder,
} from '../../tools/fake-bluesky/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUILD_DIR = path.join(path.dirname(__dirname), '.fake-build');

type Builder = ReturnType<typeof worldBuilder>;
export type Refs = ReturnType<Builder['refs']>;

export type FakeOptions = {
  world: Builder;
  settings: Record<string, unknown>;
  gmValues: Record<string, unknown>;
  startPath: string;
  mobile: boolean;
  betaChannel: boolean;
  unseenNuxs: string[] | true;
  lateInjection: 'none' | 'first-load' | 'always';
  persistGm: boolean;
  sharedGm: boolean;
  expectHarnessFailure: string | undefined;
};

export type Fake = {
  world: World;
  /** Stable URIs from the builder. */
  refs: Refs;
  /** XRPC methods the fake didn't know (live; fails the test when not empty). */
  unknown: string[];
  /** Everything that will fail the test after it ends, so far. */
  problems: () => string[];
  /** A copy of the GM values the script has stored now (window.__fakeGm.dump()). */
  gm: () => Promise<Record<string, unknown>>;
  /** How many times the page has loaded a document so far (the first goto included). */
  pageLoads: () => number;
  /**
   * Another tab of the same browser, opened at `path`, once the script has started there. The
   * tabs' clocks move together. Their GM values are shared only with the `sharedGm` option.
   */
  openTab: (path: string) => Promise<Page>;
  /**
   * Another device: a new browser context on the same fake world, logged in as the same
   * account, with its own GM values (the test's settings plus `gmValues`, e.g. records another
   * device synced) and its clock at `time` (default: the first page's clock now). It opens
   * `path` and waits for the script to start. Closed with the test; its problems fail the test.
   */
  openDevice: (options: {
    path: string;
    gmValues?: Record<string, unknown>;
    time?: number;
  }) => Promise<Page>;
};

type Sources = { scriptSource: string; jquerySource: string; jqueryUiSource: string };

function readSources(): Sources {
  const read = (file: string) => {
    const full = path.join(BUILD_DIR, file);
    if (!fs.existsSync(full)) {
      throw new Error(`${full} is missing; tests/fake-setup.mjs (the global setup) builds it`);
    }
    return fs.readFileSync(full, 'utf8');
  };
  return {
    scriptSource: read('bluesky-navigator.user.js'),
    jquerySource: read('requires/0.js'),
    jqueryUiSource: read('requires/1.js'),
  };
}

/**
 * The features bsky.app's GrowthBook config turns on for beta users, from the live page's
 * `bsky-app-config` bootstrap (2026-12): each has a rule forcing it on for the `isBetaUser`
 * attribute, which bsky.app sets from the account's `bskyAppStatePref.isBetaUser` preference.
 */
export const BETA_CHANNEL_FEATURES = [
  'web_list:virtualization:enable',
  'canonical_post_numbering:enable',
  'native_menus:enable',
  'post_view_counts:enable',
  'post_editing:enable',
];

/**
 * GrowthBook's answer (events.bsky.app/gb/...) for the beta channel: the features above shaped
 * like the real payload (off by default, a rule forcing each on for beta users).
 */
export function betaChannelRoute(url: string) {
  const { hostname, pathname } = new URL(url);
  if (hostname !== 'events.bsky.app' || !pathname.startsWith('/gb/')) return undefined;
  const features = Object.fromEntries(
    BETA_CHANNEL_FEATURES.map((key) => [
      key,
      {
        defaultValue: false,
        rules: [{ id: `fr_fake_${key}`, condition: { isBetaUser: true }, force: true }],
      },
    ])
  );
  return {
    status: 200,
    contentType: 'application/json',
    headers: { 'access-control-allow-origin': '*' },
    // GrowthBook keeps whichever payload is newer: this one must be newer than the page's own
    // bootstrap (real time, not the fake clock's FAKE_NOW)
    body: JSON.stringify({ status: 200, features, dateUpdated: new Date().toISOString() }),
  };
}

/**
 * bsky.app caches the account's `isBetaUser` preference in localStorage (its `account` storage,
 * key `bsky_account\<did>:isBetaUser`) and sets the GrowthBook attribute from it at startup,
 * before the preferences load: seed it as a returning beta user's browser has it.
 */
function betaUserStorageScript(did: string) {
  const key = JSON.stringify(`bsky_account\\${did}:isBetaUser`);
  return (
    `if (location.hostname === 'bsky.app') { try {` +
    ` if (localStorage.getItem(${key}) === null) localStorage.setItem(${key}, '{"data":true}');` +
    ` } catch (e) {} }`
  );
}

const errorText = (error: unknown) => (error as Error)?.stack || String(error);

type Harness = { page: Page; fake: Fake };

export const test = base.extend<
  FakeOptions & { fake: Fake; _harness: Harness },
  { sources: Sources }
>({
  world: [worldBuilder().withAccounts().withFeed(5), { option: true }],
  settings: [{}, { option: true }],
  gmValues: [{}, { option: true }],
  startPath: ['/', { option: true }],
  mobile: [false, { option: true }],
  betaChannel: [process.env.FAKE_BETA_CHANNEL === '1', { option: true }],
  unseenNuxs: [[], { option: true }],
  lateInjection: ['none', { option: true }],
  persistGm: [false, { option: true }],
  sharedGm: [false, { option: true }],
  expectHarnessFailure: [undefined, { option: true }],

  sources: [async ({}, use) => use(readSources()), { scope: 'worker' }],

  // The context, routes and failure checks live here; `fake` and `page` are its two halves.
  _harness: async (
    {
      browser,
      browserName,
      sources,
      world: option,
      settings,
      gmValues,
      startPath,
      mobile,
      betaChannel,
      unseenNuxs,
      lateInjection,
      persistGm,
      sharedGm,
      expectHarnessFailure,
    },
    use,
    testInfo
  ) => {
    if (option instanceof World || typeof (option as Builder)?.build !== 'function') {
      throw new Error(
        'the `world` option takes a worldBuilder() chain, not a World: the fake mutates its ' +
          "world, so a shared World would leak one test's likes and posts into the next"
      );
    }
    // A fresh world per test: build() constructs a new one every call.
    const world: World = option.build();
    const refs: Refs = option.refs();
    const fake = createFakeBluesky(world, {
      pdsOrigin: FAKE_PDS,
      betaUser: betaChannel,
      unseenNuxs,
    });
    const blocked: string[] = [];
    const fakeErrors: string[] = [];
    const pageErrors: string[] = [];

    const contexts: BrowserContext[] = [];
    // One device: a context with the fake's routes, the login and the script
    const newContext = async (deviceGmValues: Record<string, unknown>, time: number | string) => {
      const context = await browser.newContext({
        viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 720 },
        ...(mobile && { hasTouch: true }),
        // Firefox doesn't support isMobile.
        ...(mobile && browserName !== 'firefox' && { isMobile: true }),
        // Requests from a service worker would bypass the routes.
        serviceWorkers: 'block',
        locale: 'en-US',
        timezoneId: 'America/New_York',
      });
      contexts.push(context);
      // Playwright's clock also fakes requestAnimationFrame, which reorders the script's rAF-batched
      // DOM work against its timers (it hides the first feed). Keep the native rAF: the first init
      // script saves it before the clock's own runs, the one after the clock puts it back.
      await context.addInitScript({
        content: 'window.__fakeRaf = [window.requestAnimationFrame, window.cancelAnimationFrame];',
      });
      await context.clock.install({ time });
      await context.addInitScript({
        content:
          '[window.requestAnimationFrame, window.cancelAnimationFrame] = window.__fakeRaf;' +
          ' delete window.__fakeRaf;',
      });
      await installRoutes(context, fake, {
        world,
        onBlocked: (url: string) => blocked.push(url),
        onFakeError: (message: string) => fakeErrors.push(message),
        extraRoutes: betaChannel ? betaChannelRoute : undefined,
      });
      await context.addInitScript({ content: sessionInitScript(world) });
      if (betaChannel) await context.addInitScript({ content: betaUserStorageScript(world.me) });
      await context.addInitScript({
        content: userscriptInitScript({
          ...sources,
          gmValues: { ...scriptSettings({ overrides: settings }), ...deviceGmValues },
          lateInjection,
          persistGm,
          sharedGm,
        }),
      });
      return context;
    };
    const context = await newContext(gmValues, FAKE_NOW);
    const page = await context.newPage();
    page.on('pageerror', (error) => pageErrors.push(errorText(error)));
    let pageLoads = 0;
    page.on('request', (request) => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) pageLoads += 1;
    });

    const problems = () => {
      const found: string[] = [];
      if (fake.unknown.length) found.push(`unknown XRPC methods: ${fake.unknown.join(', ')}`);
      if (blocked.length) found.push(`blocked requests:\n  ${[...new Set(blocked)].join('\n  ')}`);
      if (fakeErrors.length) found.push(`fake errors:\n  ${[...new Set(fakeErrors)].join('\n  ')}`);
      if (pageErrors.length) found.push(`page errors:\n  ${pageErrors.join('\n  ')}`);
      return found;
    };

    // Of the test's page and of the tabs it opened beside it
    const attachScreenshots = async () => {
      for (const [i, tab] of context.pages().entries()) {
        const body = await tab.screenshot().catch(() => undefined);
        const name = tab === page ? 'screenshot' : `screenshot-tab-${i + 1}`;
        if (body) await testInfo.attach(name, { body, contentType: 'image/png' });
      }
    };

    try {
      await page.goto(new URL(startPath, 'https://bsky.app/').href);
      await page.locator('#bsky-navigator-global-statusbar').waitFor({ state: 'attached' });
      // The script's own ready state, and a first feed item in the DOM. Not a *visible* first
      // item: with hide-read on and the first posts read, it is hidden (`.filtered`), and is
      // only visible for a moment before the script hides it.
      await page.locator('body.bsky-nav-feed-ready').waitFor({ state: 'attached' });
      await page.locator('[data-testid^="feedItem-by-"]').first().waitFor({ state: 'attached' });
      // The toolbar is built on its own observer path, possibly after the feed is ready; on the
      // home feed, wait for it and its filter box so tests can use them at once.
      if (new URL(startPath, 'https://bsky.app/').pathname === '/') {
        await page.locator('#bsky-navigator-toolbar').waitFor({ state: 'attached' });
        await page.locator('#bsky-navigator-search').waitFor({ state: 'attached' });
      }
    } catch (error) {
      // A blocked request or a page error usually explains why the page never got ready.
      await attachScreenshots();
      await Promise.all(contexts.map((c) => c.close()));
      throw new Error(`the page never got ready: ${errorText(error)}\n${problems().join('\n')}`);
    }

    await use({
      page,
      fake: {
        world,
        refs,
        unknown: fake.unknown,
        problems,
        pageLoads: () => pageLoads,
        gm: () =>
          page.evaluate(() =>
            (window as unknown as { __fakeGm: { dump(): Record<string, unknown> } }).__fakeGm.dump()
          ),
        openTab: async (tabPath) => {
          const tab = await context.newPage();
          tab.on('pageerror', (error) => pageErrors.push(errorText(error)));
          await tab.goto(new URL(tabPath, 'https://bsky.app/').href);
          await tab.locator('#bsky-navigator-global-statusbar').waitFor({ state: 'attached' });
          return tab;
        },
        openDevice: async ({ path: devicePath, gmValues: deviceGm = {}, time }) => {
          const now = time ?? (await page.evaluate(() => Date.now()));
          const device = await newContext({ ...gmValues, ...deviceGm }, now);
          const devicePage = await device.newPage();
          devicePage.on('pageerror', (error) => pageErrors.push(errorText(error)));
          await devicePage.goto(new URL(devicePath, 'https://bsky.app/').href);
          await devicePage
            .locator('#bsky-navigator-global-statusbar')
            .waitFor({ state: 'attached' });
          return devicePage;
        },
      },
    });

    const found = problems();
    const failing =
      testInfo.status !== testInfo.expectedStatus || (found.length > 0 && !expectHarnessFailure);
    if (failing) await attachScreenshots();
    await Promise.all(contexts.map((c) => c.close()));
    if (expectHarnessFailure !== undefined) {
      if (!found.some((problem) => problem.includes(expectHarnessFailure))) {
        throw new Error(
          `expected a harness problem naming "${expectHarnessFailure}", got:\n${found.join('\n') || '(none)'}`
        );
      }
      return;
    }
    if (found.length) throw new Error(`fake-bluesky harness:\n${found.join('\n')}`);
  },

  fake: async ({ _harness }, use) => use(_harness.fake),
  page: async ({ _harness }, use) => use(_harness.page),
});

export { expect } from '@playwright/test';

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
 *   expectHarnessFailure  for testing the harness itself: the test passes only if the
 *             collected problems include this text (instead of failing because there are any)
 *
 * On a failure, a screenshot of the page is attached before the context closes.
 */

import { test as base, type Page } from '@playwright/test';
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
    const fake = createFakeBluesky(world, { pdsOrigin: FAKE_PDS });
    const blocked: string[] = [];
    const fakeErrors: string[] = [];
    const pageErrors: string[] = [];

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
    // Playwright's clock also fakes requestAnimationFrame, which reorders the script's rAF-batched
    // DOM work against its timers (it hides the first feed). Keep the native rAF: the first init
    // script saves it before the clock's own runs, the one after the clock puts it back.
    await context.addInitScript({
      content: 'window.__fakeRaf = [window.requestAnimationFrame, window.cancelAnimationFrame];',
    });
    await context.clock.install({ time: FAKE_NOW });
    await context.addInitScript({
      content:
        '[window.requestAnimationFrame, window.cancelAnimationFrame] = window.__fakeRaf;' +
        ' delete window.__fakeRaf;',
    });
    await installRoutes(context, fake, {
      world,
      onBlocked: (url: string) => blocked.push(url),
      onFakeError: (message: string) => fakeErrors.push(message),
      extraRoutes: undefined,
    });
    await context.addInitScript({ content: sessionInitScript(world) });
    await context.addInitScript({
      content: userscriptInitScript({
        ...sources,
        gmValues: { ...scriptSettings({ overrides: settings }), ...gmValues },
      }),
    });

    const page = await context.newPage();
    page.on('pageerror', (error) => pageErrors.push(errorText(error)));

    const problems = () => {
      const found: string[] = [];
      if (fake.unknown.length) found.push(`unknown XRPC methods: ${fake.unknown.join(', ')}`);
      if (blocked.length) found.push(`blocked requests:\n  ${[...new Set(blocked)].join('\n  ')}`);
      if (fakeErrors.length) found.push(`fake errors:\n  ${[...new Set(fakeErrors)].join('\n  ')}`);
      if (pageErrors.length) found.push(`page errors:\n  ${pageErrors.join('\n  ')}`);
      return found;
    };

    const attachScreenshot = async () => {
      const body = await page.screenshot().catch(() => undefined);
      if (body) await testInfo.attach('screenshot', { body, contentType: 'image/png' });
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
      await attachScreenshot();
      await context.close();
      throw new Error(`the page never got ready: ${errorText(error)}\n${problems().join('\n')}`);
    }

    await use({
      page,
      fake: {
        world,
        refs,
        unknown: fake.unknown,
        problems,
        gm: () =>
          page.evaluate(() =>
            (window as unknown as { __fakeGm: { dump(): Record<string, unknown> } }).__fakeGm.dump()
          ),
      },
    });

    const found = problems();
    const failing =
      testInfo.status !== testInfo.expectedStatus || (found.length > 0 && !expectHarnessFailure);
    if (failing) await attachScreenshot();
    await context.close();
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

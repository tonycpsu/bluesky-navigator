# E2E Tests on the Fake Bluesky Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run the Playwright e2e suite against the invented Bluesky built for the walkthrough video, so PR checks no longer depend on a real account's feed, read state or bsky.social's availability, and keep a small real-server smoke suite that runs off the PR path.

**Architecture:** Move the walkthrough's fake (world, XRPC handler, views, routes, session seed, GM stand-ins) into a shared module, `tools/fake-bluesky/`, that the walkthrough and the e2e suite both import. A new Playwright project, `fake`, launches a plain browser (no Tampermonkey), routes every request at the context level to the fake, seeds bsky.app's session in `localStorage`, and injects the built userscript with in-memory GM_* stand-ins seeded per test. Each test builds a small world with builders (`worldBuilder().withFeed(5).withSelfThread()`). The existing Firefox + Tampermonkey suite shrinks to about five smoke tests in a `real` project that runs nightly and on pushes to `main`.

**Tech Stack:** Playwright 1.65 (`@playwright/test`), Node 22 ESM (`.mjs` for the fake, TypeScript for specs), the existing walkthrough unit tests (`node --test`), GitHub Actions.

---

## Design

Decisions made with the owner:

1. Most e2e tests move to the fake. About five real-server smoke tests stay: login, script loads (statusbar appears), `j`/`k` selection, sidecar fetch through the script's own API client, and App Password/session handling. They run nightly and on `main`, never as a required PR check.
2. The fake is extracted from `tools/walkthrough/` into a shared module used by both. The walkthrough must keep recording identical output (same world, same routes, same harness rules).
3. Tests use small per-test worlds made by builders, not the walkthrough's 30-post world. The big world stays the walkthrough's, built on the same primitives.
4. Order of migration: the flaky specs first: navigation, read/hide-read, filters, unrolling/sidecar. The motivating failure: a CI run where 48 tests timed out because the real test account's first feed post had been hidden as read. The root cause is shared, persistent state: the Firefox profile (`tests/user-data-firefox`) keeps Tampermonkey's GM storage (read marks, hide-read toggle) across tests and runs, and the real feed changes under the tests.

### Firefox + Tampermonkey vs. injection (resolved)

**Question:** the e2e suite runs Firefox with the real Tampermonkey extension; the walkthrough runs Chromium with GM_* stand-ins injected by `addInitScript`. Would `context.route` plus the fake session work under Firefox + Tampermonkey, or do Tampermonkey's requests bypass Playwright's routing?

**How the script talks to the network** (read from `src/`):

- bsky.app's own calls (feed, threads, writes): made by the page's `fetch`. The existing `tests/e2e/markdown-links.spec.ts` already intercepts these with `page.route` under Firefox + Tampermonkey, so these are routable today.
- The script's own API client (`src/api.js`, `AtpAgent` with the default `fetch`), used for the sidecar, thread unrolling, handle resolution: the userscript sandbox's `fetch`.
- `GM_xmlhttpRequest`: remote state sync (`src/StateManager.js:305`, `:893`), the Clearsky `get-did` fallback (`src/handlers/ItemHandler.js:8206`), and the screenshot feature's image fetch (`src/handlers/ItemHandler.js:3567`, `cdn.bsky.app`).
- `window.fetch` in the markdown-links page hook (`src/main.js:83`): page fetch.

**Spike (run 2026-12-03, scratchpad, no credentials, real `tests/extensions/tampermonkey` 5.4.1 in Playwright's Firefox, headed):** a probe userscript (`@grant GM_xmlhttpRequest`, `@connect probe.test`) on a routed `https://example.com/` made three requests to the unresolvable host `probe.test`, with `context.route('**/*')` fulfilling `probe.test` with `FAKED`:

| Request from the userscript | Seen by `context.route`? | Result |
|---|---|---|
| plain `fetch()` (the script ran sandboxed: `unsafeWindow !== window`) | yes | `200 FAKED` |
| `GM_xmlhttpRequest` | **no** | network error (went to real DNS) |

A second probe, a bare WebExtension, showed the same split: a page-world fetch was routed, while a content-script fetch and a background-page fetch were not. So Tampermonkey's sandboxed `fetch` is routed only because Tampermonkey makes it in the page's context. That is version-specific behavior, not a guarantee, and `GM_xmlhttpRequest`, which runs in the extension's background, bypasses Playwright routing entirely.

**Consequences for Firefox + Tampermonkey on the fake:**

- bsky.app traffic and the script's `AtpAgent` calls can be faked with `context.route`. Good enough for most tests.
- Clearsky and screenshot image fetches would go to the real internet (or fail). Remote sync is off in tests anyway.
- Settings and state live in Tampermonkey's storage inside the persistent profile. There is no supported way to seed or reset them per test except driving the config UI, and persistent state across tests is exactly what caused the 48-test failure.
- The suite stays serial (one worker, one shared profile, fixed RDP port), headed under xvfb, with RDP extension install and a click-the-install-button script.

**Decision: use injection for the fake suite; keep Firefox + Tampermonkey only for the real smoke suite.**

- The `fake` project injects the script with the walkthrough's GM stand-ins (`browser/userscript.mjs`), whose `GM_xmlhttpRequest` goes through page `fetch` and is therefore routed. Every request is faked, GM values are seeded per test from a plain object and die with the page, so tests are isolated and can run in parallel (one browser context per test).
- Run it on Chromium first (the walkthrough proves the stack there; headless; no xvfb). A second `fake-firefox` project with the same injection is cheap to add (`addInitScript` and `context.route` both work in Firefox, which the spike's page-world fetch confirms for routing), and it keeps Firefox layout coverage. Make it non-blocking until it has a clean week.
- What injection does not cover: Tampermonkey's own sandbox and GM semantics, `@require` loading by a real manager, `@connect` permissions. The `real` smoke suite covers those.
- Rejected alternative: Firefox + Tampermonkey + `context.route`. It works for most calls but keeps the shared persistent profile, the serial runner and the RDP setup, and leaves `GM_xmlhttpRequest` unfaked.

---

## Global Constraints

- The walkthrough's output must not change. `node --test tools/walkthrough/test` passes after every task, and a `npm run walkthrough:record -- --scene smoke` run passes after Tasks 1 and 2.
- No real network from the `fake` project except bsky.app's page and static bundles (`bsky.app`, `web-cdn.bsky.app`), as in the walkthrough. Any other host, unknown XRPC method, page error or unexpected 4xx/5xx fails the test (reuse `installRoutes`' `onBlocked` and `onFakeError`).
- Never read `tests/.env` in the `fake` project; it must run with no credentials.
- No test may depend on another's state: fresh browser context, fresh world, fresh GM values per test.
- The `dist/` build is tracked; the fake suite builds the script to an ignored directory (as `walkthrough:build` does) and never writes `dist/`.
- Specs keep using `tests/shared/pages/*` page objects so moved tests read the same.
- US English in code, comments and docs.

## Review Focus

- Task 1's move: imports only, no behavior change; the walkthrough's tests and a smoke recording prove it.
- The builders produce worlds the fake accepts (every referenced image key has a vendored JPEG or the builder uses a key that does; every reply target exists).
- The read-state assertions: tests seed read marks through GM values, not by navigating, and assert from a known world.
- CI: the PR-required check is the `fake` project only; `real` cannot block a PR.

---

## Task 1: Extract the fake into `tools/fake-bluesky/`

**Files:**
- Move (with `git mv`): `tools/walkthrough/fake/*.mjs` to `tools/fake-bluesky/fake/`; `tools/walkthrough/world/{ids,images,world,content}.mjs` to `tools/fake-bluesky/world/`; `tools/walkthrough/browser/{route,session,userscript,settings}.mjs` to `tools/fake-bluesky/browser/`; `tools/walkthrough/assets/` to `tools/fake-bluesky/assets/`; `tools/walkthrough/ENDPOINTS.md` to `tools/fake-bluesky/ENDPOINTS.md`.
- Move the matching unit tests (`route`, `views`, `world`, `xrpc`, `userscript`, `settings`, `images`) to `tools/fake-bluesky/test/`.
- Modify: `tools/walkthrough/record.mjs`, `recon.mjs`, `scenes/*.mjs`, remaining tests: import from `../fake-bluesky/...`.
- Create: `tools/fake-bluesky/index.mjs` (re-exports), `tools/fake-bluesky/README.md` (what moved from the walkthrough README's "How it works").

Keep `cards/` and the `page-card` route with the walkthrough: give `installRoutes` an optional `extraRoutes` hook (`(url) => answer | undefined`) and have the walkthrough pass its card handler, so the shared router has no walkthrough-only paths. `walkthroughSettings` stays in the walkthrough as a thin wrapper over a new shared `scriptSettings({ pds, overrides })`. `content.mjs` (the walkthrough's big world) can stay in the walkthrough if `images.test.mjs` and `world.test.mjs` are split accordingly; decide by what each test reads.

**Interfaces (`tools/fake-bluesky/index.mjs`):**

```js
export { createFakeBluesky } from './fake/xrpc.mjs';
export { installRoutes, classifyRequest, EXPECTED_ERRORS } from './browser/route.mjs';
export { sessionInitScript, FAKE_PDS } from './browser/session.mjs';
export { userscriptInitScript, parseHeader } from './browser/userscript.mjs';
export { scriptSettings } from './browser/settings.mjs';
export { World, WALKTHROUGH_NOW as FAKE_NOW, timeAgo, facet, textFacets } from './world/world.mjs';
```

(`World` must be exported; today only `createWorld` is.)

- [ ] Move files with `git mv` so history follows; update imports.
- [ ] Add the `extraRoutes` hook and move the card route behind it; add a unit test in `test/route.test.mjs` that `classifyRequest('https://bsky.app/__walkthrough/card')` is `'page'` in the shared router and that the walkthrough's hook answers it.
- [ ] Run `node --test tools/fake-bluesky/test tools/walkthrough/test`: all pass.
- [ ] Run `npm run walkthrough:build && npm run walkthrough:record -- --scene smoke`: passes; `git status --porcelain dist/` is empty.
- [ ] Update `.github/workflows/walkthrough.yml` path filters (if any) to include `tools/fake-bluesky/**`.

## Task 2: World builders

**Files:**
- Create: `tools/fake-bluesky/world/builders.mjs`, `tools/fake-bluesky/test/builders.test.mjs`
- Modify: `tools/walkthrough/world/world.mjs` `createWorld()` to use the builder for the base accounts if it reads better (optional; output must match).

**Interface:**

```js
// Every builder method returns the builder; build() returns a World with world.me = demo.test.
export function worldBuilder(): {
  withAccounts(n = 3): this,              // followed *.test accounts with vendored avatars
  withFeed(n = 5, opts?: { minutesApart?: number }): this, // n text posts, newest first
  withSelfThread(opts?: { author?: string, length?: number, firstInFeed?: boolean }): this,
  withReplies(postIndex: number, n: number): this,
  withRepost(postIndex: number, by?: string): this,
  withQuote(postIndex: number): this,
  withLink(postIndex: number): this,       // external embed + cardyb link card
  withMutedWord(word: string): this,       // for filter tests
  build(): World,
  /** Stable handles for assertions: post URIs in feed order, thread URIs, etc. */
  refs(): { feed: string[], selfThread?: string[], ... },
};
```

`withSelfThread({ firstInFeed: false })` reproduces the case fixed in 5a137f17 (thread whose first post is not in the feed).

- [ ] Write `builders.test.mjs` first: each builder's world answers `app.bsky.feed.getTimeline` through `createFakeBluesky` with the expected count and order; self-thread replies chain; every image key resolves via `imageJpeg`.
- [ ] Implement on `World.addAccount/addPost/addReplies/addRepost`.
- [ ] `node --test tools/fake-bluesky/test` passes.

## Task 3: The `fake` Playwright fixture and project

**Files:**
- Create: `tests/fixtures/fake.ts` (fixture), `tests/fake-setup.mjs` (global setup: build the script once to `tests/.fake-build/` with `vite build --outDir tests/.fake-build`), `tests/e2e-fake/` (spec directory)
- Modify: `tests/playwright.config.ts` (add projects, see below), `.gitignore` (`tests/.fake-build/`), `package.json` (scripts)

**Fixture interface:**

```ts
type FakeOptions = {
  world: World | ((b: ReturnType<typeof worldBuilder>) => unknown); // default: withAccounts().withFeed(5)
  settings: Record<string, unknown>;   // script config overrides, merged into scriptSettings
  gmValues: Record<string, unknown>;   // extra GM values (read marks, state) seeded per test
  startPath: string;                   // default "/"
};
export const test: TestType<{ page: Page; fake: { world: World; refs: Refs; unknown: string[] } } & FakeOptions, {}>;
```

Per test: new `browser.newContext()` with clock installed at `FAKE_NOW`; `installRoutes(context, createFakeBluesky(world, { pdsOrigin: FAKE_PDS }), { world, onBlocked, onFakeError })` collecting failures; `addInitScript(sessionInitScript(world))`; `addInitScript(userscriptInitScript(script, { gmValues }))`; `page.goto(startPath)`; wait for `#bsky-navigator-global-statusbar` and the first `feedItem-by-*`. After the test, fail it if `onBlocked`/`onFakeError` fired, the fake recorded unknown NSIDs, or the page threw (`pageerror`).

**Config projects:**

```ts
{ name: "fake", testDir: "./e2e-fake", use: { browserName: "chromium", headless: true }, fullyParallel: true },
{ name: "fake-firefox", testDir: "./e2e-fake", use: { browserName: "firefox", headless: true } },
{ name: "setup", testMatch: "**/auth.setup.ts" },
{ name: "real", testDir: "./e2e", testIgnore: "**/auth.setup.ts", dependencies: ["setup"], use: { headless: false } },
```

`workers: 1` moves from top level into `real` only (via `fullyParallel: false` and a `--workers=1` in its script). Scripts: `test:fake` (`--project=fake`), `test:real` (`--project=real`), `test` runs `fake` only.

- [ ] Write `tests/e2e-fake/harness.spec.ts`: the script loads (statusbar visible), the feed shows the world's 5 posts in order, no blocked requests. Run `npx playwright test --project=fake harness` and watch it fail before the fixture exists, pass after.
- [ ] Add a negative test: a world post with an image key that has no JPEG fails the run (the harness rule works).
- [ ] Run it under `--project=fake-firefox` once and record the result in the PR description.

## Task 4: Migrate navigation and read/hide-read (flaky first)

**Files:**
- Create: `tests/e2e-fake/navigation.spec.ts`, `tests/e2e-fake/read-state.spec.ts`
- Delete after the new specs pass: the matching tests in `tests/e2e/navigation.spec.ts`, `vim-navigation.spec.ts`, `feed-tabs.spec.ts` (`"` hide-read test)

Tests (each with a small world):

- `j`/`k`, arrow keys, Home/End, PageUp/PageDown move selection to the expected post (assert by the post's text from `refs()`, not just "changed").
- Navigating past a post marks it read (`.item-read`) and the read mark is written to GM values (read through a test hook on the stand-in store, e.g. `window.__fakeGm.dump()`).
- Hide-read (`"`) with read marks seeded through `gmValues` for posts 1 and 2: those are hidden, selection lands on post 3. This is the regression test for the 48-test failure: a first post that is already read must not stall the fixture.
- Every post read and hide-read on: the empty-feed state shows, and keys don't throw.

- [ ] Write each test against the fixture, run `--project=fake`, then delete the real-server counterpart.
- [ ] Run the file 10 times (`--repeat-each=10`) to check for flakes.

## Task 5: Migrate filters

**Files:** Create `tests/e2e-fake/filters.spec.ts`; remove filter cases from `tests/e2e/*` (search `filter` in `shortcuts.spec.ts`, `ui-elements.spec.ts`, `config-modal.spec.ts`).

- A world with posts by three authors and one muted word; the script's filter/search UI shows only the matching posts; clearing restores them; filters set through `settings` apply on load.
- [ ] Write, run, repeat-each 10, delete the old cases.

## Task 6: Migrate unrolling and sidecar

**Files:** Create `tests/e2e-fake/threads.spec.ts`; replace `tests/e2e/sidecar.spec.ts` and the thread parts of `post-view.spec.ts`.

The script's API client must log in to the fake: `settings` sets `atprotoService: FAKE_PDS` and the demo credentials (as `walkthroughSettings` does).

- Unrolling a `withSelfThread()` shows each post once in order; with `firstInFeed: false` too (regression for 5a137f17).
- `;` opens the sidecar with the replies from `withReplies(0, 3)`; `t` toggles thread context; arrow keys inside the sidecar move between replies.
- [ ] Write, run, repeat-each 10, delete the old spec.

## Task 7: Migrate the rest

**Files:** `accessibility`, `config-modal`, `feed-map`, `feed-tabs` (remaining), `global-navigation`, `markdown-links`, `screenshot`, `shortcuts`, `timestamp-age`, `ui-elements`, `watch-threads` move to `tests/e2e-fake/`.

- `timestamp-age`: use the fixed clock and `timeAgo` so ages are exact.
- `markdown-links`: drop its own `page.route` stubs; assert against the fake's recorded writes (`fake.world` after the post).
- `watch-threads`: replace waits on the real feed with world writes followed by the poller's tick (`clock.fastForward`).
- `screenshot`: works under injection because the stand-in `GM_xmlhttpRequest` goes through routed `fetch`.
- [ ] Move one spec per step, run, repeat-each 5.

## Task 8: Real-server smoke suite

**Files:**
- Create: `tests/e2e/smoke.spec.ts` (the five tests); delete every other spec left in `tests/e2e/`.
- Modify: `tests/fixtures/index.ts` (unchanged behavior; the setup still logs in with `tests/.env`).

Tests: (1) logged-in home feed appears; (2) statusbar appears (script loads under real Tampermonkey); (3) `j` then `k` moves selection and back (assert only relative movement, no feed content); (4) sidecar opens and shows a reply list or the empty state with no error toast (the script's `AtpAgent` against bsky.social); (5) the script's App Password session: settings with the test App Password log in, and a forced refresh (expire the stored token) recovers. None asserts read state; the fixture clears the script's read marks at start (via the config UI's reset or by hide-read off) so a stale profile can't hide the first post.

- [ ] Run `npm run test:real` locally with credentials (owner's machine), all 5 pass.

## Task 9: CI

**Files:**
- Modify: `.github/workflows/test.yml`: job `fake` on `pull_request` and `push` to `main`: `npm ci`, `npx playwright install --with-deps chromium`, `npm run test:fake`. No secrets, no xvfb, no Tampermonkey download.
- Create: `.github/workflows/test-real.yml`: `schedule` (nightly), `push` to `main`, `workflow_dispatch`; the current Firefox + Tampermonkey + xvfb steps running `npm run test:real`. Not a required check.
- Add a `fake-firefox` job (non-required, `continue-on-error: true`) to `test.yml`.

- [ ] Open a draft PR and check that only `fake` is required (branch protection is the owner's setting; note it in the PR).
- [ ] Update `AGENTS.md` / test docs: how to run `test:fake`, `test:real`, how to write a builder-based test.

---

## Open questions for the owner

1. bsky.app's page and bundles still load live from bsky.app in the `fake` project (as in the walkthrough). A bsky.app deploy can still break PR checks. Accept that, or snapshot the bundles (risk: going stale against the real app)?
2. Chromium as the required fake browser, with `fake-firefox` advisory: acceptable, or must Firefox be required?
3. Where should the shared module live: `tools/fake-bluesky/` (proposed) or `tests/fake/` (closer to tests, but the walkthrough would import from `tests/`)?
4. Smoke test 5 (App Password/session refresh): is forcing a token expiry against the real server acceptable for the test account, or keep it to a login-only check?
5. Should the real smoke suite's failures notify someone (issue or email), given it no longer blocks PRs?

## Owner decisions (2026-12-04)

1. Accept live bsky.app page and bundles in the `fake` project; no snapshot.
2. Chromium (`fake`) is the required project; `fake-firefox` (injection, no Tampermonkey) is advisory.
3. The shared module lives at `tools/fake-bluesky/`.
4. Smoke test 5 checks App Password login only; no forced token expiry.
5. Nightly `real` failures notify through GitHub's default email to the workflow owner; no extra setup.

Execution rules: the real-server suite and `tests/.env` are never run locally (Task 8 is verified by type-checking/listing only, and in CI later). No commits, pushes or PRs during execution (Task 9's draft-PR step is deferred to the owner).

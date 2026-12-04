# Mobile Navigation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On phones, touch scrolling selects the post at a focus line, and one floating button jumps to the next top-level reply (threads) or next unread post (feed); the old up/down arrows are removed.

**Architecture:** Touch support goes into the existing scroll-to-focus path in `ItemHandler` (mobile view only). The jump button is a new self-contained component, `src/components/JumpButton.js`, fixed to `document.body`, that asks its handler for targets through a small interface each handler implements. Tests are fake-backed Playwright specs at phone size.

**Tech Stack:** Vanilla JS + jQuery userscript (Vite build), Playwright (`tests/e2e-fake`, fixture `tests/fixtures/fake.ts`), the fake Bluesky in `tools/fake-bluesky` (node `--test`).

**Spec:** [docs/superpowers/specs/2026-12-04-mobile-navigation-design.md](../specs/2026-12-04-mobile-navigation-design.md)

## Global Constraints

- Mobile view only: everything new is gated on `state.mobileView`. Desktop keyboard, wheel scroll-to-focus and hover-to-focus behavior must not change.
- No new swipe gestures; horizontal swipes stay like / mark-read (`GestureHandler`).
- Never select while a finger is down; never scroll the page when selecting from a touch scroll; no CSS scroll-snap.
- Focus line: one third of the way down the visible area between the toolbar and the status bar.
- Scroll settles: no scroll event for 150 ms after `touchend`.
- Jump button: about 48 px round, `position: fixed` on `document.body`, bottom right, above Bluesky's bottom tab bar and clear of the compose button.
- Tap = forward; long-press (500 ms) = back. Counter format `7 / 23`.
- Settings: reuse `scrollToFocus` (default on); new checkbox `mobileJumpButton`, default `true`, label "Show the jump button on mobile".
- Button has an `aria-label`; moves are announced with `announceToScreenReader` from `src/utils.js`.
- Owner rules: no commits or pushes unless the owner asks; never `git stash`; run only fake-backed tests locally (never `npm run test:real`). Each task ends at a checkpoint, not a commit.
- US English in code, comments and copy.

## Review Focus

1. A tap on a link, image or button inside a post while the page is still scrolling must not count as a scroll-settle selection jump or open anything twice — Task 2 test "tapping a post's link after a scroll does not change selection to another post".
2. A long-press on the jump button must not also fire the tap action when the finger lifts — Task 4 test "long-press goes back and does not also go forward".
3. Rotating or resizing from phone to desktop width must remove the button and stop touch selection — Task 4 test "the button goes away when the viewport grows past mobile width".
4. Filtered (hidden) posts must never be a jump target or counted — Task 4 test "hidden posts are skipped and not counted".
5. A thread whose replies are all nested under one top-level reply must still let the button move past it — Task 5 test "a thread with one top-level reply hides the button once it is selected".

---

### Task 1: Test scaffolding — phone-size fixture and nested replies in the fake

**Files:**
- Modify: `tests/fixtures/fake.ts` (context options near line 121)
- Modify: `tools/fake-bluesky/world/builders.mjs` (`withReplies`, around line 236; replies built around line 156)
- Test: `tools/fake-bluesky/test/builders.test.mjs`

**Interfaces:**
- Produces: fixture option `mobile: boolean` (default `false`). When `true` the context uses `viewport: { width: 390, height: 844 }`, `hasTouch: true`, `isMobile: true` (omit `isMobile` on Firefox, which does not support it).
- Produces: `withReplies(postIndex: number, n: number, opts?: { nested?: number })` — each of the `n` top-level replies gets `opts.nested` child replies answering it (via the 4th `answers` element `World.addReplies` already supports). `refs().replies[postIndex]` stays the list of all reply URIs in creation order; add `refs().topLevelReplies[postIndex]`: the top-level reply URIs only.

- [ ] **Step 1: Write the failing builder test** in `builders.test.mjs`:

```js
test('withReplies nested gives each top-level reply its own children', () => {
  const b = worldBuilder().withFeed(3).withReplies(0, 2, { nested: 2 });
  const world = b.build();
  const refs = b.refs();
  assert.equal(refs.topLevelReplies[0].length, 2);
  assert.equal(refs.replies[0].length, 6);
  for (const top of refs.topLevelReplies[0]) {
    const children = refs.replies[0].filter((u) => world.posts.get(u).record.reply?.parent.uri === top);
    assert.equal(children.length, 2);
  }
  assertWorldInvariants(world);
});
```

(Adjust the parent lookup to however `World` stores a reply's parent; the assertion is: 2 children per top-level reply.)

- [ ] **Step 2: Run it and see it fail:** `node --test tools/fake-bluesky/test/builders.test.mjs` — FAIL (`topLevelReplies` undefined).
- [ ] **Step 3: Implement** the `nested` option and `topLevelReplies` in `builders.mjs`; add the `mobile` option to `tests/fixtures/fake.ts`.
- [ ] **Step 4: Run** `node --test tools/fake-bluesky/test tools/walkthrough/test` — all pass. Run `npx tsc -p tests` — no errors.
- [ ] **Step 5: Checkpoint** (no commit).

### Task 2: Touch scrolling selects the post at the focus line (mobile only)

**Files:**
- Modify: `src/handlers/ItemHandler.js` (`onWheel` ~line 4299, `selectBestVisibleItem` ~line 4381, listener setup ~line 275, teardown ~line 301–330)
- Test: `tests/e2e-fake/mobile-nav.spec.ts` (new)

**Interfaces:**
- Produces: `ItemHandler.selectAtFocusLine(): boolean` — selects the visible, non-filtered, non-embedded item crossing the focus line (or nearest to it), without scrolling; returns whether the selection changed.
- Touch listeners: `touchstart` sets a `touchActive` flag; `touchend`/`touchcancel` clear it and start the 150 ms settle timer; each `scroll` event restarts the timer. When the timer fires, in mobile view and with `scrollToFocus` on, call `selectAtFocusLine()`. Listeners are passive and removed on handler teardown.

- [ ] **Step 1: Write failing tests** in `mobile-nav.spec.ts` (use `test.use({ mobile: true, world: worldBuilder().withFeed(20) })`):
  - "a touch scroll then a pause selects the post at the focus line": swipe up with `page.touchscreen` / dispatched touch events plus `window.scrollBy`, wait for 300 ms via `page.clock` or expect polling; assert the `.item-selection-active` (use the selection class the other specs use) post's bounding box crosses `innerHeight / 3`-ish (between toolbar bottom and the focus line + its height), and that it is not the first post.
  - "selecting from a touch scroll does not move the page": record `scrollY` after the settle, then again 500 ms later; equal.
  - "tapping a post's link after a scroll does not change selection to another post" (Review Focus 1).
  - "scroll-to-focus off: a touch scroll does not change the selection" (settings `{ scrollToFocus: false }`).
  - "desktop view: touch events do not select" (no `mobile` option; dispatch the same touch sequence; selection unchanged).
- [ ] **Step 2: Run** `npm run test:fake -- tests/e2e-fake/mobile-nav.spec.ts` — the first two fail.
- [ ] **Step 3: Implement** `selectAtFocusLine` and the touch listeners. Reuse the selection call `selectBestVisibleItem` already uses so no scroll happens.
- [ ] **Step 4: Run** the spec again — pass. Run `npm run test:fake` — no regressions.
- [ ] **Step 5: Checkpoint.**

### Task 3: Remove the old up/down arrows

**Files:**
- Modify: `src/handlers/ItemHandler.js` (`FLOATING_BUTTON_IMAGES` ~line 95, `setupFloatingButtons` ~4212, its call ~270, `floatingButtonsObserver` teardown ~313)
- Modify: `src/assets/css/style.css` (`#prevButton`/`#nextButton` rules near lines 407–449, 628–663)
- Modify: `src/components/LeftSidebar.js:52` comment
- Modify: the icons module only if `upArrow`/`downArrow` have no other users (`grep -rn "upArrow\|downArrow" src`)
- Test: `tests/e2e-fake/mobile-nav.spec.ts`

- [ ] **Step 1: Write failing test** "the old arrows are gone": on desktop and on mobile, `#prevButton` and `#nextButton` have count 0.
- [ ] **Step 2: Run** it — fails on desktop at least.
- [ ] **Step 3: Remove** the code, CSS (including the `nav[role="navigation"]:has(> #prevButton)` rule) and unused icons.
- [ ] **Step 4: Run** the spec and `npm run test:fake` — pass; `grep -rn "prevButton\|nextButton\|setupFloatingButtons" src` — no hits; `npx eslint src && npx prettier --check src` clean.
- [ ] **Step 5: Checkpoint.**

### Task 4: The jump button, in the feed

**Files:**
- Create: `src/components/JumpButton.js`
- Modify: `src/handlers/ItemHandler.js` (create/destroy the button with the handler), `src/handlers/FeedItemHandler.js` (targets)
- Modify: `src/components/ConfigModal.js` (setting next to `scrollToFocus`, ~line 167), `src/assets/css/style.css`
- Test: `tests/e2e-fake/mobile-nav.spec.ts`

**Interfaces:**
- Produces: `class JumpButton { constructor(config, state, provider); mount(): void; update(): void; destroy(): void }`. DOM: `<button id="bsky-navigator-jump-button" aria-label="...">` with a child `.bsky-nav-jump-count` holding the counter.
- `provider` (implemented by each handler) has: `jumpTargets(): HTMLElement[]` (in order, never filtered posts), `jumpForward(): boolean`, `jumpBack(): boolean`, `jumpPosition(): { index: number, total: number }` (`index` 1-based of the last target at or before the selection, `0` before the first), `canJumpForward(): boolean`.
- Feed (`FeedItemHandler`): targets = non-filtered posts; forward = `jumpToNextUnseenItem()`; back = previous post (`jumpToPrev`); `canJumpForward` = an unread post exists after the selection.
- The button is shown only when `state.mobileView && config.get('mobileJumpButton') && provider.canJumpForward() && !overlayOpen`, where `overlayOpen` covers the script's config modal, the `BottomSheet`, and Bluesky's image viewer. It re-evaluates on selection change, on `resize`, and on overlay open/close.
- Tap fires forward on `pointerup` only if the press was shorter than 500 ms; long-press fires back at 500 ms and suppresses the following click/pointerup.
- `aria-label`: "Next unread post" in the feed. Each move calls `announceToScreenReader` with e.g. "Post 7 of 23".
- Placement: `right: 16px`, `bottom` = Bluesky's bottom tab bar height + 16px, computed from the tab bar's bounding box when present (fall back to `72px`), and shifted up past the compose button if they overlap.

- [ ] **Step 1: Write failing tests** (mobile, `withFeed(20)`; mark some posts read through settings/gmValues the way `read-state.spec.ts` does):
  - "the button appears on mobile and not on desktop".
  - "tap jumps to the next unread post" (selection lands on it; counter updates to its position).
  - "long-press goes back and does not also go forward" (Review Focus 2).
  - "hidden posts are skipped and not counted" (a muted word hides one post; total excludes it) (Review Focus 4).
  - "the button hides with no unread posts after the selection".
  - "the button hides while the settings modal is open".
  - "the button goes away when the viewport grows past mobile width" (`page.setViewportSize({ width: 1280, height: 720 })`) (Review Focus 3).
  - "setting off: no button" (settings `{ mobileJumpButton: false }`).
  - "the button does not cover the bottom tab bar or compose button" (bounding boxes do not intersect).
- [ ] **Step 2: Run** the spec — the new tests fail.
- [ ] **Step 3: Implement** `JumpButton`, the feed provider methods, the setting and CSS (use the stylesheet's existing color tokens; both themes).
- [ ] **Step 4: Run** the spec and `npm run test:fake` — pass; ESLint, Prettier and `npx tsc -p tests` clean.
- [ ] **Step 5: Checkpoint.**

### Task 5: The jump button, in threads

**Files:**
- Modify: `src/handlers/PostItemHandler.js`
- Test: `tests/e2e-fake/mobile-nav.spec.ts`

**Interfaces:**
- Consumes: `JumpButton` and the provider interface from Task 4; `withReplies(postIndex, n, { nested })` and `refs().topLevelReplies` from Task 1.
- Produces: `PostItemHandler` provider methods. Targets = top-level replies: direct replies to the thread's root post, in page order. Forward = select and scroll to the next target after the selection; back = the previous one. `aria-label` "Next reply"; announcement "Reply 3 of 8".
- Finding top-level replies: first inspect how the live bsky.app thread page (as rendered over the fake) marks nesting for `div[data-testid^="postThreadItem-by-"]` items — indentation, thread-line elements or attributes — and record what you find in the task report. Use a DOM-only signal; do not depend on the script's API client, which needs an App Password. If no single signal is reliable, use the reply's left offset relative to the shallowest reply (equal offset = top-level).

- [ ] **Step 1: Write failing tests** (mobile, `withFeed(3).withReplies(0, 4, { nested: 2 })`, start on post 0's thread page):
  - "tap goes to each top-level reply in turn, skipping nested ones": compare each selected item's post with `refs.topLevelReplies[0][i]`.
  - "long-press goes back to the previous top-level reply".
  - "the counter shows the top-level reply position" (`2 / 4` after two taps).
  - "a thread with one top-level reply hides the button once it is selected" (`withReplies(0, 1, { nested: 3 })`) (Review Focus 5).
- [ ] **Step 2: Run** the spec — the new tests fail.
- [ ] **Step 3: Implement** the thread provider.
- [ ] **Step 4: Run** the spec, `npm run test:fake` and `npm run test:fake-firefox -- tests/e2e-fake/mobile-nav.spec.ts` (Firefox is advisory; note any failures in the report) — Chromium passes; lint, format and types clean.
- [ ] **Step 5: Checkpoint.** Add a line about the jump button and touch selection to `README.md`'s feature list and the setting to `AGENTS.md` only if those files list settings.

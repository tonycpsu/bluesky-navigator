# Full-Thread Screenshots Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Copy the thread author's whole self-thread as one image: `c`/`C` in reader view, Alt+`c`/Alt+`C` in thread view.

**Architecture:** Reuse the reader view's renderer (`api.unrollThread` + `buildReaderContent`) to produce one `.reader-mode-thread` container, and feed that container to the existing `captureScreenshot` pipeline. Reader view captures its own container; thread view renders one off-screen, captures it, and removes it.

**Tech Stack:** Plain JS userscript (Vite build), jQuery, Handlebars, html-to-image; Playwright against the fake Bluesky (`tests/e2e-fake`, `tests/fixtures/fake.ts`, `tools/fake-bluesky`).

**Spec:** `docs/superpowers/specs/2026-12-06-full-thread-screenshot-design.md`

## Global Constraints

- Only posts `api.unrollThread` returns for the root author; never other people's replies or parents.
- Reader view: `c` = whole thread, `C` = clean whole thread.
- Thread view: `c`/`C` unchanged (selected post); Alt+`c`/Alt+`C` = whole thread. Match `event.code === 'KeyC'` (macOS Option+c types `ç`).
- One tall image, never split, at reader view's column width.
- Post numbering (`.reader-mode-post-number`) shown in the regular capture, hidden in clean.
- A one-post thread captures that one post.
- Clean capture follows the existing single-post clean rules.
- Toasts: "Capturing thread…" while fetching/rendering; existing success/failure toasts after ("Screenshot copied to clipboard!" / "Clean screenshot copied to clipboard!").
- Owner rules: no `git stash` in any form; never commit `.claude/settings.local.json` or `dist/`; real-server tests only in CI; commits only at the controller's request.

## Review Focus

1. Alt+`c` on macOS (event.key `ç`) must still trigger — test sends `{ key: 'ç', code: 'KeyC', altKey: true }` (Task 1).
2. The off-screen thread container must be removed after capture, including when capture fails — test asserts no leftover container after success (Task 1).
3. Images in thread posts must be inlined like single-post capture (the fake serves images via routed fetch) — the self-thread in tests has an image on post 2 (Task 1).
4. Reader view `c` pressed before the thread finishes loading must not capture the loading placeholder — no-op until `.reader-mode-thread` exists (Task 2 test).
5. Feed handler Alt+digit rule shortcuts keep working — Alt+`c` handling must not swallow `Digit*` codes (Task 1 keeps `handleRuleShortcut` for those).

---

### Task 1: Thread view full-thread capture (Alt+c / Alt+C)

**Files:**
- Modify: `src/handlers/ItemHandler.js` (`captureScreenshot` ~:3675, `handleKeydown` alt branch ~:2597, `buildReaderContent` ~:4106)
- Test: `tests/e2e-fake/screenshot.spec.ts` (new describe)

**Interfaces:**
- Produces: `async captureThreadScreenshot(item: HTMLElement, { clean = false } = {}): Promise<void>` on `ItemHandler`.
- Produces: `buildReaderContent(posts, authorName)` unchanged in signature; numbering hidden during clean capture via a class on the container, not by a different render.
- Produces: `captureScreenshot(element, { clean, label })` where optional `label` ("Thread screenshot") is unused for toast text — toast text stays as in Global Constraints.

- [ ] **Step 1: Write failing tests** in a new `test.describe('thread view full-thread capture')` using `worldBuilder().withAccounts().withSelfThread({ length: 3 })` plus one reply from another account on post 1 and an image on post 2 (extend builders only if `withSelfThread`/`withReplies`/`withImage` can't express it). Open the thread page of the root post. Tests:
  - `Alt+c copies the author's thread`: hook `window.__bskyNavLastCapture` (see Step 3) and press `{ key: 'ç', code: 'KeyC', altKey: true }`; expect success toast; expect the captured container to contain exactly 3 `.reader-mode-post` and not the other account's reply text; in Chromium the clipboard image height is greater than the single-post capture height of post 1.
  - `Alt+C copies a clean thread`: same with Shift; expect "Clean screenshot copied to clipboard!" and that `.reader-mode-post-number` was hidden in the captured container.
  - `the off-screen container is removed`: after capture, `document.querySelectorAll('.bsky-nav-thread-capture').length === 0`.
  - `c still captures only the selected post` on the thread page (existing toast, captured element is the `postThreadItem`).
- [ ] **Step 2: Run** `npx playwright test tests/e2e-fake/screenshot.spec.ts --project=fake` — the new tests fail.
- [ ] **Step 3: Implement.**
  - `captureThreadScreenshot`: show "Capturing thread…" toast; `getThreadForItem(item)` → `api.unrollThread(thread)` → `buildReaderContent(...)`; insert into a `div.bsky-nav-thread-capture` positioned off-screen (`position:fixed; left:-10000px; top:0; width:` reader view column width, read from the reader CSS) with the reader-mode styles applying (reuse the modal's content wrapper classes); add `bsky-nav-clean-capture` to it when clean (CSS hides `.reader-mode-post-number` under it); `await captureScreenshot(container.querySelector('.reader-mode-thread'), { clean })`; remove the container in `finally`.
  - Test hook: when `window.__bskyNavCaptureHook` is a function, `captureScreenshot` calls it with the element's `outerHTML` right before rendering. No other behavior change.
  - Key: in `handleKeydown`, before delegating Alt to `handleRuleShortcut`, if `event.code === 'KeyC'` and the current handler is the thread (post) page handler, call `captureThreadScreenshot(selectedItem[0], { clean: event.shiftKey })` and return. Digit codes still go to `handleRuleShortcut`.
- [ ] **Step 4: Run** the screenshot spec, then the full fake suite (`npm test`) — all pass. `npm run build`; ESLint/Prettier clean on changed lines.
- [ ] **Step 5: Checkpoint** (no commit; report to controller).

### Task 2: Reader view c / C capture the whole thread; docs

**Files:**
- Modify: `src/components/PostViewModal.js` (`handleKeydown` ~:414, `showReaderMode` ~:284), `src/handlers/ItemHandler.js` (`showReaderModeModal` ~:4064)
- Modify: `README.md` (~:50, ~:252), `src/components/ShortcutOverlay.js` (~:68)
- Test: `tests/e2e-fake/screenshot.spec.ts`, `tests/e2e-fake/shortcuts.spec.ts` if it asserts the overlay's list

**Interfaces:**
- Consumes: `captureScreenshot(element, { clean })` and the clean numbering CSS from Task 1.
- Produces: `PostViewModal` option/hook `onCapture(clean: boolean)` set by `showReaderModeModal`; the modal calls it on `c` / `C` (no modifiers) while in reader mode.

- [ ] **Step 1: Write failing tests:** open reader view (`V`) on the self-thread root; wait for `.reader-mode-thread`; press `c` → success toast and captured container has 3 `.reader-mode-post`; press `C` → clean toast, numbering hidden; pressing `c` while still loading (hold the thread fetch with `page.route`) shows no capture toast; overlay lists `c`, `C`, Alt+`c`, Alt+`C`.
- [ ] **Step 2: Run** — new tests fail.
- [ ] **Step 3: Implement:** handler captures the modal's `.reader-mode-thread` (no-op if absent); key events must not reach the feed handler (modal already stops propagation for its keys — do the same). Docs: README lists `c` (selected post), `C` (clean), reader view `c`/`C` (whole thread), thread view Alt+`c`/Alt+`C` (whole thread; Option on macOS); overlay adds the same entries.
- [ ] **Step 4: Run** screenshot + shortcuts specs, then `npm test`; `npm run build`; lint clean on changed lines.
- [ ] **Step 5: Checkpoint** (no commit).

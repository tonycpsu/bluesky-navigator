# Notification Bar Part 2: The Bar — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One status bar on every page that shows what is new in watched threads and topics, and opens into a list where each post can be read in place.

**Architecture:** `UIManager`'s bar becomes the only one, mounted once under `body`; Home borrows it as Profile and Saved already do. A pure model turns the stored watches and topics into groups and rows, and a panel component draws them. Dismissals held for Undo are applied as an overlay inside the two services, so the bar, the Watched tab and every count agree while they wait.

**Tech Stack:** Vanilla JS modules, jQuery where the file already uses it, Handlebars post templates, Node test runner, Playwright against the fake Bluesky.

**Spec:** [2026-12-29-notification-bar-design.md](../specs/2026-12-29-notification-bar-design.md), "Behavior" and "Part 2". Builds on part 1 (PR #87). Bluesky's own notifications are part 3: not here.

## Global Constraints

- The bar and the Watched tab never show different unread replies.
- Rows don't move under the reader while the panel is open.
- Opening the panel never resizes or scrolls the page. Height: up to 40% of the window, up to 70% on screens 800px wide or less, then it scrolls.
- Nothing the old bars offered is lost: post counts, date range, muted-topics toggle, feed map, settings gear.
- While the panel has focus the feed reacts to no key. With focus on the page every shortcut works as before.
- Opening the panel marks nothing read.
- Keep the id `bsky-navigator-global-statusbar`. `#statusBar` is gone.
- Text from Bluesky, sync or storage is escaped, and links go through `safeAppPath`.
- Bluesky's data is never changed by reading or dismissing; only Like, Repost and Reply do that.
- No new setting. Works without an app password: topics still show, watched threads can't be checked, and Like and Repost are disabled with the reason.
- Leave changes uncommitted. No `git stash`. Never run `test:real`. US English. Prettier and ESLint: no new problems.

## Decisions made in this plan

- **The bar lines up with the center column on every page**, as Home's does now. Elsewhere it is full width today. On Messages, which has no such column, it stays full width.
- **One button per group.** The design drew both "mark all" and `×` on a group, but they do the same thing. A group has "Mark all" only, and `x` on its heading does the same. Rows keep `×`.
- **Post counts show on Home, Profile and Saved**, not on thread pages, where "3 new" would be taken for new replies.
- **Going to a thread closes the panel.** A reload reopens it if it was open.

## Review Focus

- **A page change while the panel is open, or during Undo:** the panel stays as it was, and a held dismissal still takes effect, also when the tab is closed.
- **New replies arriving while the panel is open:** they appear without moving the current row or the scroll position, and the count is announced once.
- **A post deleted since it was found:** its row says so and clears, so the count can't stay stuck.
- **A menu opened from inside the panel (Repost), a dialog or a text field:** the panel leaves those keys alone.
- **The same reply in two watches:** it shows under both, and reading or dismissing it in one clears both.

---

### Task 1: Dismissing, Undo and topic reports in the services

**Files:**

- Create: `src/topics/announcedTopics.js`
- Modify: `src/watch/watchRecords.js`, `src/watch/WatchService.js`, `src/topics/TopicService.js`
- Test: `watchRecords`, `watchService`, `topicService` unit tests; create `tests/unit/announcedTopics.test.mjs`

**Interfaces (produces):**

- `dismissEntries(record, keys: Set<string>, nowIso): record` — removes matching entries. Keys are `reply:<uri>`, `quote:<uri>`, `repost:<did>`; `*` means every entry
- `WatchService.dismiss(selection: Map<postId, Set<string>>): void`
- `WatchService.holdDismissal(selection): { commit(): void, cancel(): void }`
- `TopicService.holdSeen(selection: Map<topicId, Set<uri>>): { commit(), cancel() }`; saving uses the same marks as `markListed`
- `TopicService.getAnnounced(): {topicId, name, link, at}[]`, `dismissAnnounced(): void`
- GM key `bluesky_navigator_topic_announced`

- [ ] **Step 1: Write the failing tests**
  - `dismissEntries` removes one reply and leaves the others, with its URI still in `known`; merged with a copy still listing it, it stays gone.
  - One `dismiss` over two watches saves and notifies once. A reply listed by both is removed from both.
  - While held: `getWatches`, `unseenTotal`, `unseenCountFor`, both breakdowns and `newReplyBatches` leave the entries out, and nothing is saved. `cancel` brings them back. `commit` saves once; a second `commit` or `cancel` does nothing.
  - A reply found by a check during a hold is counted, and survives `commit`.
  - The same for `holdSeen` with `getTopics`.
  - With toasts off: a due topic is still marked reported, in one tab only, and `showToasts` isn't called. The hourly and matching new topics are still taken.
  - Taking them adds each to the announced list. It is emptied by `trendsOpened` and `dismissAnnounced`, drops entries after 24 hours, and leaves out topics since watched or muted.
- [ ] **Step 2: Run** `node --test tests/unit/` — Expected: the new tests FAIL
- [ ] **Step 3: Implement.** Queries read the map through one private overlay method. In `TopicService`, split `_canToast` into "may report" (enabled and visible) and "shows toasts", and use the first wherever posts are marked reported or topics taken, including `getDueIds`.
- [ ] **Step 4: Run** `node --test tests/unit/` — Expected: PASS

### Task 2: The model

**Files:**

- Create: `src/bar/barModel.js`, `tests/unit/barModel.test.mjs`

**Interfaces:**

- Consumes: `isUnread`, the 24-hour hide rule in `readMarks.js`, `relativeTime`, `replyUrl`, `profileUrl`, `safeAppPath`, `unseenPosts`.
- Produces:
  - `buildGroups({ watches, topics, announced, nowMs, postOptions, readTopicUris }): Group[]`
  - `Group = { key, kind: 'thread'|'topic'|'trending', title, href, unread: number, newestMs, rows: Row[] }`
  - `Row = { key, kind: 'reply'|'quote'|'repost'|'topicPost', uri, rkey, href, name, handle, snippet, time, isRead }`
  - `summarize(groups): { count: number, newest: Row|null }`
  - `arrange(groups, previousKeys: string[]|null): Group[]`

- [ ] **Step 1: Write the failing tests**
  - Two new replies, a quote and a repost make one thread group with four rows, newest first. Reposts always count as unread.
  - A reply read an hour ago is there with `isRead: true` and isn't in `unread`. One read 24 hours ago isn't there. A group with no rows isn't either.
  - A topic lists reported posts not yet seen, plus those in `readTopicUris` with `isRead: true`. Unreported and hidden posts are left out.
  - `summarize` counts each unread thread item, 1 per topic and 1 for the trending line. `newest` is the newest unread row overall.
  - `arrange` with no previous order puts groups with unread items first, newest first. With one, known groups and rows keep their places and new ones go after them.
  - A stored URL of `javascript:alert(1)` gives `href: '#'`.
- [ ] **Step 2: Run** `node --test tests/unit/barModel.test.mjs` — Expected: FAIL
- [ ] **Step 3: Implement**, then run it again — Expected: PASS

### Task 3: One bar on every page

**Files:**

- Modify: `src/components/UIManager.js`, `src/components/ui-adapters/*.js`, `src/components/LeftSidebar.js`, `src/handlers/FeedItemHandler.js`, `ProfileItemHandler.js`, `SavedItemHandler.js`, `ItemHandler.js` (`updateInfoIndicator`, `isElementInViewport`), `src/fitPosts.js`, `src/main.js` (width rules), `src/constants.js`, `src/assets/css/style.css`
- Test: create `tests/e2e-fake/status-bar.spec.ts`; update `ui-elements`, `topic-muting`, `topic-muting-collapse`, `harness` and `tests/e2e/smoke.spec.ts` (edit only, don't run it)

**Interfaces (produces):**

- `UIManager.getBarSections(): { row, news, info, controls }` (elements). `row` is the one-line summary; the feed map goes above it
- `UIManager.setPageName(text)`; `setNews(element|null)` replaces the page name while there is news
- `BAR_ROW_SELECTOR` in `constants.js`, used for every bar height

- [ ] **Step 1: Write the failing browser tests**
  - On Home, a thread, a profile, Saved, Notifications and Settings there is exactly one bar, visible, with a working gear. It stays after moving between them without a reload.
  - Its left and right edges match the center column within 2px, on Home and on a thread, also with a custom post width and with the left sidebar collapsed.
  - Home shows the counts, with the date range as their `title`. The muted-topics button works. The feed map shows in the bar when set to, and moves to the toolbar and back.
  - The page name shows on Notifications and not on Home.
  - The last post on Home can be scrolled fully above the bar.
  - With "fit posts to screen" on, a fitted post ends above the bar on Home and on a thread.
- [ ] **Step 2: Run** the new spec with `--project=fake` — Expected: FAIL
- [ ] **Step 3: Implement.** Mount under `body`. Follow the column by measuring it when it resizes and on page changes, in place of the per-setting width rules for the two old bars. Delete what is then unused, including the empty `bottomLoadIndicator` of this bar and the code that re-inserts it.
- [ ] **Step 4: Run** the changed specs, `fit-*` and `left-sidebar*` in both browsers — Expected: PASS

### Task 4: The panel

**Files:**

- Create: `src/bar/NotificationBar.js`, `src/bar/barHtml.js`
- Modify: `src/main.js`, `src/handlers/Handler.js` (`b`), `src/topics/muteToast.js` (add `onClose({ undone })`), `src/components/ShortcutOverlay.js`, `src/assets/css/style.css`
- Test: `tests/unit/barHtml.test.mjs`, `tests/e2e-fake/notification-bar.spec.ts`

**Interfaces:**

- Consumes: Tasks 1-3; `WATCH_CHANGED_EVENT`, `TOPICS_CHANGED_EVENT`.
- Produces: `class NotificationBar { init({ watchService, topicService, uiManager, storage }), open({ focus }), close({ restoreFocus }), toggle() }`; `onRowActive(row, element)`, a hook Task 5 fills in; `TOGGLE_BAR_EVENT`

- [ ] **Step 1: Write the failing tests**, browser unless noted
  - Unit: markup escapes names and snippets; rows and headings carry their `data-bar-key`; 10 rows show first, then "Show N more".
  - A poll finds five replies: the bar says `5 new` with the newest reply's author and text. `b` opens the panel with five rows; `b` or `Escape` closes it, and the post selected before is still selected.
  - Clicking the summary toggles it. Clicking the gear, the muted-topics button or the feed map doesn't.
  - Opening leaves `scrollY`, every post's height and the count unchanged.
  - After a reload the count and the rows are back, and the panel is open if it was, without taking the focus.
  - In the panel, `j`, `k`, `l`, `r`, `.`, `A`, `u`, `/` and `Enter` change neither the feed's selection, its read state nor its scroll position. `Ctrl` and `Cmd` shortcuts pass through.
  - `x` or `×` removes one reply and the bell shows 4. `Enter` on a row opens that reply's page and closes the panel.
  - "Mark all" empties the group at once, everywhere. Undo brings it back. Without Undo it is stored after 10 seconds, on a page change by link, and when the tab closes. At the top it clears every group.
  - A reply arriving while the panel is open is added without moving the focused row.
  - `Enter` on a topic expands and collapses it. The trending line opens the trending list.
  - Nothing new: the panel says "Nothing new".
- [ ] **Step 2: Run** the new tests — Expected: FAIL
- [ ] **Step 3: Implement.** Rows take real focus. One capture listener on `window` handles keys only while the focus is in the panel, and steps aside for an open menu, as `popupMenu.js` does it. Open state goes in `sessionStorage`. Check that `b` isn't used by bsky.app's own shortcuts in its published source, and report it if it is.
- [ ] **Step 4: Run** the new spec and all of `watch-*` and `topic-*` in both browsers — Expected: PASS

### Task 5: Reading in place

**Files:**

- Create: `src/bar/PostLoader.js`, `src/renderPost.js`
- Modify: `src/bar/NotificationBar.js`, `src/handlers/ItemHandler.js` (`markPostRead`), `src/sidecarActions.js`, `src/main.js`, `src/assets/css/style.css`
- Test: `tests/unit/postLoader.test.mjs`, `tests/e2e-fake/notification-bar-reading.spec.ts`

**Interfaces (produces):**

- `renderPostHtml(postView, options): string` — the sidecar's post templates, compiled from `sidecar.html` itself, so it works on every page and without a login
- `class PostLoader { constructor({ getPosts }), load(uri, nextUris): Promise<PostView|null> }` — remembers posts, loads the next few along, `null` when the post is gone, rejects when the request fails
- `markPostsRead(stateManager, changes: Map<postId, boolean>)`, shared with `ItemHandler.markPostRead`; it also has the active page restyle those posts

- [ ] **Step 1: Write the failing tests**
  - `j` from the heading expands the first reply: full text of a reply over 100 characters, its image, and reply, repost, like and open buttons. The count drops by one and the row is dimmed once left. `j` again collapses it and expands the next.
  - Only opening the panel, or moving over headings and reposts, marks nothing read.
  - Clicking a row does the same as moving to it. Clicking a link in it follows the link.
  - A reply read in the bar loses its "New" mark on an open thread page, and is read in the stored state.
  - Like works from the bar on Home and on Notifications, and Undo-like too. Reply opens the composer for that post from both.
  - Repost opens its menu; its keys stay in the menu, and `Escape` returns to the row.
  - A deleted post shows "This post is no longer available", counts as read, and leaves no stuck count.
  - A failed request keeps the snippet and the open button, says the post couldn't be loaded, and loads on the next visit to the row.
  - A topic post read here is marked seen in the Watched tab, stays dimmed until the panel closes, then is gone.
  - Without an app password, a topic post expands, and Like is disabled with the reason.
- [ ] **Step 2: Run** the new tests — Expected: FAIL
- [ ] **Step 3: Implement.** Check every document-wide query for `.sidecar-post` (`ItemHandler`, `PostItemHandler`, `topicBadge`, `sidecarActions`) so the panel's copies are neither taken for the sidecar's nor missed where they should count. Reply needs a page handler; where there is none, open the post's page with the pending composer entry `openComposerForRenderedPost` uses.
- [ ] **Step 4: Run** the new spec, `sidecar*`, `watch-*` and `topic-*` in both browsers — Expected: PASS

### Task 6: Small screens, screen readers, docs

**Files:**

- Modify: `src/components/JumpButton.js`, `src/bar/*`, `src/assets/css/style.css`, `README.md`, `AGENTS.md`
- Test: create `tests/e2e-fake/mobile-notification-bar.spec.ts`; extend `notification-bar.spec.ts`

- [ ] **Step 1: Write the failing tests**
  - At 390px wide the bar sits above Bluesky's tabs with the count and the gear. The panel holds the post counts, date range and muted-topics button in a row, and is at most 70% high. A tap expands a row; the jump button is hidden while the panel is open.
  - The toggle is a button with `aria-expanded` and `aria-controls`. The panel is a labeled region. Every button has a name.
  - Going from 0 to 5 new announces "5 new" once, politely. Redrawing doesn't repeat it.
- [ ] **Step 2: Run** the new tests — Expected: FAIL
- [ ] **Step 3: Implement**
- [ ] **Step 4: Docs.** README: the bar, its keys, Undo, what clears an item, and that opening a deleted reply's row clears it. AGENTS.md: `src/bar/`, the one bar, the held dismissals, the announced list, `#statusBar` removed.
- [ ] **Step 5: Run everything:** unit, fake server, the full `fake` and `fake-firefox` projects and `FAKE_BETA_CHANNEL=1`, Prettier and ESLint — Expected: PASS. List any test that needed a retry.

# Bluesky Notifications in What's New Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Likes, reposts, follows, replies, mentions and quotes of the reader's own posts are listed in What's new until read or dismissed.

**Architecture:** Pure rules in `src/news/newsRecords.js`; `NewsService` stores, fetches and announces changes, taking over the polling that `src/main.js` does for toasts; `barModel.js` makes groups of what it gives, and `NotificationBar.js` clears through it.

**Tech Stack:** Plain ES modules, GM storage, `node --test`, Playwright with the fake server.

**Spec:** `docs/superpowers/specs/2026-12-30-bluesky-news-design.md`, with `2026-12-29-notification-bar-design.md`

## Global Constraints

- Keep 7 days and at most 200 notifications; fetch up to 100 at a time; poll every 30 seconds.
- Nothing is synced. Never run against live Bluesky.
- Only the top "Mark all" calls `updateSeen`, after Undo has ended, with the time of the newest notification listed when it was pressed.
- Prettier never on README.md, AGENTS.md or style.css. No commits without the user's request.

## Review Focus

- Two tabs open: one request per 30 seconds and one toast per notification. (Task 2)
- Another account logged in: nothing of the first shows. (Task 2)
- A like taken back, or a liked post deleted: the row goes or says so, and nothing breaks. (Task 3)
- 200 likes on one post: one group, 10 rows, one in the count. (Task 3)
- Undo of the top "Mark all", or the tab closed before it ends: Bluesky is told at the right time or not at all. (Task 4)

### Task 1: The rules

**Files:** Create `src/news/newsRecords.js`, `tests/unit/newsRecords.test.mjs`

**Interfaces — Produces:**

- `mergeFetched(stored, {notifications, seenAt}, nowMs) -> NewsRecord`
- `liveNews(record, {nowMs, isRead, watchedUris}) -> NewsItem[]`, item `{id, reason, kind, author, uri, subjectUri, snippet, at, isRead}`
- `clearNews(record, ids)`, `restoreNews(record, ids)`, `markShown(record, ids)`

- [ ] Failing tests: the starting point on first run; likes go once `seenAt` passes them and replies don't; cleared stays cleared after a new fetch; Undo; 7 days and 200; one in a watched thread left out; `like-via-repost` and `repost-via-repost` count as their kind; unknown reasons left out; a damaged record gives an empty one
- [ ] Run `node --test tests/unit/newsRecords.test.mjs`: fails, then implement, then passes

### Task 2: The service, and toasts from it

**Files:** Create `src/news/NewsService.js`, `tests/unit/newsService.test.mjs`; modify `src/main.js` (`initToastNotifications`, `startNotificationPolling`, `fetchNotifications`, `removeToast`, `dismissAllToasts`), `src/components/ConfigModal.js`

**Interfaces — Produces:** `newsService.getNews()`, `.clear(ids) -> undo`, `.markAllSeen(untilIso)`, `.subjectOf(uri)`, event `bsky-nav-news-changed`; settings `newsReplies`, `newsLikes`

- [ ] Failing unit tests with fake timers and storage: two tabs make one request in 30 seconds; a hidden tab makes none; a second account starts empty; a failed fetch keeps the list
- [ ] Failing browser tests: a toast isn't repeated after a reload or in a second tab; `x`, `X`, × and a click send no `updateSeen`; with toasts off the fetching goes on
- [ ] Implement, run both, and the existing `notification-bar-toasts` spec

### Task 3: In the list and the bar

**Files:** Modify `src/bar/{barModel,barHtml,NotificationBar,TaskButtons}.js`, `src/assets/css/style.css`; create `tests/e2e-fake/bluesky-news.spec.ts`; extend `tests/unit/{barModel,barHtml}.test.mjs`

**Interfaces — Consumes:** `getNews()`, `subjectOf()`. **Produces:** group kinds `likes` (one per post), `followers`, `answers`

- [ ] Failing unit tests: grouping, titles ("3 likes", "2 likes and 1 repost", "1 new follower"), counts as the spec says
- [ ] Failing browser tests: each kind's rows and links; reading a mention; `w`, `l`, hover on an answer and none of them on a like; collapse and expand; a post in a watched thread listed once; buttons; 390px
- [ ] Implement and run, with `threaded-news`, `taskbar-news`, `trending-rows`, `notification-bar`

### Task 4: Clearing

**Files:** Modify `src/bar/{clearing,PendingClears,NotificationBar}.js`, `src/news/NewsService.js`; extend `tests/e2e-fake/bluesky-news.spec.ts`; README.md, AGENTS.md, `ShortcutOverlay.js`

- [ ] Failing browser tests: ×; "Mark all" on a group sends no `updateSeen`; the top one sends one after 10 seconds, none after Undo, and one from another tab if this one closed; opening the Notifications page clears likes and follows but not replies, and the Watched tab clears nothing; Bluesky's badge follows
- [ ] Implement and run; then the docs

### Task 5: The wider bar

Independent of the other tasks; can go first.

**Files:** Modify `src/components/followCenterColumn.js` (`place`), `src/handlers/ItemHandler.js` (`positionFixedSidecarPanel`), `src/bar/TaskButtons.js` if the fit needs it, `src/assets/css/style.css`; extend `tests/e2e-fake/status-bar.spec.ts`

**Interfaces — Produces:** the bar's `left` is the column's and its right edge the window's above 800px, and the What's new list is as wide as the bar

- [ ] Failing browser tests at 1280, 1000 and 1920px, on Home, a thread, a profile and Notifications: left edge at the column's, right edge at the window's, left nav uncovered; the open sidecar ends above the bar, also after the feed map changes its height, a resize, and with the last reply scrolled to; the list as wide as the bar, the sidecar above it while it is open and as high as before once it closes, with its selected reply still in view; more buttons fit than before; Bluesky's right column scrolls clear; 800px and below, and Messages, unchanged
- [ ] Implement; reposition the sidecar on `BAR_CHANGED_EVENT` and when the bar's height changes
- [ ] Run `status-bar`, `taskbar-news`, `notification-bar`, `notification-bar-hover`, the sidecar specs and `mobile-notification-bar`

### Task 6: Review and checks

- [ ] Independent review of the whole change; fix findings
- [ ] Full Chromium and Firefox suites, unit and fake-server tests, the new specs on Linux; trial build for the user

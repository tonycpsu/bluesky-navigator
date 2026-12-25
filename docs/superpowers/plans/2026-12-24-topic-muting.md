# Topic Muting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mute a trending topic with one key or click, so that Home feeds hide or collapse the posts tagged with it.

**Architecture:** Mutes are synced records owned by `TopicService`. `TagService` collects posts while badges are on or anything is muted. A pure module decides which loaded posts are muted now and which must wait; `FeedItemHandler` applies its answer wherever it filters, as hidden posts or as one-line stubs.

**Tech Stack:** Vanilla ES modules, jQuery in the handlers, Vite userscript, `node:test`, Playwright with the fake Bluesky.

**Spec:** [2026-12-23-topic-muting-design.md](../specs/2026-12-23-topic-muting-design.md)

## Global Constraints

- Work only in `.worktrees/topic-muting` (branch `feat/topic-tags`). Never use `git stash`. Never touch `.claude/settings.local.json`.
- Do not commit or push; the user asks for that. Don't edit `dist/`. Each task ends with its changes uncommitted.
- Never run `test:real` or log in to bsky.app. Tests use only the fake Bluesky.
- New files pass `npx prettier --check` and `npx eslint`. Never reformat existing files; add no new ESLint errors.
- Existing tests pass without being edited, except fixtures that must gain a new field.
- US English. JSDoc on exports. Pure modules touch no `window`, `document` or `GM_*`.
- With nothing muted: no new requests to Bluesky, no IndexedDB access, nothing written to GM storage, and no per-post work beyond one check of a flag. With remote state sync and Trending topics on, a page load sends two small requests to the user's own remote database (define the `topicmute` table, select its rows), as a new device must learn of mutes made elsewhere; with Trending topics off, none. Old tombstones are deleted there only if the select returned some.
- Never add, move or remove nodes that belong to Bluesky's React tree; stubs are the script's own nodes, and hiding is by class.
- Values: 20 muted topics; a mute ends after 7 days without a new listed post; muted topics read about every 30 minutes; Undo shows for 10 seconds.
- Setting `mutedTopicPosts`, label **Posts in muted topics**, options `Hide` and `Collapse`, default `Hide`, in the Topics section, shown when `trendingTopics` is on.
- Copy: "Muted: Kerch Bridge attack", "12 in muted topics", "Muted Kerch Bridge attack: 6 posts hidden" ("collapsed" in that mode), **Mute topic**, **Unmute topic**, **Show**, **Undo**.
- All API text is escaped.

## Decisions made here

- **Mutes have their own table, `topicmute`,** and GM key `bluesky_navigator_topic_mutes`, through a `RecordStore` adapter. Older versions of the script ignore both.
- **Undo restores the old watch record** with a `watchedAt` just after its removal, so its posts, seen and reported marks survive the merge.
- **The user's own posts** are recognized by the login's account, or without one by the profile link in bsky.app's navigation.
- **A mute's `lastActiveAt` alone is uploaded at most once a day,** so reading a topic doesn't cause an upload each time.
- **What is muted now is remembered by post address for the loaded feed.** `filterItems()` runs at many automatic moments, so it applies that memory and never decides by itself that a post on screen goes.

## Review Focus

1. **Bluesky redraws or reuses a post's elements:** the mark follows the post, not the element. (Task 4)
2. **A post marked unread, or shown as reply context, while muted:** it stays muted. (Task 4)
3. **The selected post is muted by a sync or another tab:** it stays until the reader moves on and does something. (Task 3, Task 4)
4. **Badges are turned off while topics are muted, and the reverse:** the muted topics' posts are kept, the rest deleted. (Task 2)
5. **A mute removed on one device while another is offline:** the old copy doesn't bring it back. (Task 1)

## Shared shapes

```js
// TopicMute (ISO times or null)
{ topicId, name, description, category, mutedAt, updatedAt, removedAt, clearedAt, lastActiveAt }
// FeedEntry: one loaded top-level post, in display order
{ id, tags: Tag[], exempt: boolean, group: string | null, unrolled: boolean, place: 'above' | 'onScreen' | 'below', selected: boolean }
// `id` is the post's URI if known, else `actor/rkey`
```

## File structure

| File                            | Responsibility                                                      |
| ------------------------------- | ------------------------------------------------------------------- |
| `src/topics/topicMutes.js`      | Pure: mute records, limits, ending, merging                         |
| `src/topics/topicMuteRemote.js` | The `RecordStore` adapter and SurrealQL                             |
| `src/topics/feedMutes.js`       | Pure: which loaded posts are muted now, and by which topic          |
| `src/handlers/mutedPosts.js`    | DOM: the line above a revealed post and the stub of a collapsed one |
| `src/topics/muteToast.js`       | DOM: the message with **Undo**                                      |

---

### Task 1: Mute records and the service

**Files:** Create `src/topics/topicMutes.js`, `src/topics/topicMuteRemote.js` and unit tests for each; modify `src/topics/TopicService.js`, `src/topics/topicTrends.js` if alerts need it, `src/main.js`; extend `topicService.test.mjs`.

**Interfaces (produces):**

- `createMute(trend, nowIso)`, `removeMute(record, nowIso)`, `isMuted(record)`, `mergeMute(a, b)`, `mergeMuteMaps(a, b)`, `canAddMute(map)`, `noteMuteRead(record, facts, nowMs)` (moves `lastActiveAt`; removes the mute when it is 7 days old, counted from `mutedAt` at the earliest), `pruneMutes(map, nowMs)`
- `topicService.mute(trend) -> { ok: true, undo() } | { ok: false, reason: 'limit' | 'disabled' }`, `unmute(topicId)`, `isMuted(topicId)`, `getMutes() -> TopicMute[]` (newest first)
- `TopicService.init` takes `muteStore`; `startSync` syncs both stores; changes dispatch `TOPICS_CHANGED_EVENT`

- [ ] **Step 1: Write failing tests:** the 21st mute is refused; muting a watched topic leaves a tombstone, and `undo` brings back its posts with their seen and reported marks and removes the mute; watching a muted topic unmutes it; a muted topic gives no match toast and isn't in the hourly digest; a mute ends only after a read that finds nothing newer than 7 days, also when the feed is gone, and never because the device was off; muting again after removal survives a merge with the tombstone; merging is commutative and idempotent; `parseRows` drops malformed rows; a later `lastActiveAt` alone queues an upload once a day; two tabs muting different topics keep both.
- [ ] **Step 2: Run** `node --test tests/unit/`. Expected: the new tests fail.
- [ ] **Step 3: Implement,** following `topicRecords.js`, `topicRemote.js` and `WatchStore`.
- [ ] **Step 4: Run again.** Expected: pass.

### Task 2: Collecting for mutes, and the setting

**Files:** Modify `src/topics/TagService.js`, `src/topics/topicCollection.js`, `src/topics/TopicService.js`, `src/handlers/ItemHandler.js`, `src/watch/WatchedTab.js`, `src/main.js`, `src/components/ConfigModal.js`; extend their unit tests.

**Interfaces:**

- `tagService.isEnabled()` becomes `isCollecting()` (badges on, or anything muted, while trending topics are on) and `areBadgesOn()`. Every caller takes the one it means: badges, the `#` menu and the tagged line use `areBadgesOn()`.
- `pruneCollection(topics, nowMs, { keepIds })`; `CollectionStore` deletion of all but some ids.
- `tagService.mutedTagsFor(post) -> Tag[]`: tags in muted topics; empty if a tag is in a watched topic.

- [ ] **Step 1: Write failing tests:** nothing muted and badges off: no reads, lookups or database; a mute with badges off reads that topic at once and then only muted ones, without needing the trending list; muted topics come first among tag reads and are read when off the list; they survive the 7-day prune and the 20,000-post cap; turning badges off keeps muted topics' posts and deletes the rest; the last unmute with badges off closes the store and deletes what is left; a mute made in another tab starts collecting here; badges stay hidden while only muting collects; `TAGS_CHANGED_EVENT` follows a mute and an unmute.
- [ ] **Step 2: Run them.** Expected: the new tests fail.
- [ ] **Step 3: Implement,** and add the setting with the help "Hidden posts are counted in the status bar; click the count to see them. Mute a topic with M on Home, from a badge's menu or in the Watched tab".
- [ ] **Step 4: Run** `node --test tests/unit/`. Expected: pass.

### Task 3: Deciding what is muted

**Files:** Create `src/topics/feedMutes.js`, `tests/unit/feedMutes.test.mjs`.

**Interfaces (produces):** `decideMutes(entries: FeedEntry[], { before: Map<string, Tag>, settle: boolean }) -> { muted: Map<string, Tag>, waiting: Set<string> }`. The `Tag` is the one shown in the line. `before` is the last result; `settle` is true at a moment the user caused, or on a fresh feed.

- [ ] **Step 1: Write failing tests:**
  - with `settle`, every matching post is muted, the selected one too; without it, a new match is muted only if `below`, and one already muted stays so wherever it is
  - a post that no longer matches is shown at once, whatever `settle` says
  - an exempt post is never muted; a group is muted whole when its first post matches, also when that one is hidden for another reason; not at all if any post in it is exempt; only the later post when only that matches; nothing for a later post inside an unrolled thread
  - a group is muted at once or waits as a whole: if any of its posts is on screen or above, it waits
  - a post in two muted topics gives the first tag
- [ ] **Step 2: Run them.** Expected: module not found.
- [ ] **Step 3: Implement.** The rule that a match waits belongs only here.
- [ ] **Step 4: Run again.** Expected: pass.

### Task 4: Hiding posts on Home

**Files:** Create `src/handlers/mutedPosts.js`; modify `src/handlers/FeedItemHandler.js`, `src/handlers/ItemHandler.js`, `src/assets/css/style.css`; create `tests/e2e-fake/topic-muting.spec.ts`.

**Interfaces:**

- Consumes: `mutedTagsFor`, `decideMutes`.
- Produces: `FeedItemHandler.refreshMutes({ settle })`; `isMutedNow(item) -> Tag | null`, asked by `filterItem`, the reply-context pass, marking unread and the filter enforcement; class `topic-muted` on muted posts, with `filtered` too in Hide mode; status bar button `.bsky-nav-muted-count`.

- [ ] **Step 1: Write failing end-to-end tests (Hide):** each reason hides its post; a repost of a listed post; a group, and one with an exempt post; own, watched-thread and watched-topic posts stay; `j`/`k`, the counts and the feed map skip hidden posts; "2 in muted topics" doesn't count posts also hidden as read or by a text filter; clicking it shows them under their line and again hides them; they stay revealed when more posts load and not after a feed change; a match arriving for a post on screen waits until `,`, a sort or a filter change, and for one below doesn't; before the first scroll, click or key it doesn't wait; marking unread and reply context don't bring a muted post back; Bluesky redrawing it neither; read state is unchanged; everything muted shows "Every post here is in a muted topic." with the load buttons; profiles and post pages are unaffected.
- [ ] **Step 2: Run** `npx playwright test --config=tests/playwright.config.ts --project=fake topic-muting.spec`. Expected: fail.
- [ ] **Step 3: Implement.** `settle` at: a freshly loaded feed until the first input, a feed tab change, `,`, loading newer posts, sort, and a filter or hide-read change. Keep the reader's place as `revealWatchedPosts()` does. Fill `exempt` from `watchService.isWatched` for the post, its thread's root and its parent.
- [ ] **Step 4: Run again,** and the existing `feed`, `filter`, `threads` and `topic-*` specs. Expected: pass.

### Task 5: Collapsing posts

**Files:** Modify `src/handlers/mutedPosts.js`, `src/handlers/FeedItemHandler.js`, `src/assets/css/style.css`; extend the spec from Task 4.

- [ ] **Step 1: Write failing tests (Collapse):** the stub reads "Muted: name · @author · Show" with the reason in its tooltip; one stub for a group; `j`/`k`, counts and the feed map skip it; Tab reaches **Show**, and Enter opens the post, selects it and keeps it open until a reload; the stub survives a redraw and never doubles; switching the setting converts both ways at once; nothing in the status bar; light, dim and dark, and 375 px wide.
- [ ] **Step 2: Run them.** Expected: fail.
- [ ] **Step 3: Implement.** The post's content is hidden by class; the stub is the script's own node, placed as the topic badge places its line.
- [ ] **Step 4: Run again.** Expected: pass.

### Task 6: Muting and unmuting

**Files:** Create `src/topics/muteToast.js`; modify `src/handlers/FeedItemHandler.js`, `src/topics/topicMenu.js`, `src/topics/topicsPanel.js`, `src/watch/WatchedTab.js`, `src/components/ShortcutOverlay.js`, `src/assets/css/style.css`; extend unit tests and the spec.

**Interfaces (produces):** `showMuteToast({ message, onUndo })`, `role="status"`, one at a time, 10 seconds, waiting while hovered or focused.

- [ ] **Step 1: Write failing tests:** `M` on a post in one topic mutes it, hides its posts at once, keeps the reader's place and selects the next shown post; in two topics it opens the menu; in none it says "No trending topic on this post"; with badges off it says "Turn on Show topic badges on posts to mute with M"; `M` on a profile still mutes the account, and does nothing while typing; the menu's **Mute topic** and **Unmute topic**; the Watched tab's Mute button, "Muted topics" section with counts, and a refused 21st mute; **Undo** restores posts, selection and a former watch; the message shows with notification toasts off.
- [ ] **Step 2: Run them.** Expected: fail.
- [ ] **Step 3: Implement.** The count in the message is taken after the feed was filtered; elsewhere than on Home it is left out.
- [ ] **Step 4: Run again.** Expected: pass.

### Task 7: Docs and final checks

- [ ] **Step 1: Update the docs:** README (a "Muting topics" section, the shortcut table, the setting) and AGENTS.md (collecting apart from badges, `settle`, `isMutedNow`, the `topicmute` table).
- [ ] **Step 2: Run the full suite** (unit, fake server, Chromium, Firefox, ESLint, Prettier) and compare failures with commit `8c7ea074`.
- [ ] **Step 3: Live, signed out:** seed a mute of a busy topic on bsky.app; confirm its posts are hidden or collapsed on a feed that shows some, and note how many were caught. A feed without any shows only that nothing breaks.

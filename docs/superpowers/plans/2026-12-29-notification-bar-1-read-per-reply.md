# Notification Bar Part 1: Read Per Reply — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A watched thread's new replies and quotes clear one at a time, as each is read or the thread is marked seen, instead of all at once when the thread is opened.

**Architecture:** Entries in a watch's `unseen` lists gain optional `readAt` / `unreadAt` marks, handled by one small pure module. Records are the only source for counts: the script's read state (`state.seen`) is copied into the marks by `WatchService`, when a post is read and whenever it reloads. The thread page's "New" marks come from the same entries, replacing the `seenBatch` copies.

**Tech Stack:** Vanilla JS modules, Node test runner, Playwright against the fake Bluesky.

**Spec:** [2026-12-29-notification-bar-design.md](../specs/2026-12-29-notification-bar-design.md), "Part 1" and "What marks things read". Parts 2 and 3 get their own plans.

## Global Constraints

- The newest mark wins. An entry with no marks is unread.
- Merges keep the latest of each mark. An item one copy knows but no longer lists stays gone.
- Read entries are hidden 24 hours after they were read, and removed 7 days after, so that a later unread mark from another device isn't taken for a dismissal.
- Records without marks stay valid. Older versions of the script must be able to read new records.
- Every count uses the same definition of unread: Watched tab, nav badge, bells, hide-read's exception.
- Opening a thread, a watch toast or a Watched tab link clears no replies or quotes. Opening the watched post's page clears its reposts. "Mark seen" clears everything in the watch.
- `seenBatch` is no longer written. Live ones are honored until they expire.
- Reposts have no read marks.
- Leave all changes uncommitted. No `git stash`. Never run `test:real`. US English. Files changed must pass Prettier; add no new ESLint problems.

## Review Focus

- **A record that went through an older version and lost its marks:** the reply doesn't return as new, as its read time is copied again from the read state (Task 2).
- **One reply in two watches (a post and a reply under it are both watched):** reading it clears both (Task 2).
- **A tab that has been open a while:** reading a reply there clears it in storage, even if another tab found it (Task 2).
- **A round where some replies were already read:** the toast counts only the unread ones, and there is none if all were read (Task 2).
- **Another device's clock ahead, or read and unread in the same millisecond:** the reader's latest action here still wins (Tasks 1 and 2).

---

### Task 1: Read marks in the records

**Files:**

- Create: `src/watch/readMarks.js`
- Modify: `src/watch/watchRecords.js`, `src/watch/engagement.js`, `src/watch/watchRemote.js`
- Test: create `tests/unit/watchReadMarks.test.mjs`; update `watchRecords`, `watchSeenBatch`, `watchEngagement`, `watchRemote`

**Interfaces (produces):**

- `READ_KEPT_MS = 24 * 60 * 60 * 1000`
- `isUnread(entry): boolean` — no `readAt`, or `unreadAt` later than `readAt`
- `withRead(entry, atIso): entry` — `readAt` becomes the later of the two; same object if nothing changes
- `readNow(entry, nowIso): entry` — a reader's action: `readAt` is `nowIso`, or `unreadAt` if that is later
- `unreadNow(entry, nowIso): entry` — `unreadAt` is `nowIso`, or 1 ms after `readAt` if that is not earlier
- `mergeMarks(a, b): entry` — `a` with the later of each mark
- `isReadExpired(entry, nowMs): boolean` — not unread, and `readAt` at least `READ_KEPT_MS` ago
- `markRepostsSeen(record, nowIso)` in `watchRecords.js` — empties `reposts.unseen` only; same object if already empty

- [ ] **Step 1: Write the failing tests** in `watchReadMarks.test.mjs`

```js
const T1 = '2026-12-29T10:00:00.000Z';
const T2 = '2026-12-29T11:00:00.000Z';

test('an entry is unread until read, and again once marked unread later', () => {
  assert.equal(isUnread({}), true);
  assert.equal(isUnread({ readAt: T1 }), false);
  assert.equal(isUnread({ readAt: T1, unreadAt: T2 }), true);
  assert.equal(isUnread({ readAt: T1, unreadAt: T1 }), false);
});

test("the reader's action wins over marks dated the same time or later", () => {
  assert.equal(isUnread(readNow({ unreadAt: T2 }, T1)), false);
  assert.equal(isUnread(unreadNow({ readAt: T1 }, T1)), true);
  assert.equal(isUnread(unreadNow({ readAt: T2 }, T1)), true);
});

test('a copied read time never undoes a later unread mark', () => {
  assert.equal(isUnread(withRead({ unreadAt: T2 }, T1)), true);
});

test('merging keeps the latest of each mark, either way round', () => {
  const a = { uri: 'x', readAt: T1 };
  const b = { uri: 'x', readAt: T2, unreadAt: T1 };
  for (const m of [mergeMarks(a, b), mergeMarks(b, a)]) {
    assert.equal(m.readAt, T2);
    assert.equal(m.unreadAt, T1);
  }
});
```

Also, for a watch with replies r1 and r2 and quotes q1 and q2, r1 and q1 read (use each test file's existing builders):

- `unseenBreakdown(record)` deep-equals `{ replies: 1, reposts: 0, quotes: 1 }`.
- `mergeWatch` of a copy with r1 read and one without marks gives r1 read, in both orders. Same for q1.
- `mergeWatch` where one copy knows r1 but doesn't list it drops r1.
- `pruneWatches` keeps r1 and q1 at 23 h 59 min after `readAt`, drops them at 24 h, and keeps r2 and q2.
- `sortForList` puts a watch with only read entries below one with an unread entry, by last activity.
- `markWatchSeen` empties all three lists, writes no `seenBatch`, and leaves an existing one alone.
- `markRepostsSeen` leaves replies and quotes alone.
- `parseWatchRows` turns `readAt: '2026-12-29T10:00:00Z'` into `T1`, and drops a mark that isn't a valid time.
- `changedIds` lists a record when only a mark changed.

- [ ] **Step 2: Run** `node --test tests/unit/watchReadMarks.test.mjs` — Expected: FAIL, module not found
- [ ] **Step 3: Implement** the interfaces. `unseenBreakdown` counts replies and quotes with `isUnread`. `newestUnseenTime` looks at unread entries only. `mergeWatch` and `mergeListing` combine duplicates with `mergeMarks`. `pruneWatches` drops expired entries from `unseen` and `quotes.unseen`. Remove `batchFromReplies` if nothing uses it.
- [ ] **Step 4: Update existing tests** that expect `markWatchSeen` or `markSeen` to write a batch. Keep those on reading, merging and expiring batches, building the batch by hand.
- [ ] **Step 5: Run** `node --test tests/unit/` — Expected: PASS

### Task 2: The service keeps marks current

**Files:**

- Modify: `src/watch/WatchService.js`
- Test: `tests/unit/watchService.test.mjs`, `tests/unit/watchSeenBatch.test.mjs`

**Interfaces:**

- Consumes: Task 1.
- Produces:
  - `init({ ..., readTimeOf })` — `(postId) => string | undefined`, default `() => undefined`
  - `notePostRead(postId, isRead: boolean): void`
  - `isListedPost(postId): boolean` — any live watch lists it as a reply or quote, read or not
  - `isReadPost(postId): boolean` — listed, and read in every watch listing it
  - `markRepostsSeen(postId): void`
  - `newReplyBatches(): {[postId]: {at, replies: {rkey, uri, indexedAt}[]}}` — replaces `recentlySeenBatches`

- [ ] **Step 1: Write the failing tests**, one per line:

- `notePostRead('r1', true)` with r1–r5 unseen leaves `unseenCountFor` at 4 and saves once. A second call doesn't save.
- `notePostRead('r1', false)` brings the count back to 5.
- With r1 unseen in two watches, one call lowers both counts.
- A stale tab: tab A finds r1 after tab B loaded; `notePostRead('r1', true)` in B leaves it read in storage.
- `notePostRead` for a post no watch lists doesn't save or notify.
- With `readTimeOf` returning a time for r1, the count excludes r1 after `init`, after `startSync`, and after the page becomes visible.
- A record whose marks were dropped by an older version: r1 is still read after a refresh.
- `handleResult` finds r1 (already read) and r2: the toast plan gets r2 only. With both read, `showToasts` isn't called.
- The same for quotes.
- `markRepostsSeen` clears reposts, keeps replies and quotes, and doesn't save when there are none.
- `newReplyBatches()` lists a watch's replies, read or not, plus those of a live `seenBatch`, each once. `at` is the newest `indexedAt` among them. Quotes aren't included. A watch with none is left out.

- [ ] **Step 2: Run** `node --test tests/unit/watchService.test.mjs` — Expected: the new tests FAIL
- [ ] **Step 3: Implement.** One private method copies read times into the map with `withRead`, called at the end of `_refresh`, `init` and `startSync`, and in `handleResult` after new items are added. Filter `newReplies` and `newQuotes` by `isUnread` after that. `at` must not be `updatedAt`: reading a reply changes that, and `newRepliesElsewhere` compares `at` with when a thread was loaded to spot deleted replies.
- [ ] **Step 4: Run** `node --test tests/unit/` — Expected: PASS

### Task 3: Reading and opening on the page

**Files:**

- Modify: `src/main.js` (init, toast `onClick`, `setContextFromUrl`), `src/handlers/ItemHandler.js` (`markPostRead`), `src/handlers/PostItemHandler.js`, `src/watch/WatchedTab.js` (`_onPanelClick`)
- Test: `tests/e2e-fake/watch-new-replies.spec.ts`, `tests/e2e-fake/watch-reposts-quotes.spec.ts`

**Interfaces (consumes):** everything Task 2 produces.

- [ ] **Step 1: Write the failing browser tests** in `watch-new-replies.spec.ts`, using its `watchAndGetNewReplies` and `openFromWatchedTab`. "Unread" is the bell's count and the Notifications badge.

- `opening the thread keeps its new replies; reading one leaves the other two`: after opening, unread is 3. After `j` off the first, the stored entry for it has `readAt`, the other two don't, and unread is 2 on Home after a reload.
- `clicking the toast clears nothing`: unread is 3 after the thread opens.
- `reading a new reply in the feed clears it`: give one new reply `timeline: true`, load it on Home, move off it with `j`; unread is 2.
- `. on a read reply makes it new again`: unread goes 3, 2, 3, and its "New" mark returns.
- `Mark seen clears the thread`: unread is 0, and opening the thread marks nothing.

In `watch-reposts-quotes.spec.ts`:

- `opening the watched post clears its repost, not its quote`.
- `a quote opened on its own page is read on moving off it`, with `savePostState` off.

- [ ] **Step 2: Run** `npx --no-install playwright test --config=tests/playwright.config.ts --project=fake e2e-fake/watch-new-replies.spec e2e-fake/watch-reposts-quotes.spec` — Expected: the new tests FAIL
- [ ] **Step 3: Implement**
  - `main.js`: pass `readTimeOf: (id) => state.seen?.[id]`. The toast's `onClick` only navigates. A URL change to a post calls `markRepostsSeen`.
  - `markPostRead`: after the state is updated, call `notePostRead(postId, !!seen[postId])`.
  - `PostItemHandler`: use `newReplyBatches()`. `isReplyRead` is true for `state.seen` or `isReadPost`. `markItemRead`'s exception to "Save post state" also covers `isListedPost(postId)`.
  - `WatchedTab`: a link click no longer marks the thread seen. Topic links are unchanged.
- [ ] **Step 4: Update existing tests** that expect opening to clear the watch or to store a `seenBatch`. Every "New" mark, `]`/`[` and second-device check must still hold as written.
- [ ] **Step 5: Run** all of `e2e-fake/watch-`, in `fake` and `fake-firefox` — Expected: PASS

### Task 4: Read replies in the Watched tab, and docs

**Files:**

- Modify: `src/watch/watchedList.js`, the stylesheet's `.bsky-nav-watched-reply` rules, `README.md` (watched threads section and the thread page paragraph after it), `AGENTS.md` (the `src/watch/` entry)
- Test: `tests/unit/watchedList.test.mjs`, `tests/e2e-fake/watch-threads.spec.ts`

**Interfaces:** `postEntry` view models gain `isRead: boolean`.

- [ ] **Step 1: Write the failing tests**

- `buildWatchedEntries` with r1 read and r2 not: `replies` holds both with `isRead` true and false, and `summary` is `1 new reply`.
- Entries read 24 hours ago or more are left out even before storage is pruned.
- Markup: a read row has the class `bsky-nav-watched-reply-read` and visually hidden text "Read". With only read rows, there is no "Mark seen" button and no `bsky-nav-watched-entry-unseen`.
- Browser: after reading one of the new replies, the Watched tab shows it dimmed, with the others as before.

- [ ] **Step 2: Run** `node --test tests/unit/watchedList.test.mjs` — Expected: FAIL
- [ ] **Step 3: Implement.** Dim it as `.bsky-nav-watched-topic-post-seen` is, and reuse the existing visually hidden class if there is one.
- [ ] **Step 4: Update the docs:** what clears a new reply, that opening a thread doesn't, that read ones stay dimmed for a day, and in `AGENTS.md` the marks, their merge rule and what is left of `seenBatch`.
- [ ] **Step 5: Run everything:** `node --test tests/unit/`, `node --test tools/fake-bluesky/test/`, the full `fake` and `fake-firefox` projects in the background, and Prettier and ESLint on the changed files — Expected: PASS, with no new ESLint problems. List any test that needed a retry.

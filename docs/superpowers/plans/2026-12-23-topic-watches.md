# Topic Watches Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the user watch Bluesky trending topics from the Watched tab, get digests of their new posts, keep them after they leave the top 25, and hear about new topics.

**Architecture:** Pure modules in `src/topics/` hold the record, trend and wording rules. A `TopicService` singleton joins them to a `TopicPoller`, a store and the existing toasts. The store shares `WatchStore`'s merge-and-push code through a new base class. The Watched tab renders two extra sections. `WatchService` and its records are not changed.

**Tech Stack:** Vanilla ES modules, Vite userscript, `@atproto/api`, SurrealDB through `StateManager`, `node:test`, Playwright with the fake Bluesky.

**Spec:** [2026-12-23-topic-watches-design.md](../specs/2026-12-23-topic-watches-design.md)

## Global Constraints

- Work only in `.worktrees/topic-watches`. Never use `git stash`. Never touch `.claude/settings.local.json`.
- Do not commit or push; the user asks for that. Don't edit `dist/`. Each task ends with its changes uncommitted.
- Never run `test:real` or log in to bsky.app. Tests use only the fake Bluesky.
- New files pass `npx prettier --check` and `npx eslint`. Never reformat existing files; add no new ESLint errors.
- Existing thread-watch tests pass without being edited.
- US English. JSDoc on exports. Pure modules touch no `window`, `document` or `GM_*`.
- Topic feed URI: `at://did:plc:qrz3lhbyuxbeilrc6nekdqme/app.bsky.feed.generator/<topic>`.
- Values: 25 trends; round every 10 min; 2 s between requests; 2 feed pages of 100; busy = 10 posts in the last hour; due after 3 h if busy, else 1 h; join window 30 min; ended after 24 h without posts; ended topics checked hourly for 7 days; seen posts listed 24 h; 20 active and 50 total watched topics; 1,000 `known`; 200 `posts`; 50 posts per list page; topic ids remembered 30 days; hourly digest names 5; at most 3 separate match toasts, more become one; tombstones 30 days.
- Watching is the only control. Only "Stop watching" removes a topic.
- All remote and API text is escaped, and links go through `safeAppPath`.

## Review Focus

1. **A feed answers 200 with no posts:** the topic keeps its posts and isn't ended early. (Task 1)
2. **Page 2 of a feed fails:** page 1 still counts and the topic isn't skipped or ended. (Task 4)
3. **A trend lacks a category, description or link, or has an unknown status:** it is still listed, with those parts blank. (Task 2)
4. **Keywords with punctuation or non-Latin text** (`C++`, `日本`): they match literally and never throw. (Task 2)
5. **Toasts are turned off, then on days later:** one digest, not a backlog. (Task 5)

## File Structure

| File                         | Responsibility                                                                     |
| ---------------------------- | ---------------------------------------------------------------------------------- |
| `src/topics/topicRecords.js` | Pure: watched-topic record, new posts, due rules, ending, seen, merge              |
| `src/topics/topicTrends.js`  | Pure: parse trends, remember ids, filters, hourly digest                           |
| `src/topics/topicCopy.js`    | Pure: toast objects and wording                                                    |
| `src/topics/topicRemote.js`  | Pure: SurrealQL and row parsing for the `topicwatch` table                         |
| `src/topics/topicFeed.js`    | Reads trends and feeds, with or without the login; drops muted and blocked authors |
| `src/topics/TopicPoller.js`  | Rounds, gaps, visibility, one tab per round                                        |
| `src/topics/TopicService.js` | Singleton: public API, alerts, change event                                        |
| `src/topics/topicsPanel.js`  | Pure: view model and markup for both sections                                      |
| `src/watch/RecordStore.js`   | `WatchStore`'s generic parts, taking an adapter                                    |

Modified: `src/watch/WatchStore.js`, `src/watch/WatchedTab.js`, `src/api.js`, `src/main.js`, `src/components/ConfigModal.js`, `src/assets/css/style.css`, `tools/fake-bluesky/`, `README.md`, `AGENTS.md`, `doc/remote_state.md`.

### Shared shapes

```js
// TopicWatch
{ topicId, name, category, watchedAt, updatedAt, removedAt, clearedAt, endedAt, lastAlertAt,
  lastNewestAt, lastCheckedAt, baselined, knownBefore, known: [{ uri, at }], posts: TopicPost[] }
// TopicPost
{ uri, authorDid, authorHandle, authorName, authorAvatar, text, indexedAt, likeCount,
  seenAt, reportedAt, unfiltered }
// Trend
{ topicId, name, description, category, status, link, postCount, rank }
```

---

### Task 1: Watched-topic records

**Files:** Create `src/topics/topicRecords.js`; test `tests/unit/topicRecords.test.mjs`.

**Interfaces (produces):**

- `createTopicWatch(trend, nowIso) -> TopicWatch`; `removeTopicWatch(record, nowIso) -> TopicWatch` (tombstone); `isLiveTopic(record)`, `isEnded(record)`
- `applyTopicFeed(record, posts: TopicPost[], nowMs) -> TopicWatch`; `endTopic(record, nowMs)` for a missing feed
- `isBusy(record, nowMs)`, `isDue(record, nowMs, joinMs = 0)`, `needsCheck(record, nowMs, trendingIds: Set)`
- `unreported(record) -> TopicPost[]` (unseen, unreported, confirmed); `unseenPosts(record)`, `listedPosts(record, nowMs)`
- `markPostsSeen(record, uris, nowIso)`, `markReported(record, nowIso)` (also sets `lastAlertAt`)
- `mergeTopicWatch(a, b)`, `mergeTopicMaps(a, b)`, `pruneTopics(map, nowMs)`, `canAddTopic(map)`, `sortTopics(map)`

- [ ] **Step 1: Write failing tests.** Injected times, one test per line:
  - first `applyTopicFeed` sets `baselined`; posts from before `watchedAt` are only in `known`
  - an unknown post indexed after `watchedAt` is added; one indexed before is only added to `known`
  - the 1,001st known post drops the oldest and sets `knownBefore`; seeing the dropped one again adds nothing
  - `isBusy` is false at 9 posts in the last hour and true at 10
  - `isDue` when not busy: false at 59 min, true at 60; when busy: false at 179 min, true at 180; with `joinMs` of 30 min, true at 150; false with nothing unreported
  - newest post 24 h + 1 min old sets `endedAt`, and `posts` is kept
  - an ended record given a fresh post has `endedAt: null` and one unreported post
  - `applyTopicFeed(record, [], now)` keeps `posts`, and ends the record only when `lastNewestAt` is over 24 h old
  - `needsCheck` for an ended record: hourly within 7 days, false on day 8, true on day 8 when its id is trending
  - a post seen 25 h ago is left out of `listedPosts` for an active record and kept for an ended one
  - `unfiltered` posts are excluded from `unreported`, and a later filtered check that returns the same URI clears the flag
  - merge: `seenAt` and `reportedAt` set on either side win; the later `lastNewestAt` decides `endedAt`; a tombstone beats an older watch and loses to a newer one; `merge(a, b)` deep-equals `merge(b, a)`
  - `canAddTopic`: false at 20 active; ended ones don't count toward 20; false at 50 total
  - `pruneTopics` never drops an ended live record, and drops tombstones after 30 days
  - `sortTopics`: with unseen posts first, then by `lastNewestAt`, ended last
- [ ] **Step 2: Run** `node --test tests/unit/topicRecords.test.mjs`. Expected: fails, module not found.
- [ ] **Step 3: Implement the functions above.** `unfiltered` is set by the caller (Task 4).
- [ ] **Step 4: Run again.** Expected: all pass.

### Task 2: Trends, filters and wording

**Files:** Create `src/topics/topicTrends.js`, `src/topics/topicCopy.js`; tests `tests/unit/topicTrends.test.mjs`, `tests/unit/topicCopy.test.mjs`.

**Interfaces:**

- Consumes: `TopicWatch`, `unreported` (Task 1); `relativeTime`, `WATCHED_TAB_URL` from `src/watch/watchCopy.js`; `safeAppPath` from `src/watch/watchedList.js`.
- Produces:
  - `parseTrends(data) -> Trend[]`; `parseFilterList(text) -> string[]`; `matchesFilters(trend, { keywords, categories }) -> boolean`
  - `noteTrends(memory, trends, { nowMs, filters, watchedIds, alertsOn }) -> { memory, matches: Trend[] }`
  - `takeHourlyDigest(memory, nowMs) -> { memory, topics: Trend[] }`
  - memory: `{ version: 1, ids: { [topicId]: { firstSeenAt, lastSeenAt } }, pending: Trend[], lastDigestAt }`
  - `topicDigestToast(records, nowMs)`, `matchToasts(trends, nowMs)`, `newTopicsToast(trends, nowMs)`. Each toast has `type: 'watch'`, `kind: 'topic'` and `openTopicId` (or null)

- [ ] **Step 1: Write failing tests:**
  - `parseTrends` keeps a trend without category, description or link, and an unknown status; drops one without an id; returns `[]` for `undefined`
  - keyword `iran` matches "Iran war" and not "Tirana"; `data center` matches in the description; `C++` and `日本` match literally; `(` doesn't throw
  - category matching ignores case; empty filters match nothing
  - the first `noteTrends` gives no matches and no `pending`
  - a new matching trend is in `matches` only; a non-matching one is in `pending` only; a watched one is in neither
  - an id that left 29 days ago is not new; one last seen 31 days ago is
  - `alertsOn: false` still records ids, with no matches or `pending`
  - `takeHourlyDigest`: empty at 59 min; at 60 min returns the topics by rank and clears `pending`; empty when nothing is pending
  - copy: `"Kerch Bridge attack: 6 new posts"` for one topic; three topics listed, then `"and 2 more topics"`; the preview is the first topic's most-liked unreported post; the hourly toast names five, then `"and 3 more"`; four matches give one toast and three give three
- [ ] **Step 2: Run** `node --test tests/unit/topicTrends.test.mjs tests/unit/topicCopy.test.mjs`. Expected: module not found.
- [ ] **Step 3: Implement.** Escape keywords for the regular expression. Use Unicode letter and number lookarounds for word edges, only on the sides where the keyword itself starts or ends with a letter or number, and not for scripts written without spaces (Han, Hiragana, Katakana, Thai).
- [ ] **Step 4: Run again.** Expected: all pass.

### Task 3: Storage and sync

**Files:** Create `src/watch/RecordStore.js`, `src/topics/topicRemote.js`; modify `src/watch/WatchStore.js`, `doc/remote_state.md`; tests `tests/unit/topicRemote.test.mjs`, `tests/unit/topicStore.test.mjs`.

**Interfaces:**

- Consumes: Task 1's merge and prune functions.
- Produces:
  - `class RecordStore({ getValue, setValue, remote, timers, adapter })` with `WatchStore`'s current methods, plus `pull(ids) -> Promise<object|null>`: read those remote rows, merge them locally and return the merged map, or null if the remote is off or fails
  - adapter: `{ gmKey, mapKey, idOf, merge, mergeMaps, changedIds, prune, buildUpserts, buildSelect, parseRows, buildCleanup }`
  - `WatchStore extends RecordStore`, with the same constructor and exports as now
  - `topicAdapter`, exported from `topicRemote.js`: key `bluesky_navigator_topic_watches`, table `topicwatch`

- [ ] **Step 1: Write failing tests:** a round trip through upsert and `parseRows` deep-equals the record; ids outside `[a-zA-Z0-9]` are skipped; malformed rows are dropped; two saves from stale maps keep both topics; `pull` returns null when `queryAll` rejects, leaving local data unchanged; `pull` picks up another device's `reportedAt`.
- [ ] **Step 2: Run them.** Expected: module not found.
- [ ] **Step 3: Move the generic code to `RecordStore`** and implement the adapter. A failed `pull` must not set `remoteFailed`.
- [ ] **Step 4: Run** `node --test tests/unit/`. Expected: all pass, with `watchStore` and `watchRemote` tests unedited.
- [ ] **Step 5: Document the `topicwatch` table** in `doc/remote_state.md`.

### Task 4: Reading trends and feeds

**Files:** Create `src/topics/topicFeed.js`, `src/topics/TopicPoller.js`; modify `src/api.js`; tests `tests/unit/topicFeed.test.mjs`, `tests/unit/topicPoller.test.mjs`.

**Interfaces:**

- Produces:
  - `BlueskyAPI.getTrends(limit)` and `BlueskyAPI.getFeed(uri, { cursor, limit })`, written like `getQuotes`
  - `createTopicSource({ api, fetch }) -> { mode: 'login' | 'public', ready(): Promise<boolean>, getTrends(): Promise<Trend[]>, getPosts(topicId, sleep): Promise<{ status: 'ok' | 'gone', posts }> }`
  - `class TopicPoller({ source, getTopics, onTrends, onFeed, onRoundDone, onStatus, claim, timers, visibility })` with `start()`, `stop()`, `runRound()`, `checkNow(topicId)`
  - `createRoundClaim({ getValue, setValue, timers, tabId }) -> { claim(): Promise<boolean> }`, GM key `bluesky_navigator_topic_round`

- [ ] **Step 1: Write failing tests:**
  - with `api`, no request goes through `fetch`; if login fails, `ready()` is false, the round makes no requests and `onStatus('loginFailed')` is called
  - without `api`, requests go to `https://public.api.bsky.app/xrpc/` with no credentials, and posts are `unfiltered: true`
  - posts whose author's `viewer` has `muted`, `mutedByList`, `blocking`, `blockingByList` or `blockedBy` are dropped; in public mode, posts whose post or author label is `!no-unauthenticated` are dropped
  - `UnknownFeed` and "could not find feed" give `gone`; a 500 or a network error throws
  - page 2 failing returns page 1's posts with `ok`; an empty feed gives `ok` and `[]`
  - a failing topic doesn't stop the next one; a 429 ends the round; a failed `getTrends` still lets topics be checked
  - a hidden page makes no requests; becoming visible runs a round only if 10 minutes have passed since the shared last round
  - two claims on one store at the same time: exactly one is true
- [ ] **Step 2: Run them.** Expected: module not found.
- [ ] **Step 3: Implement.** `claim()` writes `{ startedAt, tabId }`, waits 100 ms and reads it back. Public mode has its own 60-second pause after a 429.
- [ ] **Step 4: Run** `node --test tests/unit/`. Expected: all pass.

### Task 5: Service, settings and toasts

**Files:** Create `src/topics/TopicService.js`; modify `src/main.js`, `src/components/ConfigModal.js`; test `tests/unit/topicService.test.mjs`.

**Interfaces:**

- Consumes: Tasks 1-4.
- Produces `topicService` (singleton of `class TopicService`) and `TOPICS_CHANGED_EVENT = 'bsky-nav-topics-changed'`:
  - `init({ store, source, enabled, alertsOn, filters, toastsOn, showToasts, notify, getValue, setValue, now, timers, visibility })`, `applyConfig({ enabled, alertsOn, filters, toastsOn })`, `startSync()`
  - `watch(trend) -> { ok, reason? }` (`'limit' | 'disabled'`), `unwatch(topicId)`, `isWatched(topicId)`, `getTopics()`, `getTrends()`
  - `markListed(topicId, uris)`, `trendsOpened()`, `isNewSinceOpened(topicId)`, `status() -> 'ok' | 'loginFailed' | 'public'`
- Settings keys: `trendingTopics` (checkbox, on), `topicAlerts` (checkbox, off), `topicKeywords` (text), `topicCategories` (text). The last three show only when `trendingTopics` is on, and the last two only when `topicAlerts` is on too.

- [ ] **Step 1: Write failing tests** with a fake source, store and clock:
  - `watch` checks at once and shows no toast
  - three topics due in one round give one toast; one due in 20 minutes joins it; one due in 40 doesn't
  - before a toast, `store.pull` runs; if it returns the posts as reported elsewhere, there is no toast; if it returns null, the toast is shown
  - posts passed to `markListed` first are not reported
  - with `toastsOn: false` nothing is shown or marked reported; turning it on after three days gives exactly one topic digest at the next round
  - a matching trend toasts in the same round; three non-matching ones give one toast at the hour
  - a topic missing from `getTrends` stays in `getTopics()` and still reports
  - `gone` ends the topic without a toast of its own
  - `enabled: false` stops the poller and keeps the records
- [ ] **Step 2: Run it.** Expected: module not found.
- [ ] **Step 3: Implement the service** and wire it into `main.js` beside `watchService` (init, `onConfigSave`, remote sync). Clicking a toast opens the Watched tab with `openTopicId` expanded, or at Trending now when it is null.
- [ ] **Step 4: Start the Watched tab when `watchThreads` or `trendingTopics` is on,** in both places in `main.js`. The bell badge still follows `watchThreads` only.
- [ ] **Step 5: Run** `node --test tests/unit/` and `npm run build`. Expected: all pass; the build succeeds.

### Task 6: The Watched tab sections

**Files:** Create `src/topics/topicsPanel.js`; modify `src/watch/WatchedTab.js`, `src/assets/css/style.css`; test `tests/unit/topicsPanel.test.mjs`.

**Interfaces:**

- Consumes: `topicService` (Task 5).
- Produces `topicsPanelHtml({ topics, trends, expandedIds: Set, pages: Map, status, nowMs, isNew }) -> string`. Hooks for the tab and tests: `data-topic-id`, `data-topic-action="toggle | watch | unwatch | more"`, `data-topic-section="watched | trending"`. `WatchedTab` takes `{ service, topics, config }`.

- [ ] **Step 1: Write failing tests:** names and post text containing `<img onerror>` are escaped; a `javascript:` link becomes `#`; a topic not in `trends` says "off the list"; an ended one says "Ended"; 60 posts list 50, then "and 10 more"; seen posts have the dimmed class; the bell has `aria-pressed` and a label naming the topic; `public` and `loginFailed` show their notices; no trends shows "Trending topics aren't available right now."
- [ ] **Step 2: Run it.** Expected: module not found.
- [ ] **Step 3: Implement the markup, then the tab wiring.** Expanding, or "more", calls `markListed` with just the posts now shown. Expanded topics, pages and scroll position go in `sessionStorage` so Back from an opened post restores them. Keep focus on the same control after a redraw. Threads show only when `watchThreads` is on, and topics only when `trendingTopics` is on. The tab's count stays threads-only.
- [ ] **Step 4: Style** with the existing `bsky-nav-watched-*` look and theme colors, usable at 375 px wide.
- [ ] **Step 5: Run** `node --test tests/unit/` and `npm run build`. Expected: pass.

### Task 7: Fake Bluesky and end-to-end tests

**Files:** Modify `tools/fake-bluesky/world/world.mjs`, `world/builders.mjs`, `fake/xrpc.mjs`, `ENDPOINTS.md`; test `tools/fake-bluesky/test/xrpc.test.mjs`; create `tests/e2e-fake/topic-watches.spec.ts`.

**Interfaces (produces):** `worldBuilder().withTrends([{ id, name, category, posts }])`; `world.trends` (ordered, editable by tests); `world.topicFeeds: Map<id, uri[]>`, where a deleted id answers `UnknownFeed`. Without `withTrends`, both endpoints answer exactly as they do now.

- [ ] **Step 1: Write failing fake tests:** `getTrends` respects `limit` and rejects 26 with `InvalidRequest`; a topic feed pages by 100; a removed feed gives 400 `UnknownFeed`; a world without trends is unchanged.
- [ ] **Step 2: Implement, then run** `node --test tools/fake-bluesky/test/`. Expected: pass.
- [ ] **Step 3: Write the end-to-end tests,** moving the page clock as `watch-threads.spec.ts` does:
  - watching from the list moves the topic to the watched section
  - a watched topic that leaves the trends stays listed as "off the list" and still sends a digest
  - clicking the digest opens the tab with that topic expanded; its posts dim and the count clears
  - opening a post and going Back keeps the topic expanded with its posts
  - a topic with no posts for 24 hours says "Ended", survives a reload, resumes on a new post, and goes only on "Stop watching"
  - a filter match toasts; other new topics arrive in one hourly toast
  - two tabs in one context give one digest between them
  - a muted author's post is neither listed nor counted
  - with `watchThreads` off, the tab still shows topics
  - with `trendingTopics` off, there are no topic requests or sections
- [ ] **Step 4: Run** `npx playwright test --config=tests/playwright.config.ts --project=fake topic-watches.spec watch-`. Expected: all pass, with the `watch-*` specs unedited.

### Task 8: Documentation and full checks

**Files:** Modify `README.md`, `AGENTS.md`.

- [ ] **Step 1: Document** the feature and its four settings in `README.md`, and `src/topics/`, `RecordStore` and the GM keys in `AGENTS.md`.
- [ ] **Step 2: Run the full checks:** unit tests, ESLint and Prettier on changed files, the build, and the `fake` and `fake-firefox` projects in staggered shards of at most 6 workers in all. Expected: no failures beyond the known advisory Firefox test, "shows the replies of the post the scroll selected".
- [ ] **Step 3: Look at the tab** in the fake at 1280 px and 375 px, light and dark, from screenshots.

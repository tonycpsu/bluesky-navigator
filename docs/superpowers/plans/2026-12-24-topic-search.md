# Topic Search Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** List posts that quote a watched topic's posts, share its links or (optionally) reply to them, beyond the 150 or so its feed holds.

**Architecture:** Reading a topic's feed also yields what to search for. Once a round is through with watched topics, digests and tag reads, the poller runs the searches one request at a time, and `TopicService` adds what they find to the topic's record, marked with `via`.

**Tech Stack:** Vanilla ES modules, Vite userscript, `@atproto/api`, `node:test`, Playwright with the fake Bluesky.

**Spec:** [2026-12-24-topic-search-design.md](../specs/2026-12-24-topic-search-design.md)

## Global Constraints

- Work only in `.worktrees/topic-muting` (branch `feat/topic-tags`). Never use `git stash`. Never touch `.claude/settings.local.json`.
- Do not commit or push; the user asks for that. Don't edit `dist/`. Each task ends with its changes uncommitted.
- Never run `test:real` or log in to bsky.app. Tests use only the fake Bluesky.
- New files pass `npx prettier --check` and `npx eslint`. Never reformat existing files; add no new ESLint errors.
- Existing tests pass without being edited, except fixtures that must gain a new field.
- US English. JSDoc on exports. Pure modules touch no `window`, `document` or `GM_*`.
- With a login, nothing ever falls back to signed-out requests.
- Values: 100 posts a page; at most 3 pages a search; stop 10 minutes before the last complete search; links shared by 3 accounts; posts linking to more than 3 pages skipped; up to 5 threads, one page each; 2 seconds between requests; 200 posts a topic.
- `since` is never sent: Bluesky refuses it with these filters.
- Settings: `topicSearch`, **Find more posts in watched topics**, on. `topicReplies`, **Include replies to the topic's posts**, off. Each works without the other; both are shown when `trendingTopics` is on.
- Labels: **Quote**, **Shared link**, **Reply**.

## Decisions made here

- **Links are searched by their full address.** Checked live, signed out: Bluesky ignores `www.`, a final slash and `utm_` parameters, but tells `http` from `https` and refuses an address without either. The script's own short form can't be sent.
- **A search that reaches the page limit counts as complete.** Otherwise a busy topic would read 3 pages at every check. The same goes for the single page signed out.
- **A request holds what fits.** Checked live: an address of 7,575 characters works, one of 10,075 is refused (414). `quoted` and `urls` are each cut to 6,500 percent-encoded characters, parameter names included, most quoted or most shared first.
- **Only posts that aren't replies themselves are used as threads,** as `threadRootUri` needs a root.
- **Every post on a page that was read is used,** however old, since a post can be quoted before the topic lists it.
- **The user's own posts aren't added by search** when there is a login. The spec doesn't mention them.
- **Topics searched longest ago go first,** so that a round cut short doesn't always leave out the same ones.

## Review Focus

1. **Badges are turned on while searches run:** their topics are read next, not a round later. (Task 3)
2. **One malformed link in a topic** makes Bluesky refuse the whole request, which would stop all searching: it is never sent. (Task 1)
3. **The topic is stopped, or the setting turned off, during a search:** late results are ignored and nothing more is requested. (Task 3, Task 4)
4. **A post found by search is listed by the feed later:** the label goes, and seen and reported stay. (Task 2)
5. **The expired-login answer is also a 400:** it doesn't stop searching until reload. (Task 3)

## Shared shapes

```js
// SearchTargets: what a topic's feed gives to search for
{ quoted: string[], urls: string[], threads: { uri, replyCount }[] }
// SearchFilter: exactly one of these
{ embeddedAtUris: string[] } | { urls: string[] } | { threadRootUri: string }
// SearchPage
{ posts: TopicPost[], hiddenAuthors: string[], cursor: string | null, oldestAt: number | null }  // ms
// TopicPost and stored posts: optional `via: 'quote' | 'link' | 'reply'`; absent if listed
// TopicWatch: `searchedAt: string | null` (ISO)
```

---

### Task 1: Search requests and targets

**Files:** Modify `src/api.js`, `src/topics/publicApi.js`, `src/topics/topicFeed.js`, `src/topics/topicSignals.js`; extend `topicFeed.test.mjs`, `topicSignals.test.mjs` in `tests/unit/`.

**Interfaces (produces):**

- `BlueskyAPI.searchPosts(filter, { cursor, limit })` and the same on `createPublicApi`, both returning `{ posts, cursor }`. The first sends the header `atproto-proxy: did:web:api.bsky.app#bsky_appview`; the second asks `https://api.bsky.app/xrpc/` and shares the pause after a 429.
- `topicSignals.sharedUrls(postViews) -> string[]`: the distinct full addresses (`URL.href`) of links that posts by 3 accounts share, compared by `normalizeLink`.
- `topicSignals.isWorthListing(postView, via) -> boolean`
- `source.getPosts` also returns `targets: SearchTargets`.
- `source.search(filter, via, cursor?) -> Promise<SearchPage>`; `cursor` is always null in public mode.

- [ ] **Step 1: Write failing tests:**
  - two spellings of one page shared by 3 accounts between them give both addresses; by 2 accounts, none; an address that can't be parsed, a home page or a GIF is left out
  - `isWorthListing`: false for a `link` post whose text is empty or only the address, also when shortened as `bbc.com/news/arti...`; true if words remain, or if the words are themselves the link; false for any `via` with 4 different pages, true with 3; a `quote` without words is true
  - `quoted` holds listed posts with `quoteCount` over 0; `threads` those with `replyCount` over 0; posts dropped as muted or blocked are in neither
  - `search` sends `sort=recent`, `limit=100` and never `since`; drops muted, blocked and quote-muted authors with a login and `!no-unauthenticated` ones without; marks each post with `via`; reports `oldestAt` from all posts returned, dropped ones included; throws on an answer without a `posts` array
  - the user's own posts are left out with a login
- [ ] **Step 2: Run** `node --test tests/unit/topicFeed.test.mjs tests/unit/topicSignals.test.mjs`. Expected: the new tests fail.
- [ ] **Step 3: Implement.** For words, remove link facets whose text has no space (their ranges are in UTF-8 bytes), then look for any letter or digit.
- [ ] **Step 4: Run again.** Expected: pass.

### Task 2: Found posts in the record

**Files:** Modify `src/topics/topicRecords.js`, `topicRemote.js`, `topicCopy.js`; extend their unit tests.

**Interfaces (produces):** `applyFoundPosts(record, posts, nowMs, { hiddenAuthors = [], searchedAt = null } = {}) -> TopicWatch`. A `searchedAt` is stored only if later than the record's.

- [ ] **Step 1: Write failing tests:**
  - an unknown post indexed after `watchedAt` is stored with `via`; an earlier one only becomes known; one already listed keeps no `via`
  - `applyFoundPosts` never changes `lastNewestAt`, `lastCheckedAt` or `endedAt`, and returns an ended or stopped topic unchanged
  - 10 found posts in the last hour make a topic busy
  - `applyTopicFeed` with a stored found post removes `via`, keeps `seenAt` and `reportedAt`, and updates `updatedAt`
  - over 200 posts: hidden ones go first, then found ones oldest first, then listed ones
  - merging: a copy without `via` wins in either order; the later `searchedAt` wins; a copy without the field merges
  - `parseRows` keeps a valid `via` and drops any other value; a change of `searchedAt` alone queues no upload, a change of `via` does
  - `topicDigestToast` counts found posts, and previews a listed post with text even if a found one has more likes; with only found ones, the most liked of those
- [ ] **Step 2: Run them.** Expected: the new tests fail.
- [ ] **Step 3: Implement.** Add `searchedAt: null` to `createTopicWatch`, and the field to `mergeTopicWatch`, `parseRows` and `comparable`.
- [ ] **Step 4: Run** `node --test tests/unit/`. Expected: all pass.

### Task 3: Searching in rounds

**Files:** Create `src/topics/topicSearch.js`, `tests/unit/topicSearch.test.mjs`; modify `src/topics/TopicPoller.js` and its test.

**Interfaces:**

- Consumes: `source.search`, `targets` (Task 1).
- Produces: `createTopicSearch({ source, timers })` with
  - `noteTargets(topicId, targets)`, called for each watched feed read in a round; `clear()` when a round begins
  - `run({ getTopics, getOptions, request, onFound })`, where `getOptions() -> { search, replies }` is asked before each request and `request(what, read) -> Promise<{ outcome: 'done' | 'skip' | 'stop', value? }>` is the poller's: it takes a turn, keeps the gap and reads any due tag topics first
- `TopicPoller` takes `getSearchOptions()` (default: both off) and `onFound(topicId, { posts, hiddenAuthors, searchedAt })`, called once per page; `searchedAt` is null except in a last call once quotes and links are both complete.

- [ ] **Step 1: Write failing tests for `topicSearch`:**
  - paging stops at a page whose `oldestAt` is at or before `searchedAt` less 10 minutes (`watchedAt` if never searched), at one without a cursor, and after 3 pages; each counts as complete
  - a failed page keeps what earlier pages gave, leaves `searchedAt` null, and the next topic is still searched; a complete search reports the time it began
  - no request for a topic without targets, one that has ended, or one no longer watched; with nothing to search for, it isn't reported as searched
  - an `InvalidRequest` or `Forbidden` error, or status 403, ends all searching for the life of the object; `ExpiredToken`, a 500 and a timeout don't
  - replies: the 5 threads whose count grew most since they were last read, one page each; a thread not chosen keeps its old count, so it comes up later; a failed one is tried again; a failure leaves `searchedAt` alone
  - turning an option off during a run stops its further requests
- [ ] **Step 2: Write failing tests for `TopicPoller`:**
  - with both options off, a round's requests are the same as before
  - order: watched feeds, `onWatchedDone`, tag reads, searches; none after a round that was cut short
  - a tag read that becomes due during searches goes next; `checkNow` too
  - searches stop when the next round is due, the page is hidden, or a request is rate limited, and the next round starts on time
  - a request that never answers is abandoned when the page is shown again, and its result ignored
- [ ] **Step 3: Run them.** Expected: the new tests fail.
- [ ] **Step 4: Implement.** Reuse `_idle`, `_inTurn`, `_gap` and `_unlessAbandoned`, as tag reads do. `_request` must let `topicSearch` see the error of a skipped read.
- [ ] **Step 5: Run** `node --test tests/unit/`. Expected: all pass.

### Task 4: Service, settings and list

**Files:** Modify `src/topics/TopicService.js`, `src/topics/topicsPanel.js`, `src/main.js`, `src/components/ConfigModal.js`, `src/assets/css/style.css`; extend `topicService.test.mjs`, `topicsPanel.test.mjs`.

**Interfaces:** `topicSettings(config)` gains `searchOn` and `repliesOn`; `TopicService._handleFound(topicId, found)` applies `applyFoundPosts`. Hook for tests: `.bsky-nav-watched-topic-via`.

- [ ] **Step 1: Write failing tests:**
  - found posts are stored, and shown by the next digest without that digest waiting for searches
  - results are ignored for a topic stopped meanwhile and while topics are off; settings saved in another tab apply to the next request
  - feed listeners (tags) aren't told about found posts
  - a digest checks the authors of found posts for mutes as it does for listed ones
  - the panel shows each label once in the post's heading line, and none for a listed post or an unknown `via`
- [ ] **Step 2: Run them.** Expected: the new tests fail.
- [ ] **Step 3: Implement.** Help texts: "Also list new posts that quote a watched topic's posts or share its links. Uses one or two more requests per topic every 10 minutes" and "Also list new replies in the topic's most active threads. Uses up to 5 more requests per topic every 10 minutes".
- [ ] **Step 4: Run** `node --test tests/unit/` and the build. Expected: pass.

### Task 5: Fake Bluesky, end-to-end tests and docs

**Files:** Modify `tools/fake-bluesky/fake/xrpc.mjs`, its `ENDPOINTS.md` and `test/xrpc.test.mjs`; create `tests/e2e-fake/topic-search.spec.ts`; update `README.md`, `AGENTS.md`.

- [ ] **Step 1: Write failing fake-server tests, then implement `app.bsky.feed.searchPostsV2`:** the three filters, newest first, paging; 400 `InvalidRequest` for `since` with `urls` or `embeddedAtUris`, for no filter and for an address without `http(s)`; signed out, 403 for a cursor on `api.bsky.app` and for any request on `public.api.bsky.app`; `viewer` on authors only with a login. Muted authors are returned with their `viewer`, so that the script's own filter is what is tested.
- [ ] **Step 2: Write the end-to-end tests:** a quote and a shared link are listed with their labels, and a reply once its setting is on; a post by a muted author isn't; the digest counts them; a failing search leaves the feed's posts listed; signed out, the first page is listed; with both settings off no search is requested; the setting is kept after a reload.
- [ ] **Step 3: Run** `node --test tools/fake-bluesky/test/`, then `npx playwright test --config=tests/playwright.config.ts --project=fake topic-search.spec topic-watches.spec topic-tags.spec`, and after it the same with `fake-firefox`. Expected: pass.
- [ ] **Step 4: Update the docs:** README's "Watching trending topics" (what is found, labels, both settings, the signed-out limit); AGENTS.md's topic section (search order, `via`, `searchedAt`, no `since`, why full addresses).

### Task 6: Checks before handing over

- [ ] **Step 1: Run the full suite** (unit, fake server, Chromium, Firefox, ESLint, Prettier). Compare failures with those of commit `0c26e0e9`.
- [ ] **Step 2: Live, signed out:** load the build on bsky.app, watch a busy topic, and confirm that search requests succeed and that found posts have labels.
- [ ] **Step 3: Live, signed in, read-only, only once the user agrees to another use of the app password:** confirm that authors in search results have a `viewer`. If they don't, their posts are stored as unconfirmed and stay hidden with a login: safe, but search would list nothing, so confirm them with `getHiddenAuthors` before relying on it.

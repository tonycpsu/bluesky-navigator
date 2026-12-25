# Topic Tags Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Recognize which trending topics a post belongs to, show it as an optional badge, and count how much of the Home feed is tagged.

**Architecture:** A pure module turns posts into facts (address, quote, links, thread) and matches them against an index of listed posts. The existing topic rounds also read every trending topic every 30 minutes into an on-device collection. A `TagService` joins collection, post lookups and matching; handlers ask it for a post's tags and draw the badge beside the post's time.

**Tech Stack:** Vanilla ES modules, Vite userscript, IndexedDB, `BroadcastChannel`, `@atproto/api`, `node:test`, Playwright with the fake Bluesky.

**Spec:** [2026-12-23-topic-tags-design.md](../specs/2026-12-23-topic-tags-design.md)

## Global Constraints

- Work only in `.worktrees/topic-muting` (branch `feat/topic-tags`). Never use `git stash`. Never touch `.claude/settings.local.json`.
- Do not commit or push; the user asks for that. Don't edit `dist/`. Each task ends with its changes uncommitted.
- Never run `test:real` or log in to bsky.app. Tests use only the fake Bluesky.
- New files pass `npx prettier --check` and `npx eslint`. Never reformat existing files; add no new ESLint errors.
- Existing tests pass without being edited, except fixtures that must gain a new field.
- US English. JSDoc on exports. Pure modules touch no `window`, `document` or `GM_*`.
- With `topicBadges` off: no trending-feed reads, no post or handle lookups, no badges, no IndexedDB access.
- With a login there is never a fallback to the public API.
- Values: trending topics read every 30 min; 2 s between requests; 2 pages of 100; signals need listed posts by 3 different accounts; 500 posts per topic; 20,000 in all; topics kept 7 days; lookups 25 at a time.
- Setting: `topicBadges`, label **Show topic badges on posts**, default off, shown when `trendingTopics` is on.
- All API text is escaped, and links go through `safeAppPath`.

## Review Focus

1. **The same post is redrawn by React or its time element replaced:** one badge, never two or none. (Task 5)
2. **IndexedDB is blocked or full** (private windows): tags work from memory for this page, without errors on screen. (Task 2)
3. **A handle that changed or can't be resolved, or a deleted quoted post:** no tag from that signal and no endless retries. (Task 4)
4. **A link shared by a topic is a site's live page or video channel used by many stories:** only exact links count, never a host. (Task 1)
5. **The setting is turned off while a lookup or round is running:** late answers draw nothing. (Task 4)

## File Structure

| File                            | Responsibility                                                     |
| ------------------------------- | ------------------------------------------------------------------ |
| `src/topics/topicSignals.js`    | Pure: facts of a post, link comparison, the index, matching        |
| `src/topics/topicCollection.js` | Pure: adding listed posts, caps, expiry                            |
| `src/topics/CollectionStore.js` | IndexedDB per topic, change messages between tabs, memory fallback |
| `src/topics/PostFacts.js`       | Batched, cached lookups of post facts and handles                  |
| `src/topics/TagService.js`      | Singleton: tags for a post, counts, change event                   |
| `src/topics/topicBadge.js`      | DOM: the badge beside a post's time                                |
| `src/topics/topicMenu.js`       | DOM: the menu a badge opens                                        |

Modified: `src/topics/topicFeed.js`, `TopicPoller.js`, `TopicService.js`, `topicsPanel.js`, `src/watch/WatchedTab.js`, `src/handlers/ItemHandler.js`, `PostItemHandler.js`, `src/main.js`, `ConfigModal.js`, `style.css`, `tools/fake-bluesky/`, `README.md`, `AGENTS.md`.

### Shared shapes

```js
// PostFacts
{ uri, authorDid, replyRoot, replyParent, quote, links: string[] }   // null or [] when absent
// ListedPost: what the collection keeps
{ uri, quote, links, at }                                            // at: indexedAt, ms
// CollectedTopic
{ topicId, name, description, category, rank, listedAt, updatedAt, readAt, posts: ListedPost[] }
// Tag
{ topicId, name, reason: 'listed' | 'thread' | 'quote' | 'link' | 'continues', rank }
```

---

### Task 1: Signals and matching

**Files:** Create `src/topics/topicSignals.js`; test `tests/unit/topicSignals.test.mjs`.

**Interfaces (produces):**

- `factsOf(postView) -> PostFacts`; `normalizeLink(url) -> string | null`
- `buildTopicIndex(topics: CollectedTopic[]) -> TopicIndex`
- `tagsForFacts(facts, index, { rootFacts } = {}) -> Tag[]`; `tagsForId(rkey, index, authorDid?) -> Tag[]` (listed only)

- [ ] **Step 1: Write failing tests:**
  - facts from a plain post, a quote, a quote with media, a link card, a link in the text, and a reply; malformed views give empty facts
  - `normalizeLink`: drops query, fragment, trailing slash and `www.`; keeps `v` for `youtube.com/watch` and treats `youtu.be/x` as the same video; `null` for a bare home page, `tenor.com`, `klipy.com` and `giphy.com` hosts and their subdomains, and anything not http(s)
  - listed by URI and by rkey; an rkey match is refused when a known author differs
  - thread by root, and by parent; quote of a listed post; an outside post quoted by 2 listed posts doesn't match and by 3 does; the same for links
  - two articles on one host don't match each other
  - one listed post repeating a link counts once
  - a post tagged by a signal adds nothing: a quote of it gets no tag
  - the author's own reply whose root is tagged by quote gets `continues`; another person's reply doesn't
  - several topics: `listed` first, then rank; each topic once, with its strongest reason in the order listed, thread, quote, link, continues
- [ ] **Step 2: Run** `node --test tests/unit/topicSignals.test.mjs`. Expected: module not found.
- [ ] **Step 3: Implement.** The index holds maps from URI, rkey, quote and link to topics, so a lookup doesn't scan posts.
- [ ] **Step 4: Run again.** Expected: pass. Building an index of 20,000 posts takes under 200 ms.

### Task 2: The collection

**Files:** Create `src/topics/topicCollection.js`, `src/topics/CollectionStore.js`; tests `tests/unit/topicCollection.test.mjs`, `tests/unit/collectionStore.test.mjs`.

**Interfaces (produces):**

- `addListed(topic | undefined, trendOrName, posts: ListedPost[], nowMs) -> CollectedTopic`; `noteListed(topics, trends, nowMs)` (name, rank, `listedAt`); `pruneCollection(topics, nowMs) -> { topics, removedIds }`
- `class CollectionStore({ indexedDB, channel })`: `load() -> Promise<CollectedTopic[]>`, `put(topics)`, `remove(ids)`, `clear()`, `onChange(cb)`, `close()`. Database `bsky-nav-topics`, store `topics`, key `topicId`; channel name the same.

- [ ] **Step 1: Write failing tests:** merging keeps each URI once; the 501st post drops the oldest; over 20,000, whole unlisted topics go first, longest unlisted first, then the oldest posts of the rest; a listed topic is never dropped whole; 7 days after the later of `listedAt` and `updatedAt` a topic goes; `put` writes only the topics given; two stores on one database both keep their topics; a change in one calls `onChange` in the other, not in itself; an `indexedDB` that is missing, rejects `open`, or fails a write leaves the store working in memory with one console warning.
- [ ] **Step 2: Run them.** Expected: module not found.
- [ ] **Step 3: Implement.** `put` merges with the stored topic inside one transaction, so tabs don't overwrite each other.
- [ ] **Step 4: Run** `node --test tests/unit/`. Expected: all pass.

### Task 3: Reading every trending topic

**Files:** Modify `src/topics/topicFeed.js`, `src/topics/TopicPoller.js`, `src/topics/TopicService.js`; extend their unit tests.

**Interfaces:**

- `source.getPosts` also returns `facts: PostFacts[]` and `at` times for every post read, before muted authors are dropped.
- `TopicPoller` takes `getTagReads() -> string[]` (topic ids to read for tags, in order; empty when tags are off), `onTagFeed(topicId, result)`, and calls `onWatchedDone()` after the watched topics and before the tag reads. `onRoundDone` still fires at the end.
- `TopicService` runs its alert step on `onWatchedDone`; `roundRunning` for its waiting rules ends there too. It exposes `onFeedRead(cb)` and `onTrendsRead(cb)`, which Task 4 uses.

- [ ] **Step 1: Write failing tests:** with `getTagReads` empty, the requests of a round are the same as before; watched topics are read first and the alert comes before the first tag read; a watched topic isn't read twice in one round; `checkNow` during tag reads goes next, not after them; a failing or rate-limited tag read doesn't affect watched topics; hiding the page stops the tag reads; the 15-hour return digest is unaffected with 25 tag reads.
- [ ] **Step 2: Run them.** Expected: the new ones fail.
- [ ] **Step 3: Implement.** Which topics to read, and when each was last read, belongs to Task 4: 30 minutes since `readAt`, longest ago first.
- [ ] **Step 4: Run** `node --test tests/unit/`. Expected: all pass, earlier topic tests unedited.

### Task 4: Lookups, the service and the setting

**Files:** Create `src/topics/PostFacts.js`, `src/topics/TagService.js`; modify `src/main.js`, `src/components/ConfigModal.js`; tests `tests/unit/postFacts.test.mjs`, `tests/unit/tagService.test.mjs`.

**Interfaces (produces):**

- `class PostFacts({ api, timers })`: `get(uri)`, `learn(postViews)`, `want({ actor, rkey })`, `onLearned(cb)`. Collects wants for 100 ms, resolves handles with `getProfiles`, then `getPosts`, 25 each; keeps 5,000.
- `tagService`: `init({ store, facts, topics, enabled, getSettings, now, notify })`, `applyConfig({ enabled })`, `isEnabled()`, `tagsFor({ actor, rkey, home }) -> Tag[]` (answers from memory now and asks for facts if needed), `learn(postViews)`, `counts() -> { posts, tagged, listed, thread, quote, link }`, `topic(topicId)`; event `TAGS_CHANGED_EVENT = 'bsky-nav-tags-changed'` on `document`, at most twice a second.

- [ ] **Step 1: Write failing tests:** a listed post is tagged with no request; an unlisted one is looked up once however often it is asked about; 60 wants from 60 authors make 3 `getProfiles` and 3 `getPosts` requests; an own reply also fetches its root, once; a failed lookup is retried at the next ask after a minute, a deleted post or unknown handle not again on this page; without an api only listed posts are tagged and nothing is requested; new listed posts retag known posts with no request; `counts` counts a Home post once under its first reason, with `continues` under `thread`, and ignores other pages; turning the setting off, in this tab or another, clears tags and ignores late answers; nothing touches the store while off.
- [ ] **Step 2: Run them.** Expected: module not found.
- [ ] **Step 3: Implement and wire** in `main.js` beside `topicService` (init, settings save). The help text says it uses about 5 MB an hour, and that without an app password only posts Bluesky lists are tagged.
- [ ] **Step 4: Run** `node --test tests/unit/` and the build. Expected: pass.

### Task 5: Badge and menu

**Files:** Create `src/topics/topicBadge.js`, `src/topics/topicMenu.js`; modify `src/handlers/ItemHandler.js`, `src/handlers/PostItemHandler.js`, `src/assets/css/style.css`; test `tests/unit/topicBadge.test.mjs`.

**Interfaces (produces):**

- `badgeView(tags) -> { text, more, guessed, tooltip, label } | null` (pure); `placeBadge(postEl, timeEl, tags)`; `removeBadges(root)`
- `openTopicMenu({ topicId, tags, anchor })`, with the keys and focus rules of `src/watch/watchMenu.js`
- Hooks for tests: `.bsky-nav-topic-badge`, `data-topic-reason`, `.bsky-nav-topic-menu`

Placement: directly after the post's own time, and after the "New" pill when there is one. The time is found with `TIMESTAMP_AGE_SELECTOR`, skipping times inside a quoted post. Unrolled posts and sidecar posts use the time in their own footer or header. In a thread unrolled from a later post, Bluesky's hidden header time is never used.

- [ ] **Step 1: Write failing tests** for `badgeView`: one tag; two tags give `+1`; `guessed` is false only when the first tag is `listed`; the tooltip has every full name with its reason in the spec's words; no tags give `null`.
- [ ] **Step 2: Implement the view, then placement** at the points where `ItemHandler` marks items, unrolled posts and sidecar replies, and on `TAGS_CHANGED_EVENT` for what is on the page. Skip `/profile/did:plc:qrz3lhbyuxbeilrc6nekdqme/feed/`.
- [ ] **Step 3: Style:** solid outline for listed, dashed for guessed; the badge shrinks before the name, handle or time, to `#` at its narrowest; it never wraps or adds height. Theme colors, light and dark.
- [ ] **Step 4: Implement the menu:** name, description, Watch or Stop watching, Open topic page. The badge is a button; its click is consumed so the post isn't opened, selected or marked read.
- [ ] **Step 5: Run** `node --test tests/unit/` and the build. Expected: pass.

### Task 6: Count line, end-to-end tests, documentation

**Files:** Modify `src/topics/topicsPanel.js`, `src/watch/WatchedTab.js`, `tools/fake-bluesky/`, `README.md`, `AGENTS.md`; create `tests/e2e-fake/topic-tags.spec.ts`.

- [ ] **Step 1: The count line** in Trending now, while tags are on: `41 of 260 posts tagged: 25 listed, 9 by thread, 4 by quote, 3 by link`. Unit test the wording, with zero parts left out and "No posts tagged yet." at zero.
- [ ] **Step 2: Extend the fake** only as needed for topic feeds holding posts with quotes and links, and Home posts that match by each signal.
- [ ] **Step 3: Write the end-to-end tests:** a badge for each reason on Home; `+1`; a repost; an unrolled thread with one badge; a thread unrolled from a later post; the sidecar, a profile and a post page's main post; none on a topic page; the menu's Watch and link; a click that doesn't open, select or mark read; one badge after React replaces the post; same post height with and without a badge at 1280 and 375 px; badges off makes no extra request; turning it off removes badges, also in another tab; the digest arrives before the tag reads; the count line; a public-mode page tags listed posts only.
- [ ] **Step 4: Document** the setting and badges in `README.md`, the modules and rules in `AGENTS.md`.
- [ ] **Step 5: Full checks:** unit and fake-server tests, ESLint and Prettier on changed files, the build, the `fake` and `fake-firefox` projects in staggered shards of at most 6 workers in all, and screenshots at 1280 and 375 px, light and dark.

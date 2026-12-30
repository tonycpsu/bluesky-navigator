# Reply Bells Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A bell on every reply, which turns news from its branch of a watched thread off and on.

**Architecture:** `branches.js` (pure) decides a reply's state from a record and the reply's path. Records gain `branches` and entries `path`; `WatchService._shown` hides what is in a branch that is off, so every count and list follows. `replyPaths.js` remembers where replies are, learned from every thread the tab loads. One bell component serves all posts the script draws.

**Tech Stack:** Plain JS modules, Handlebars templates, CSS, node:test, Playwright against the fake Bluesky.

**Spec:** `docs/superpowers/specs/2026-12-30-reply-bells-design.md`

## Global Constraints

- Nothing that is off may be reported, and nothing else may be lost: hide, never delete.
- Merges stay commutative and keep working with copies written by versions without the new fields.
- No request is added on feeds. A thread page may make at most one, and only while something is watched.
- With the `watchThreads` setting off there are no bells anywhere, as now.
- US spelling; comments say why. Existing specs change only where they pin what this changes.
- Browser tests: about 4 workers, one browser at a time. Nothing is committed without the user's request.

## Review Focus

- Off in one tab, a check running in another with the older record: the branch stays off.
- A reply whose parent was deleted or blocked, so its path has a gap: the nearest known one decides.
- A thread watched from two places (its root and a reply): each watch follows its own settings.
- The bell pressed in What's new on the row the reader is on: focus and place are kept.
- Narrow sidecar and 320px phones: the fourth action still fits.

---

### Task 1: Records, checks and the service

**Files:** Create `src/watch/branches.js`, `src/watch/replyPaths.js`. Modify `replyTree.js`, `watchRecords.js`, `watchRemote.js`, `WatchPoller.js`, `WatchService.js`, all in `src/watch/`, and `src/api.js`. Tests in `tests/unit/`: `branches`, `replyPaths`, `replyTree`, `watchRecords`, `watchRemote`, `watchService`.

**Interfaces (produces):**

- `branches.js`: `isBranchOn(record, path: string[], rkey?: string): boolean` (with `rkey`, that reply's own setting comes first); `setBranch(record, rkey, on, nowIso): object`; `mergeBranches(copies): object|undefined`; `cleanBranches(value): object|undefined`; `MAX_BRANCHES = 200`.
- `collectReplies(thread)` gives each reply its `path`.
- `applyCheck` adds a new reply whose path is off to `known` only, and gives entries without a `path` theirs.
- `replyPaths.js`: `learnThread(thread)`, from a getPostThread node with its parents; `learnPost(post)`, from `record.reply`; `pathOf(uri): {rkey, uri}[]`, the known posts above it, nearest last, with the root when that alone is known.
- `WatchService.branchFor(uri): {watchId: string, on: boolean}|null`, null when not covered; the nearest watch above decides. `setBranch(uri, on): {ok: boolean, hidden: number}`. Both use `replyPaths` and the `path` of listed entries. `_shown` leaves out entries in branches that are off.

- [ ] **Step 1: Failing unit tests** for each interface, both orders of every merge, the cap, a copy without the fields, a gap in a path, invalid remote values, the spec's "off", "on again" and "own watch as well" rules.
- [ ] **Step 2:** Run them; they fail. **Step 3:** Implement. **Step 4:** `node --test tests/unit/`; all pass.

### Task 2: The bell

**Files:** Create `src/watch/replyBell.js`. Modify `src/watch/watchButton.js`, `src/watch/watchCopy.js`, `src/icons.js`, `src/sidecar.html`, `src/handlers/postFormatting.js`, `src/handlers/ItemHandler.js`, `src/handlers/PostItemHandler.js`, `src/sidecarActions.js`, `src/assets/css/style.css`. Test `tests/e2e-fake/reply-bells.spec.ts`, `tests/unit/watchCopy.test.mjs`.

**Interfaces:** Bells of both kinds share state, label and press through `watchButton.js`: `bellState(info): 'watched'|'on'|'off'|'none'`, `pressBell(info, button)`. `info` gains `uri`. Template bells are `button.bsky-nav-watch-btn` in the footer's counts, brought up to date on `WATCH_CHANGED_EVENT` and after each render.

- [ ] **Step 1: Failing browser tests:** each state and flip in the sidecar, an unrolled thread, the post window and a thread page; the example tree in the user's words (a branch on inside one that is off); a late reply below one that is off isn't reported and one beside it is; Undo; another tab; a reply not covered starts its own watch; `w` on a sidecar reply; no bells with the setting off; 320px and the narrowest sidecar.
- [ ] **Step 2:** Run; they fail. **Step 3:** Implement. **Step 4:** Run `reply-bells`, `watch-threads`, `watch-kinds`, `watch-new-replies`, `sidecar-media-actions`, `sidecar-compose`, `sidecar-native-sync`; all pass.

### Task 3: What's new

**Files:** Modify `src/bar/barHtml.js`, `src/bar/BarPanel.js`, `src/bar/NotificationBar.js`, `src/bar/HoverPost.js`, `src/components/ShortcutOverlay.js`, `src/assets/css/style.css`, `README.md`, `AGENTS.md`. Test `tests/e2e-fake/reply-bells.spec.ts`.

- [ ] **Step 1: Failing browser tests:** a row's bell and `w` turn its branch off; the rows below it in the thread go, the row itself stays with the focus and doesn't move; counts, button and badge follow; Undo brings them back in place; `w` on a heading; the bell in the opened post and in the hovered one; on a phone at least 40px to tap.
- [ ] **Step 2:** Run; they fail. **Step 3:** Implement. **Step 4:** Run `reply-bells`, `notification-bar`, `notification-bar-reading`, `notification-bar-hover`, `taskbar-news`, `mobile-notification-bar`; all pass.
- [ ] **Step 5:** README (watching threads, What's new, keys) and AGENTS.md.

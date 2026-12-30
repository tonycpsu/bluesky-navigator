# Taskbar View Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A setting that shows each thread and topic with news as a taskbar button in the status bar.

**Architecture:** Pure functions choose, order and fit the buttons (`barModel.js`, `barHtml.js`). A new `TaskButtons.js` owns their elements and measuring, in its own section of the bar's row. `NotificationBar.js` opens its list at a group's heading; the list itself doesn't change.

**Tech Stack:** Plain JS modules, CSS, node:test, Playwright against the fake Bluesky.

**Spec:** `docs/superpowers/specs/2026-12-30-taskbar-news-design.md`

## Global Constraints

- Setting `barNews`, label "Status bar news", options "Summary" and "Taskbar", default "Summary".
- With "Summary" the bar's markup and behavior stay as they are: its existing specs pass unedited.
- Buttons are 96 to 180px wide with a 4px gap; on narrow screens (max-width 800px) 40px high.
- The row's height must not change with the setting or the number of buttons.
- Opening a group marks nothing read. All text is escaped in `barHtml.js`.
- US spelling; comments say why, not what. Browser tests: about 4 workers, one browser at a time.
- Commit nothing without the user's request.

## Review Focus

- A long unbroken snippet (a URL): the text is cut off, the count is not.
- Room for no button at all (320px wide, large counts): only "+N" shows, nothing overlaps.
- News arriving while a button is pressed or focused: it keeps its element, focus and place.
- A button pressed as its group is cleared in another tab: the list opens at its first heading.
- A button that goes while it has the focus: the focus goes to the button for the whole list.

---

### Task 1: Which buttons, in what order, and how many fit

**Files:** Modify `src/bar/barModel.js`, `src/bar/barHtml.js`. Test `tests/unit/barModel.test.mjs`, `tests/unit/barHtml.test.mjs`.

**Interfaces (produces):**

- `taskGroups(groups, previousKeys: string[]): object[]`: groups with `unread > 0`; those in `previousKeys` in that order, new ones before them, newest news first.
- `fitCount(total: number, width: number): number`: how many buttons fit. If not all do, room for "+N" (40px and a gap) is left.
- `taskHtml(group, {isCurrent: boolean}): string`: a `<button type="button" class="bsky-nav-bar-task" data-bar-task="<key>">` with slots `task-text` and `task-count`, `title`, `aria-label`, and `aria-current` if `isCurrent`.
- Topic groups get `name`, the topic's name without "Topic: ".

- [ ] **Step 1: Failing tests.** `taskGroups`: read groups left out; `(groups a, b newer, [])` gives `b, a`; `(a, b, c, ['a', 'b'])` gives `c, a, b` even when `b` got newer items. `fitCount`: `(3, 296) = 3`, `(3, 295) = 2`, `(5, 340) = 3`, `(5, 339) = 2`, `(1, 95) = 0`, `(0, 500) = 0`. `taskHtml`: thread with and without a snippet, topic, trending without a count, `<b>` in a snippet escaped, label "Thread by @alice: 5 new replies".
- [ ] **Step 2:** `node --test tests/unit/barModel.test.mjs tests/unit/barHtml.test.mjs`; the new ones fail.
- [ ] **Step 3: Implement**, reusing `newsMs` and `newsText`.
- [ ] **Step 4:** Same command; all pass.

### Task 2: The setting and the buttons in the bar

**Files:** Create `src/bar/TaskButtons.js`, `tests/e2e-fake/taskbar-news.spec.ts`. Modify `src/components/ConfigModal.js`, `src/components/UIManager.js`, `src/bar/NotificationBar.js`, `src/bar/barHtml.js`, `src/main.js`, `src/icons.js`, `src/assets/css/style.css`.

**Interfaces:**

- Consumes Task 1.
- `UIManager.getBarSections()` also gives `tasks`, an element between `news` and `info`.
- `new TaskButtons(el, { onPress(key) })` with `draw(groups, currentKey)` and `clear()`. "+N" presses the first group without a button. It updates buttons in place by key and refits with a ResizeObserver on `el`.
- `NotificationBar.init` takes `getNewsStyle(): 'Summary'|'Taskbar'`; `TOPICS_CHANGED_EVENT`, which `onConfigSave` sends already, redraws.
- `summaryHtml` and `toggleLabel` take `isTaskbar`, which leaves out the newest item.

- [ ] **Step 1: Failing browser tests**, with two watched threads, a topic and two new trending topics: "Summary" has no buttons; "Taskbar" shows four, in order, with counts; changing the setting applies without a reload; the row's height is the same in both; at 1000, 390 and 320px nothing overlaps and "+N" is right; a long URL keeps its count in view; a late reply leaves a focused button focused and in place; a new thread's button comes in at the left; with nothing new the page's name shows.
- [ ] **Step 2:** Run `e2e-fake/taskbar-news`; they fail.
- [ ] **Step 3: Implement.** `news` takes only the room it needs in this view and `tasks` the rest. Raised and pressed looks from the existing border and surface colors, in every theme.
- [ ] **Step 4:** Run `taskbar-news`, `status-bar`, `notification-bar` and `mobile-notification-bar`; all pass.

### Task 3: Going to a group in the list

**Files:** Modify `src/bar/NotificationBar.js`. Test `tests/e2e-fake/taskbar-news.spec.ts`.

**Interfaces:** `NotificationBar._goToGroup(key)`, passed as `onPress`. The current group is that of the panel's current item while the list is open.

- [ ] **Step 1: Failing tests** for each sentence of the spec's "A click" paragraph, and: the pressed look follows `j` and `k` from one group to the next; the stored watches are unchanged by a click; a button goes as its last reply is read, and comes back with Undo after "Mark all"; `Escape` gives the focus back to the post.
- [ ] **Step 2:** Run; they fail.
- [ ] **Step 3: Implement** with `open({ focus: false })`, `expanded` and `panel.focus(key)`.
- [ ] **Step 4:** Run `taskbar-news`, `notification-bar`, `notification-bar-reading`, `notification-bar-toasts` and `mobile-notification-bar` in Chromium, then in Firefox; all pass.

### Task 4: Documentation and full checks

**Files:** Modify `README.md`, `AGENTS.md`.

- [ ] **Step 1:** Describe the setting, and the buttons in README's notification bar section and its settings list; add `TaskButtons.js` to AGENTS.md.
- [ ] **Step 2:** Full unit, fake-server, Chromium and Firefox runs, ESLint and Prettier on the changed files. Look at screenshots in light, dim and dark, at 1280 and 390px.

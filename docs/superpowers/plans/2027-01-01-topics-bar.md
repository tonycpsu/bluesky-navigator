# Topics bar Implementation Plan

**Goal:** an optional second line in the status bar that cycles through the trending topics.

**Spec:** [../specs/2027-01-01-topics-bar-design.md](../specs/2027-01-01-topics-bar-design.md). It is
the authority; read it first.

## Global Constraints

- No commits, pushes, `git stash`, or changes to `dist/`, `.claude/settings.local.json` or versions.
- Names and descriptions are others' text: set them with `textContent`, never as HTML.
- Comments: plain, short, in the style of the files around. US spelling.
- No Prettier on README.md, AGENTS.md, style.css, `src/main.js`; new files are Prettier-formatted.
- ESLint on `src` stays at 114 problems.

## Review Focus

- The long text must never be cut off by a change of topic: the seconds over, scrolling still on.
- Pausing and going on during the scroll, the rolling and the waits, and hovering across a change.
- The topic shown gets muted while it scrolls or while paused; the list becomes empty and fills again.
- Resizing the window while a text scrolls, or so that it fits now or no longer does.
- Renders from unrelated news (TOPICS_CHANGED_EVENT comes often) must not restart the topic shown.

### Task 1: `src/bar/tickerTopics.js` (pure) and `tests/unit/tickerTopics.test.mjs`

- `tickerTopics(trends, { isMuted, isNew }) => {topicId, name, text, href, isNew}[]`: unmuted, new
  first, each part by rank. `text` is the description, else the category, else ''. `href` as
  `trendRow` in barModel.js makes it: share that code by exporting a helper, don't copy it.
- `nextTopicId(ids, currentId) => string | null`: the one after, around the end; the first if the
  current one is gone or null; null for none. When the current one is gone, `previousIds` decide where
  to go on: `nextTopicId(ids, currentId, previousIds)` gives the first id after it there that is left.
- Tests: order, muted left out, fallback texts, an unsafe link, wrap around, gone, empty, single.

### Task 2: `src/bar/TopicTicker.js`

- `class TopicTicker { constructor(el, { onOpen, timers }); update({ topics, seconds, isReduced }) }`.
  `el` is the line; hidden (`hidden` attribute) for no topics. `onOpen(topicId, event)` on a click.
- State for the topic shown: waiting → scrolling → waiting, with the seconds counted apart. The next
  comes when both are done. Scroll and roll with the Web Animations API (pause, play, `onfinish`);
  waits with a timer that keeps its remaining time when paused.
- `update` with the shown topic unchanged only refreshes its texts if they differ, and restarts
  nothing. A ResizeObserver measures again.

### Task 3: wiring

- UIManager: `<div class="bsky-nav-bar-topics" hidden></div>` after `.bsky-nav-bar-row`, inside
  `.bsky-nav-bar-summary` (whose height is the bar's); `topics` in `getBarSections()`.
- NotificationBar: make the ticker in `init`, update it with each render (they come with
  TOPICS_CHANGED_EVENT, also after settings are saved). New option `getTopicsBar: () => ({isOn,
  seconds, isReduced})` from main.js. A click goes the same way as one on a trending row.
- ConfigModal: the two settings after `trendingTopics`, and whatever lists settings elsewhere.
- style.css, next to the other bar rules: line about 26px high, 40px to tap on narrow screens; the
  top border as the bar's; `text-overflow: ellipsis` with reduced motion only.
- README: the setting in the settings list and a few sentences in the part on the status bar.

### Task 4: `tests/e2e-fake/topics-bar.spec.ts` (Chromium and Firefox)

Trends with a short and a long description, `topicAlerts` off. Cover: off by default; the first topic
with its name bold; the order; the change after the seconds; the long one stays past its seconds until
its scroll has ended (check that the end of the text was inside the line before the change); hover
pauses and leaving goes on; muting the one shown; a click opens the topic's page; reduced motion;
the page's end and "Fit posts to screen" count the line; hostile text stays text.
Wait for states, not for fixed times, where possible.

### Checks

`npm run test:unit`; in Chromium, then Firefox (never at once): `topics-bar`, `notification-bar`,
`trending-rows`, `taskbar-news`, `status-bar`, `fit-posts`, `config-modal`; ESLint; Prettier on new
files.

### Task 5: What's new while the topics bar is on; watch and mute in the line

`isMatch` on announced topics, `matchesOnly` in TopicService, two buttons in TopicTicker.js.

### Task 6: the list of topics

`topicsListModel.js` (pure), `TopicsList.js`, `panelKeys.js` (shared with What's new), `BarPanel` for
two panels, `TopicService.topicsListed`, the keys `t` and `T`, `tests/e2e-fake/topics-list.spec.ts`.

### Task 7: dismissing a topic

`dismissedTopics.js` (pure), `TopicService.dismissTopic` and `isDismissed`, × and `x` in the list, the line
and What's new.

### Task 8: at the top or the bottom

`topicsBarPosition`, `TopicsBarPlace.js`, `BarPanel.setTop`, `tests/e2e-fake/topics-bar-top.spec.ts`.

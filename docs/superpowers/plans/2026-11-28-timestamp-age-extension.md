# Timestamp Age Extension Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extend timestamp age highlighting to repost times, quoted posts, the reply sidecar and
the post page, and add optional custom fresh/old colors.

**Architecture:** The existing feature (uncommitted on `feat/timestamp-age`) tags timestamp
links with `data-bsky-nav-posted` / `data-bsky-nav-age-level`, and CSS keyed on
`html[data-bsky-nav-ts-age]` colors them. This plan moves tagging into the base `ItemHandler`
so every handler gets it, tags any element (not only links) from a known time, adds the
attributes to the sidecar templates, and routes colors through two optional CSS variables set
on `<html>`.

**Tech Stack:** Vanilla JS userscript, jQuery, Handlebars templates, vite build, `node --test`.

**Spec:** `docs/superpowers/specs/2026-11-28-timestamp-age-design.md`, section "Extension:
more timestamps and custom colors" (the earlier sections still apply where not superseded).

## Global Constraints

- Owner rules: **never commit, never run `npm test`/Playwright, never `git stash`.** Run only
  `node --test tests/unit/` and `npx eslint <changed files>`.
- Same period, levels and pill everywhere; refresh via the existing minute timer and
  tab-visible refresh in `src/main.js` (`refreshTimestampAges(document, …)`).
- Post-view modal stays plain (existing strip in `src/components/PostViewModal.js:161` must
  keep covering every tagged element).
- "Use theme colors" checkbox, default on: current behavior, nothing changes.
- "Fresh color" default `#1085fe`; "Old color" default `#FFC404`. Pill background = old color
  at 22%; pill text = 45% old color mixed with theme text (same formulas as today).
- One color applies to all themes; help text warns a color can be hard to read in one theme.
- Changes take effect without a reload.
- US English in all copy and comments.

## Review Focus

1. A quoted post inside a feed post gets its own level, not the outer post's (Task 1 test).
2. The repost span is re-leveled by the minute refresh like links are, because it carries
   `data-bsky-nav-posted` (Task 1 test).
3. Turning "Use theme colors" back on restores theme colors without reload (Task 3 test of
   the CSS-variable sync).
4. Color pickers are hidden when the highlight itself is off, even if theme colors is off
   (Task 3 `showWhenMatches` test with two keys).
5. Sidecar timestamps get a level immediately on render, not only after the next minute tick
   (Task 2 step).

---

### Task 1: Tag every timestamp in every handler, including repost times

**Files:**
- Modify: `src/timestampAge.js`, `src/handlers/ItemHandler.js` (`applyTimestampFormat` ~7678),
  `src/handlers/FeedItemHandler.js` (~236-280), `src/assets/css/style.css` (~7405-7440)
- Test: `tests/unit/timestampAge.test.mjs`

**Interfaces:**
- Produces: `tagTimestampAgeAt(el: Element, postedMs: number | null, nowMs: number,
  periodMs: number): void` — same attributes/class as `tagTimestampAge`;
  `tagTimestampAge(link, nowMs, periodMs)` becomes a wrapper that parses the aria-label and
  calls it. `TIMESTAMP_LINK_SELECTOR = 'a[href^="/profile/"][data-tooltip*=" at "]'` exported
  from `src/timestampAge.js`.

- [ ] **Step 1: Write failing tests** in `tests/unit/timestampAge.test.mjs` (use the file's
  existing fake-element helper):
  - `tagTimestampAgeAt` on a non-link element with `postedMs = now - 2h`, 1-week period →
    `data-bsky-nav-posted` = String(postedMs), level `"1"`, class `bsky-nav-ts-age`.
  - `tagTimestampAgeAt` with `postedMs = null` removes both attributes.
  - A span tagged via `tagTimestampAgeAt` is re-leveled by `refreshTimestampAges` (age it past
    the period → `"5"`).
- [ ] **Step 2: Run** `node --test tests/unit/timestampAge.test.mjs` → new tests FAIL.
- [ ] **Step 3: Implement** `tagTimestampAgeAt` and the wrapper; export
  `TIMESTAMP_LINK_SELECTOR`.
- [ ] **Step 4: Move tagging to the base.** In `ItemHandler.applyTimestampFormat`, after the
  existing formatting, tag **every** element matching `TIMESTAMP_LINK_SELECTOR` in the item
  (not `.first()`), so a quoted post's link gets its own level. Being in the base, this also
  covers the post page (`PostItemHandler`). Remove the tagging block from
  `FeedItemHandler.applyTimestampFormat`. Replace the three copies of the selector string with
  the constant (`ItemHandler.js` ~7526 and ~7680, the old FeedItemHandler line).
- [ ] **Step 5: Tag the repost span.** In `FeedItemHandler.applyTimestampFormat`, call
  `tagTimestampAgeAt(span, repostTime.getTime(), Date.now(), periodMs)` on the new
  `.repost-timestamp` span when it is created (estimated `~` times included).
- [ ] **Step 6: Broaden CSS.** Change the level rules from `a[data-bsky-nav-age-level=…]` to
  `[data-bsky-nav-age-level=…]`. Check `ItemHandler.js` ~3671 (clean screenshot strip/restore)
  still covers all tagged elements in the item, not only the first link.
- [ ] **Step 7: Verify** `node --test tests/unit/` all pass; `npx eslint` on changed files shows
  no new errors; `npm run build` succeeds.

### Task 2: Sidecar timestamps

**Files:**
- Modify: `src/handlers/postFormatting.js` (~329), `src/sidecar.html` (~87 and ~102), the code
  that renders the sidecar templates (find via `loadSidecarTemplate` / the sidecar render
  call in `src/handlers/ItemHandler.js`)
- Test: `tests/unit/` only if `postFormatting.js` imports cleanly under `node --test`;
  otherwise note it in the report.

**Interfaces:**
- Consumes: `refreshTimestampAges(root, nowMs, periodMs)`, `periodToMs(option)`.
- Produces: `formatPost(...).postedMs: number | null` (`Date.parse(post.record.createdAt)`,
  null if NaN).

- [ ] **Step 1:** Add `postedMs` to `formatPost`.
- [ ] **Step 2:** In both sidecar timestamp anchors in `src/sidecar.html`, add
  `class="bsky-nav-ts-age"` and `{{#if postedMs}}data-bsky-nav-posted="{{postedMs}}"{{/if}}`.
- [ ] **Step 3:** Right after the sidecar HTML is inserted, call
  `refreshTimestampAges(sidecarRoot, Date.now(), periodToMs(config.get('timestampAgePeriod')))`
  so levels appear at once. Quoted posts inside the sidecar (if a template renders their time)
  get the same treatment.
- [ ] **Step 4:** If the sidecar timestamp lives in a container with its own padding or color
  that defeats the pill, adjust CSS under the existing timestamp-age block.
- [ ] **Step 5: Verify** unit tests, eslint, `npm run build`.

### Task 3: Custom colors

**Files:**
- Create: `src/showWhen.js`, `tests/unit/showWhen.test.mjs`
- Modify: `src/components/ConfigModal.js` (schema after `timestampAgePeriod`; showWhen
  rendering ~1134-1142 and `updateConditionalFields` ~2370), `src/timestampAge.js`,
  `src/main.js` (`syncTimestampAge`), `src/assets/css/style.css`, `README.md`
- Test: `tests/unit/timestampAge.test.mjs`

**Interfaces:**
- Produces: `showWhenMatches(showWhen: object, getValue: (key) => any): boolean` — true when
  every key matches (AND). `timestampAgeColorVars(config: {themeColors: boolean,
  freshColor: string, oldColor: string}): {'--bsky-nav-ts-fresh'?: string,
  '--bsky-nav-ts-old'?: string}` in `src/timestampAge.js` — empty object when theme colors on.

- [ ] **Step 1: Failing tests.**
  - `showWhenMatches({a: true, b: false}, k => ({a: true, b: false})[k])` → true; with
    `a: false` → false; single-key cases unchanged.
  - `timestampAgeColorVars({themeColors: true, …})` → `{}`;
    `({themeColors: false, freshColor: '#1085fe', oldColor: '#FFC404'})` →
    `{'--bsky-nav-ts-fresh': '#1085fe', '--bsky-nav-ts-old': '#FFC404'}`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement both.** ConfigModal: render conditional fields with the whole
  showWhen (e.g. `data-show-when='<json>'`) and have `updateConditionalFields` re-check every
  conditional field with `showWhenMatches` against pending-or-saved values. Existing
  single-key fields must behave as before.
- [ ] **Step 4: Schema** (Display, after `timestampAgePeriod`):
  - `timestampAgeThemeColors`: checkbox, default `true`, label "Use theme colors", help
    "Turn off to pick your own colors", `showWhen: { timestampAgeHighlight: true }`.
  - `timestampAgeFreshColor`: color, default `'#1085fe'`, label "Fresh color", help
    "Color for the newest timestamps; may be hard to read in some themes",
    `showWhen: { timestampAgeHighlight: true, timestampAgeThemeColors: false }`.
  - `timestampAgeOldColor`: color, default `'#FFC404'`, label "Old color", help
    "Background for timestamps older than the period; may be hard to read in some themes",
    same showWhen.
- [ ] **Step 5: Wire.** `syncTimestampAge()` sets the vars from `timestampAgeColorVars` on
  `document.documentElement.style` and removes both when the result lacks them.
- [ ] **Step 6: CSS.** Level mixes use `var(--bsky-nav-ts-fresh, var(--bsky-nav-text))`
  instead of `var(--bsky-nav-text)`; `--bsky-nav-ts-old-bg` and `--bsky-nav-ts-old-text` use
  `var(--bsky-nav-ts-old, var(--bsky-nav-warning))` in place of the warning token (expand
  `--bsky-nav-warning-text`'s formula: 45% old color mixed with `--bsky-nav-text`).
- [ ] **Step 7:** README bullet: mention repost, quoted post, sidecar and post-page coverage
  and the custom colors.
- [ ] **Step 8: Verify** unit tests, eslint, build.

### Task 4: E2e coverage

**Files:**
- Modify: `tests/e2e/timestamp-age.spec.ts`

- [ ] **Step 1:** Add a case (same file conventions, `test.slow()`, cleanup in `finally`):
  open settings, turn off "Use theme colors", set Fresh color via
  `input[name="timestampAgeFreshColor"]` to `#ff0000`, Save; assert
  `getComputedStyle(document.documentElement).getPropertyValue('--bsky-nav-ts-fresh').trim()`
  is `#ff0000` and a level-0 timestamp's computed color is `rgb(255, 0, 0)`; restore theme
  colors and assert the variable is gone.
- [ ] **Step 2:** `npx tsc --noEmit -p tests` (or the repo's TS check for e2e) passes; do not
  run Playwright.

The controller does the live browser check (reposts, quoted posts, sidecar, post page,
custom colors in Light/Dim/Dark) after Task 4.

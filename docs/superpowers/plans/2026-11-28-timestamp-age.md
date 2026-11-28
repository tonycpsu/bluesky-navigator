# Timestamp Age Highlighting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Color feed post timestamps by age in five brightness steps, and give timestamps older than a configurable period an "old" background.

**Architecture:** A small module `src/timestampAge.js` holds pure age math (unit-tested) plus two DOM helpers. The feed handler tags each post's timestamp link with its post time and age level; CSS styles the levels only while a root attribute says the setting is on. `main.js` syncs that attribute and refreshes levels on config save and once a minute.

**Tech Stack:** Vanilla JS + jQuery userscript built with vite; `node --test` unit tests (`tests/unit/*.test.mjs`); Playwright e2e on the logged-in CI.

**Spec:** `docs/superpowers/specs/2026-11-28-timestamp-age-design.md`

## Global Constraints

- Setting "Highlight timestamp age": checkbox, **default off**.
- Setting "Old after": select with exactly `1 day`, `3 days`, `1 week`, `2 weeks`, `1 month`; default `1 week`; shown only when the checkbox is on. `1 month` = 30 days.
- Level boundaries: 1 h, 6 h, 1 d, period/2, period. Fixed boundaries (1 h, 6 h, 1 d) not below period/2 are dropped. "Under X" is exclusive: an age exactly at a boundary falls in the next level.
- Brightness by color, not opacity: freshest level = theme main text color (`--bsky-nav-text`); oldest in-period level = Bluesky's normal timestamp gray (no color override); even steps between.
- Past the period: an "old" pill background behind the timestamp text, readable (≥ 4.5:1 text contrast) in Light, Dim and Dark.
- Feed posts only (FeedItemHandler and its subclasses); not sidecar, post page or post-view modal.
- Age is from the timestamp link's own post time (for reposts, the original post).
- Toggling the setting or changing the period applies without a reload.
- The timestamp's text from `postTimestampFormat` is not changed.
- US English in copy and comments.

## Review Focus

1. **Timestamp label in another language or format** (e.g. the UI in German): the date can't be parsed. Expected: that timestamp gets no level and no styling, and nothing throws. Pinned by `parsePostTime` tests in Task 1.
2. **Clock skew / post time in the future**: expected level 0 (freshest), never null or old. Pinned in Task 1.
3. **A post crossing a boundary while the page stays open** (e.g. 59 min → 61 min): expected the level advances within about a minute without scrolling. Pinned by the e2e in Task 2 (refresh helper updates an aged `data-bsky-nav-posted`).
4. **Turning the setting off**: expected every timestamp returns to Bluesky's look at once (styling keyed on the root attribute, not left behind on links). Pinned by the e2e in Task 2.
5. **React re-rendering a post** (timestamp link replaced): expected the next decoration pass re-tags it. Covered by tagging in the per-item pass; reviewer checks the tag isn't guarded by a "done once" flag on the item.

---

### Task 1: Age math module

**Files:**
- Create: `src/timestampAge.js`
- Test: `tests/unit/timestampAge.test.mjs`

**Interfaces:**
- Produces:
  - `TIMESTAMP_AGE_PERIODS: string[]` = `['1 day', '3 days', '1 week', '2 weeks', '1 month']`
  - `DEFAULT_TIMESTAMP_AGE_PERIOD = '1 week'`
  - `OLD_LEVEL = 5`
  - `periodToMs(option: string): number` — unknown option → 1 week.
  - `timestampAgeLevel(ageMs: number, periodMs: number): number | null` — 0–4 in period (0 freshest, 4 = Bluesky gray), `OLD_LEVEL` when `ageMs >= periodMs`; negative age → 0; non-finite `ageMs` or `periodMs <= 0` → null.
  - `parsePostTime(label: string | undefined): number | null` — epoch ms from the timestamp link's `aria-label` (e.g. `"November 27, 2026 at 4:12 PM"`; strip `" at"` as `ItemHandler.applyTimestampFormat` does), null when missing or unparseable.

Level mapping (the part the signature doesn't determine): `fixed = [1h, 6h, 1d].filter(b => b < period/2)`; `bounds = [...fixed, period/2, period]`; `i` = index of the first bound with `ageMs < bound`; level = `Math.round(i * 4 / (bounds.length - 1))`. So the freshest is always 0 and "just under period" is always 4.

- [ ] **Step 1: Write the failing tests** in `tests/unit/timestampAge.test.mjs` (style: `node:test` + `node:assert/strict`, as in `tests/unit/watchCopy.test.mjs`):

```js
const H = 3600e3, D = 24 * H;
test('periodToMs', () => {
  assert.equal(periodToMs('1 day'), D);
  assert.equal(periodToMs('3 days'), 3 * D);
  assert.equal(periodToMs('1 week'), 7 * D);
  assert.equal(periodToMs('2 weeks'), 14 * D);
  assert.equal(periodToMs('1 month'), 30 * D);
  assert.equal(periodToMs('bogus'), 7 * D);
  assert.deepEqual(TIMESTAMP_AGE_PERIODS, ['1 day', '3 days', '1 week', '2 weeks', '1 month']);
  assert.equal(DEFAULT_TIMESTAMP_AGE_PERIOD, '1 week');
});
test('levels for a 1-week period', () => {
  const P = 7 * D;
  const cases = [[30 * 60e3, 0], [H, 1], [5 * H, 1], [6 * H, 2], [23 * H, 2], [D, 3],
    [83 * H, 3], [84 * H, 4], [167 * H, 4], [168 * H, OLD_LEVEL], [400 * D, OLD_LEVEL]];
  for (const [age, level] of cases) assert.equal(timestampAgeLevel(age, P), level, `age ${age}`);
});
test('a 1-day period collapses to four in-period steps', () => {
  const P = D; // bounds 1h, 6h, 12h, 1d
  const cases = [[30 * 60e3, 0], [2 * H, 1], [8 * H, 3], [13 * H, 4], [D, OLD_LEVEL]];
  for (const [age, level] of cases) assert.equal(timestampAgeLevel(age, P), level, `age ${age}`);
});
test('3-day period keeps all five steps', () => {
  const P = 3 * D; // bounds 1h, 6h, 1d, 36h, 72h
  assert.equal(timestampAgeLevel(30 * H, P), 3);
  assert.equal(timestampAgeLevel(36 * H, P), 4);
  assert.equal(timestampAgeLevel(72 * H, P), OLD_LEVEL);
});
test('future, invalid and bad period', () => {
  assert.equal(timestampAgeLevel(-5 * 60e3, 7 * D), 0);
  assert.equal(timestampAgeLevel(NaN, 7 * D), null);
  assert.equal(timestampAgeLevel(H, 0), null);
});
test('parsePostTime', () => {
  assert.equal(parsePostTime('November 27, 2026 at 4:12 PM'), new Date('November 27, 2026 4:12 PM').getTime());
  assert.equal(parsePostTime('27. November 2026 um 16:12'), null);
  assert.equal(parsePostTime(''), null);
  assert.equal(parsePostTime(undefined), null);
});
```

- [ ] **Step 2: Run and confirm it fails**

Run: `node --test tests/unit/timestampAge.test.mjs`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement the five exports above in `src/timestampAge.js`** (no imports needed).

- [ ] **Step 4: Run and confirm it passes**

Run: `node --test tests/unit/timestampAge.test.mjs`
Expected: all pass.

- [ ] **Step 5: Lint**

Run: `npx eslint src/timestampAge.js && npx prettier --check src/timestampAge.js tests/unit/timestampAge.test.mjs`
Expected: no errors.

(No commit: the owner commits on request.)

---

### Task 2: Settings, feed tagging, styling and refresh

**Files:**
- Modify: `src/timestampAge.js` (add two DOM helpers)
- Modify: `src/components/ConfigModal.js` (Display section, right after `postTimestampFormatMobile`, ~line 60)
- Modify: `src/handlers/FeedItemHandler.js` (`applyTimestampFormat` override, ~line 235)
- Modify: `src/main.js` (init and `onConfigSave`, ~line 340)
- Modify: `src/assets/css/style.css` (new section at the end; tokens in the existing token blocks)
- Test: `tests/e2e/timestamp-age.spec.ts`

**Interfaces:**
- Consumes (Task 1): `periodToMs`, `timestampAgeLevel`, `parsePostTime`, `TIMESTAMP_AGE_PERIODS`, `DEFAULT_TIMESTAMP_AGE_PERIOD`, `OLD_LEVEL`.
- Produces:
  - Config keys `timestampAgeHighlight` (checkbox, default `false`, label "Highlight timestamp age", help "Brighter timestamps for newer posts; a background on posts older than the period below") and `timestampAgePeriod` (select, options `TIMESTAMP_AGE_PERIODS`, default `DEFAULT_TIMESTAMP_AGE_PERIOD`, label "Old after", help "Posts older than this get a background on their timestamp", `showWhen: { timestampAgeHighlight: true }`).
  - DOM contract: timestamp link gets class `bsky-nav-ts-age`, `data-bsky-nav-posted="<epoch ms>"`, `data-bsky-nav-age-level="0".."5"` (attribute removed when the time can't be parsed). Root `<html>` gets attribute `data-bsky-nav-ts-age` while the setting is on.
  - `tagTimestampAge(link: Element, nowMs: number, periodMs: number): void` — reads `aria-label` via `parsePostTime`, sets the class and both attributes (or removes the level when unparseable).
  - `refreshTimestampAges(root: ParentNode, nowMs: number, periodMs: number): void` — recomputes `data-bsky-nav-age-level` for every `.bsky-nav-ts-age` under `root` from its `data-bsky-nav-posted`.

- [ ] **Step 1: Write the e2e test** `tests/e2e/timestamp-age.spec.ts` (style of `tests/e2e/watch-threads.spec.ts`: `test`/`expect` from `../fixtures/index.js`, `FeedPage` from `../shared/pages/FeedPage.js`, `waitForReady` in `beforeEach`). One test, "setting tags feed timestamps and turns styling on and off":
  - Open config with `Alt+.`, Display tab, check `input[name="timestampAgeHighlight"]`, click the Save button (`.config-modal` button named /Save/i).
  - `expect(page.locator('html')).toHaveAttribute('data-bsky-nav-ts-age', '')`.
  - First feed item's `a.bsky-nav-ts-age` has `data-bsky-nav-age-level` matching `/^[0-5]$/`.
  - Set that link's `data-bsky-nav-posted` to `Date.now() - 400 days` via `evaluate`, wait up to 70 s: level becomes `"5"` (Review Focus 3).
  - Reopen config, uncheck, save: `html` no longer has `data-bsky-nav-ts-age` (Review Focus 4).
  - Clean up in `finally`: setting unchecked.

- [ ] **Step 2: Add `tagTimestampAge` and `refreshTimestampAges` to `src/timestampAge.js`.**

- [ ] **Step 3: Add the two config fields** to the Display section as specified above.

- [ ] **Step 4: Tag in the feed handler.** In `FeedItemHandler.applyTimestampFormat`, right after `super.applyTimestampFormat(element)`, find the same link the base uses (`a[href^="/profile/"][data-tooltip*=" at "]`, first) and call `tagTimestampAge(link, Date.now(), periodToMs(this.config.get('timestampAgePeriod')))`. Tag regardless of the setting (cheap; CSS keys on the root attribute), and on every pass (no done-once guard), before the repost early returns.

- [ ] **Step 5: Wire `main.js`.** A function `syncTimestampAge()` sets/removes `data-bsky-nav-ts-age` on `document.documentElement` from `config.get('timestampAgeHighlight')`, then calls `refreshTimestampAges(document, Date.now(), periodToMs(config.get('timestampAgePeriod')))`. Call it once where config is first available at startup and in `onConfigSave`. Start one `setInterval` of 60 000 ms that calls `refreshTimestampAges` only when the setting is on and `document.visibilityState === 'visible'`.

- [ ] **Step 6: CSS** in `src/assets/css/style.css`, all selectors under `html[data-bsky-nav-ts-age] a.bsky-nav-ts-age`:
  - Levels 0–3: `color: color-mix(in srgb, var(--bsky-nav-text) <p>%, var(--bsky-nav-ts-age-base))` with `<p>` = 100, 75, 50, 25. Add token `--bsky-nav-ts-age-base: var(--bsky-nav-text-low)` (the gray Bluesky's timestamps use; confirm in the browser, and correct the token if Bluesky's gray differs). Level 4: no rule (Bluesky's own gray).
  - Level 5 (old): `background: var(--bsky-nav-ts-old-bg); color: var(--bsky-nav-ts-old-text); border-radius: 999px; padding: 0 6px;`. Define `--bsky-nav-ts-old-bg: color-mix(in srgb, var(--bsky-nav-warning) 22%, transparent)` and `--bsky-nav-ts-old-text: var(--bsky-nav-warning-text)` in the shared token block (they derive from per-theme tokens, so Dim/Dark follow). Check ≥ 4.5:1 in all three themes; adjust the percentage if not.

- [ ] **Step 7: Build and lint**

Run: `npm run build && npx eslint src/timestampAge.js src/handlers/FeedItemHandler.js src/main.js src/components/ConfigModal.js && npx prettier --check src/timestampAge.js tests/e2e/timestamp-age.spec.ts && node --test tests/unit/`
Expected: build succeeds; no new ESLint errors versus `main` on those files; all unit tests pass.

- [ ] **Step 8: Check in the browser** with the built userscript on bsky.app (Chrome DevTools MCP): turn the setting on, confirm the five shades and the old pill in Light, Dim and Dark, and that turning it off restores the look without a reload. The e2e runs in the logged-in CI.

(No commit: the owner commits on request.)

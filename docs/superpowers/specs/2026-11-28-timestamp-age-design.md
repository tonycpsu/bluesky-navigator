# Timestamp age highlighting — design

Date: 2026-11-28
Status: approved

## Intent

Let the owner see how old a post is at a glance while scrolling: newer posts' timestamps
read brighter, older ones dimmer, and posts past a chosen age get a background on the
timestamp that marks them as old. The owner did not name a single reason; the design
serves both a sense of recency while scrolling and making old posts obvious.

## Goals

- A settings toggle turns it on or off.
- Timestamp text brightness steps down with age in **five levels**, on a stretched scale
  (owner's choice, approach B): under 1 hour, under 6 hours, under 1 day, under half the
  period, up to the period.
- Past the period, the timestamp gets an "old" background (a pill behind the text).
- The period is configurable; default **1 week**.

## Non-goals

- Timestamps outside feed posts (sidecar replies, post page, post-view modal). Feed only
  for now.
- Color-hue scales (approach C) or a continuous fade (approach A).

## Anti-goals

- Hurting legibility: the dimmest level must still be readable in light, dim and dark.
- Fighting the timestamp format setting: the text from `postTimestampFormat` stays as is.

## Approaches considered

- **A. Continuous fade** from full to dim across the period. Precise, but on a linear scale
  minutes and a day look alike. Rejected.
- **B. Five stepped levels on a stretched scale**, plus the old background. Keeps early
  hours distinct, matches the feed map heatmap's five levels, easy to theme. **Chosen.**
- **C. Green→yellow→red.** Most visible, but competes with other colors and reads as
  good/bad. Rejected.

## Design

- **Settings** (config modal, next to the timestamp format settings):
  - "Highlight timestamp age" checkbox. Default off (my call: it changes the feed's look,
    so opt in).
  - "Old after" select: 1 day, 3 days, 1 week, 2 weeks, 1 month. Default 1 week. Shown
    only when the checkbox is on.
- **Age** is measured from the post time shown in the timestamp (for reposts, the original
  post's time, which matches what is displayed).
- **Levels:** boundaries 1 h, 6 h, 1 d, period/2, period. Boundaries at or above the period
  are dropped (so a 1-day period gives fewer levels), always keeping "under period" and
  "old". Brightness works by color, not opacity (my call, found while planning: Bluesky's
  timestamps are already gray, so dimming them further would hurt legibility): the freshest
  level uses the theme's main text color and the oldest in-period level is Bluesky's normal
  timestamp gray, with even steps between.
- **Hook:** apply in the feed handler's `applyTimestampFormat` override
  (`src/handlers/FeedItemHandler.js` ~235, which also covers profile and saved feeds), after
  the base method (`src/handlers/ItemHandler.js` ~7671) reads the post date from the
  timestamp link; set as a data attribute on the timestamp link. Ages advance while the page is open, so levels are refreshed on each
  decoration pass and about once a minute (my call).
- **Toggling** the setting or changing the period takes effect without a reload.

## Left to the builder

- Exact color mix per level and the old background color per theme
  (light/dim/dark), via CSS in `src/assets/css/style.css`.
- The level computation as a pure, unit-tested function (age and period in, level out),
  including boundary cases and the short-period collapse.
- Setting key names, following the existing config conventions.

## Extension: more timestamps and custom colors

Status: approved

The owner asked to extend it beyond plain feed posts and to make the colors configurable;
they picked option B for the colors.

### Approaches considered (colors)

- **A. Fresh color only.** One picker; the pill stays amber. Not chosen.
- **B. Fresh color and old-pill color, behind "Use theme colors" (on by default).**
  **Chosen.**
- **C. Fresh and pill color per theme (six pickers).** Only option that guarantees
  contrast everywhere, but heavy. Not chosen.

### Coverage (supersedes the feed-only non-goal above)

- **Repost time:** the "Reposted by … time" label we add is colored by the repost's own
  time (from `getRepostTime`), including estimated (`~`) times.
- **Quoted posts:** the embedded post's timestamp is colored by its own time, separately
  from the outer post.
- **Reply sidecar and post page** (`PostItemHandler`): their timestamps are colored too.
- **Post-view modal** stays plain (unchanged).
- Same period, same levels and pill everywhere; refresh with the existing minute timer and
  tab-visible refresh.

### Colors

- "Use theme colors" checkbox, default on: current behavior, nothing changes.
- When off, two color pickers appear:
  - "Fresh color" (default `#1085fe`, Bluesky blue): replaces the theme text color at the
    newest end; levels still fade to Bluesky's gray.
  - "Old color" (default `#FFC404`, the current amber): the pill background uses it at 22%,
    and the pill text is 45% of it mixed with the theme text, as today.
- One color applies to all themes (my call: the help text warns that a color can be hard
  to read in one theme; nothing blocks it).
- Changes take effect without a reload.

### Left to the builder

- Finding the timestamp markup in quoted posts, the sidecar and the post page (check
  live), and how each gets tagged and refreshed.
- How the custom colors reach the CSS (my suggestion: CSS variables set on `<html>`).
- Unit tests for any new pure logic; e2e coverage for at least one new case.

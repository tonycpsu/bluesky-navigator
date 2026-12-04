# Mobile navigation: scroll selects, plus a jump button

Status: draft for approval (2026-12-04)

## Why

The floating up/down arrows (`#prevButton` / `#nextButton`, `setupFloatingButtons` in
`src/handlers/ItemHandler.js`) were meant to make moving between posts and replies usable
on a phone. They never worked well and no longer appear to work. On a phone, two small
targets at the left edge are out of thumb reach, and stepping one post at a time
competes with the scrolling people already do.

## Goals

- On a phone, the selected post follows the reader's scrolling, with no extra action.
- In a thread, one tap skips past a long sub-thread to the next top-level reply.
- In the feed, one tap jumps to the next unread post.

## Non-goals

- Desktop behavior does not change (keyboard, wheel scroll-to-focus, hover-to-focus).
- No new swipe gestures. Horizontal swipes stay like and mark-read; vertical swipes belong
  to scrolling.
- Feed-map scrubbing and thread-line taps (ideas 3 and 4) are out of scope for now.

## Anti-goals

- The button must not cover post content or Bluesky's own controls (tab bar, compose
  button).
- Scrolling must never feel hijacked: no forced snapping mid-fling, no jumps while the
  finger is down.

## Recon finding

Scroll-to-focus (`selectBestVisibleItem`) only runs when `userInitiatedScroll` is true,
and only the `wheel` handler sets that. Touch scrolling never selects anything today,
which is why this setting does nothing on a phone.

## Approaches considered

1. **Scroll selects + one jump button (chosen).** Scrolling handles small moves; the button
   handles the big skip. Matches how phone users already read and the Reddit app's
   well-liked next-comment button.
2. **Fix the two arrows.** Cheapest, but keeps the out-of-reach, one-step-at-a-time design
   that never worked well.
3. **Edge tap zones.** Fast, but collide with taps on links, images and Bluesky's controls.

## Design

### Scroll selects (mobile view only)

- Touch scrolls count as user-initiated: `touchstart`/`touchmove` on the document set the
  same flag the wheel sets, so the existing `scrollToFocus` setting now works on touch.
- On mobile, when scrolling stops (no scroll events for ~150 ms after the finger lifts),
  select the post crossing a focus line one third down the visible area (below the
  toolbar). Selecting must not scroll the page.
- No CSS scroll-snap in this version. (My call: snapping fights momentum scrolling on long
  posts; it can come later if reading still feels loose.)
- Only in mobile view (`state.mobileView`); desktop wheel behavior is unchanged.

### Jump button (mobile view only)

- One round button, about 48 px, fixed at the bottom right, above Bluesky's bottom tab
  bar and clear of the compose button. Appended to `document.body` with `position: fixed`,
  so it does not depend on Bluesky's markup.
- **Thread page:** tap selects and scrolls to the next top-level reply (a direct reply to
  the thread's root post), skipping nested replies. Long-press (~500 ms) goes to the
  previous one.
- **Feed:** tap jumps to the next unread post (`jumpToNextUnseenItem`). Long-press goes to
  the previous post.
- Shows a small position counter, e.g. `7 / 23`: top-level replies in a thread, posts in
  the feed.
- Hidden when there is nowhere further to go, and while a modal, the bottom sheet or a
  media viewer is open.
- Has an aria-label and announces moves through the existing `announceToScreenReader`.

### Removal

Delete `setupFloatingButtons`, `#prevButton` / `#nextButton`, their CSS, their icons if
unused elsewhere, and any setting or test that refers only to them.

## Settings

- Reuse `scrollToFocus` (default on).
- New checkbox `mobileJumpButton`, default on: "Show the jump button on mobile".

## Testing

Fake-backed Playwright tests with a phone-sized viewport and touch enabled:
- a touch scroll followed by a pause selects the post at the focus line
- in a thread with nested replies, tapping the button lands on each top-level reply in turn
- in the feed, tapping lands on the next unread post; long-press goes back
- the button does not appear in desktop view
- the old arrows are gone

## Left to the builder

- How to find top-level replies in Bluesky's thread DOM (by indentation, thread lines or
  the script's own thread data), and the exact focus-line and idle timings.
- The button's icon and exact offset above the tab bar.

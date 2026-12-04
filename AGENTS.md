# Bluesky Navigator - Agent Guidelines

Tampermonkey userscript that adds keyboard navigation, read tracking, filtering, and enhancements to Bluesky.

## Quick Reference

```bash
npm run dev      # Watch mode for development
npm run build    # Production build
npm test         # Run the fake-backed Playwright tests (same as test:fake)
npm run test:fake-firefox  # Same specs in Firefox
```

## Architecture

### Core Files
- `src/main.js` - Entry point, initialization, DOM observation
- `src/state.js` - Default state object and state proxy
- `src/StateManager.js` - State persistence (local + optional remote sync)
- `src/ConfigWrapper.js` - Configuration management wrapper

### Handlers (in `src/handlers/`)
- `ItemHandler.js` - Base class for item navigation, keyboard handling, scroll management
- `FeedItemHandler.js` - Feed-specific logic, filtering, feed map, timeouts
- `PostItemHandler.js` - Single post view
- `ProfileItemHandler.js` - Profile page handling

### Components (in `src/components/`)
- `ConfigModal.js` - Settings UI with tabs (Display, Rules, Timeouts, etc.)
- `ShortcutOverlay.js` - Keyboard shortcuts help overlay
- `PostViewModal.js` - Full-screen post view with sidecar
- `LeftSidebar.js` - Desktop left nav modes (`leftSidebarMode`: Fixed / Collapsible / Auto-hide). Widens the center column into the nav's space by measuring the natural layout (so it composes with `hideRightSidebar`, `compactLayout`, `postWidthDesktop`); collapsed state persists in config (`leftSidebarCollapsed`). Anything that changes the column's natural width should dispatch `LAYOUT_CHANGED_EVENT` so it re-measures. Alt+B (Handler.js) dispatches `TOGGLE_LEFT_SIDEBAR_EVENT` to toggle it in Collapsible mode
- `JumpButton.js` - Mobile-view floating jump button (`mobileJumpButton`): tap moves forward, long press back, through targets from the active handler's provider methods (`jumpTargets`, `jumpForward`, `jumpBack`, `jumpPosition`, `canJumpForward`). Feeds: next unread post; thread pages (`PostItemHandler`): top-level replies, found from the DOM: a nested reply has bsky.app's 2px thread-line marker (`div[style*="width: 2px"]`) in its first row, a direct reply to the URL post doesn't (a canary test in `mobile-nav.spec.ts` checks the marker); the button is mounted only in mobile view

### Other
- `src/assets/css/style.css` - All CSS styles
- `doc/remote_state.md` - Remote state sync setup

## Critical Patterns

### State Management
Always use `updateState()` for state changes that should persist:
```javascript
// Correct - persists across reloads
state.stateManager.updateState({ timeouts: newTimeouts });
state.stateManager.saveStateImmediately();

// Wrong - doesn't persist
state.timeouts = newTimeouts;
```

### jQuery vs DOM Elements
Many methods receive jQuery objects. When you need raw DOM access:
```javascript
// Handle both jQuery and raw elements
const el = element instanceof $ ? element[0] : (element.jquery ? element[0] : element);
if (el && el.style) {
  el.style.setProperty('scroll-margin-top', value, 'important');
}
```

### CSS with !important
jQuery `.css()` ignores the third parameter. Use native API:
```javascript
// Wrong - third param ignored
$(element).css('scroll-margin-top', '50px', 'important');

// Correct
element.style.setProperty('scroll-margin-top', '50px', 'important');
```

### Remote State Sync
Remote sync (SurrealDB, `src/StateManager.js`) stores three things:
- `state:current` - the whole state minus `filter`, `seen`/`seenRemoved` and non-serializable
  objects. Last-writer-wins by `lastUpdated`: on load the newer copy is used, keeping only the
  local `filter` (device/session-only). `timeouts`, `rulesConfig`, `focusedPostId` etc. sync.
  Writes are conditional (`WHERE lastUpdated <= ours`) so they never clobber a newer copy.
- `seen:<postId>` records - merged per post. Marking a post unread records a tombstone
  (`state.seenRemoved` locally; `timestamp` unset + `removed` set remotely) so the newest
  read/unread mark wins across devices. `state.seen` only ever holds read posts.
- `watch:<postId>` records - watched threads (`src/watch/WatchStore.js`, `watchRemote.js`),
  merged per post with `mergeWatch`. Stopping a watch leaves a tombstone (`removedAt` set);
  remote tombstones are deleted after 30 days. Local saves re-read and merge the GM value
  (`bluesky_navigator_watches`) so tabs don't clobber each other; remote pushes are
  read-merge-write, debounced 5 s, and skipped for the session if the initial sync fails.

```javascript
// Filter is the only field preserved locally when remote state:current is newer
const { filter, seen, seenRemoved, ...remoteRest } = remoteState;
return { ...defaultState, ...remoteRest, filter: savedState.filter || '', seen: merged.seen, ... };
```

## Handler Architecture

### Inheritance Chain
```
Handler (base)
  └── ItemHandler (navigation, keyboard, scroll, popups)
        ├── FeedItemHandler (feed filtering, feed map, timeouts)
        ├── PostItemHandler (single post view)
        ├── ProfileItemHandler (profile pages)
        └── SavedItemHandler (saved posts)
```

### Key ItemHandler Methods
- `handleItemAction(event)` - Keyboard shortcut dispatcher
- `filterItems()` - Apply current filter to items
- `updateFilterEnforcement()` - Periodic re-filtering for React DOM updates
- `applyThreadStyling(element, selected)` - Visual styling for focused item

### Filter Enforcement
Bluesky's React can re-render DOM and remove our filtering. Use intervals carefully:
```javascript
if (this.state.filter || hasActiveTimeouts) {
  this._filterEnforcementInterval = setInterval(() => {
    if (this.ignoreMouseMovement) return; // Skip during navigation
    // Re-apply filters...
  }, 200);
}
```

## Common Pitfalls

1. **Scroll interference**: Filter enforcement can interfere with scroll. Check `ignoreMouseMovement` flag.

2. **Author handle extraction**: Posts use `getAuthorHandle()`, reposts also need `getReposterHandle()`.

3. **Config vs State**: Config (`this.config.get()`) for user preferences, State (`this.state`) for runtime data.

4. **Event cleanup**: Always clean up intervals/listeners in `deactivate()`:
```javascript
deactivate() {
  if (this._myInterval) {
    clearInterval(this._myInterval);
    this._myInterval = null;
  }
}
```

## Testing

Tests are Playwright specs. Most run against a fake Bluesky (`tools/fake-bluesky/`) with the built
userscript injected directly: no account, no network login, no Tampermonkey.

```bash
npm run test:fake                      # Chromium, tests/e2e-fake (the required CI check, job `test`)
npm run test:fake-firefox              # Same specs in Firefox (advisory in CI)
npm run test:fake -- --grep "name"     # Single test
npm run test:real                      # Real-account smoke tests, CI only (see below)
```

`npm test` is `test:fake`. The fake projects build the script once (`tests/fake-setup.mjs`) and
need no `tests/.env`. bsky.app's own page and bundles still load live from bsky.app.

**Real smoke tests (`tests/e2e/`, `test:real`)** run in Firefox + Tampermonkey against bsky.app with
the test account in `tests/.env` (`BSKY_IDENTIFIER`, `BSKY_APP_PASSWORD`). They run only in CI
(`.github/workflows/test-real.yml`: nightly, on pushes to main, or by hand), never as a PR check.
Do not run them locally. Never upload their Playwright output (traces can contain login values) and
never turn `--trace` on for them.

**CI:** `.github/workflows/test.yml` ("Playwright Tests") runs job `test` (required; Chromium) and
`fake-firefox` (advisory; its test step is `continue-on-error`) on PRs and pushes to main.

### Writing a builder-based test

Specs are in `tests/e2e-fake/`. Describe the world with `worldBuilder()`, hand it to the `fake`
fixture with `test.use({ world })`, and drive the page with `FeedPage`:

```ts
import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';

const WORLD = worldBuilder().withAccounts().withFeed(15).withSelfThread({ length: 1 });
test.use({ world: WORLD });
```

See `tests/e2e-fake/timestamp-age.spec.ts` and `tests/e2e-fake/threads.spec.ts` for complete
examples, `tests/e2e-fake/helpers.ts` for shared helpers, and `tools/fake-bluesky/README.md` for the
builder methods, how requests are answered, and the fixed clock (`FAKE_NOW`).

## Code Style

- No semicolons (project uses no-semi style)
- ES6 modules with default exports for classes
- JSDoc comments for public methods
- Console logs only for debugging (remove before commit)

## Adding Features

1. **New hotkey**: Add case in `ItemHandler.handleItemAction()`
2. **New config option**: Add to `CONFIG_SCHEMA` in `ConfigModal.js`
3. **New state field**: Add to `DEFAULT_STATE` in `state.js`
4. **New UI panel**: Add tab in `ConfigModal.renderTabs()`
5. **New CSS**: Add to `src/assets/css/style.css` with section comment

## Build Verification

Always rebuild and test after changes:
```bash
npm run build
npm test
```

The git commit hook automatically rebuilds, but manual verification catches issues early.

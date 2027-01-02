# Bluesky Navigator - Agent Guidelines

Tampermonkey userscript that adds keyboard navigation, read tracking, filtering, and enhancements to Bluesky.

## Quick Reference

```bash
npm run dev      # Watch mode for development
npm run build    # Production build
npm run test:unit  # Unit tests, in about 15 seconds. Brings its own Node 24: the test runner of older ones can hang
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
- `mutedPosts.js` - What shows of posts in muted topics on Home: the `Muted: <topic>` line above a revealed or opened post, the line in place of a collapsed one, and the status bar's count button. `FeedItemHandler` decides which posts are muted. The collapsed line is the last child of the post's row (`.thread`, not inside the item, which keeps `filtered`), so it moves and goes with the row; on Bluesky's own nodes only classes are set (`topic-muted`, `filtered`)
- `selfReplyPrehide.js` - With **Unroll threads** on, feed items that are their author's own replies are hidden up front (class `self-reply-prehidden`, plus `.filtered`) when the post that starts that run of the author's posts is an unread, shown item the reader hasn't passed (earlier in reading order, or later but at or after the selection): its unroll will show them. `selfRepliesToPrehide()` is the pure decision (items in reading order, i.e. DOM order after the sort); `FeedItemHandler` (home feed handler only, needs the API login) looks up each item's reply parent with `getPosts` (only authors with more than one item, plus same-author posts between a reply and the thread start) after each load, and applies the result inside `filterItems()`, so rules, hide-read and re-filters keep it. Hiding is sticky while the thread start stays shown (reading it doesn't bring the replies back); never newly hides the selected item, items before it, or items above the viewport; shows them again when the thread start is filtered out or gone, or its unroll leaves them out (`onSelfThreadUnrolled`). Reading the thread start marks them read (`markPrehiddenRepliesRead`). bsky.app's Following feed shows a thread's newest replies as rows under its first post; custom feeds can show replies as items of their own (the fake's `withCustomFeed`)

### Components (in `src/components/`)
- `ConfigModal.js` - Settings UI with tabs (Display, Rules, Timeouts, etc.)
- `ShortcutOverlay.js` - Keyboard shortcuts help overlay
- `PostViewModal.js` - Full-screen post view with sidecar
- `MediaViewer.js` - Full-screen viewer for an unrolled thread's images, videos and link previews (`src/handlers/threadMedia.js` lists it from the API posts kept in `ItemHandler.unrolledThreads`), opened by `m` or a click on an image. Also shows any post's link preview for `m` (`linkMediaFromCard`), so `m` never leaves the page. bsky.app's own viewer still opens for a single post's images, or when only the thread's first post has some
- `LeftSidebar.js` - Desktop left nav modes (`leftSidebarMode`: Fixed / Collapsible / Auto-hide). Widens the center column into the nav's space by measuring the natural layout (so it composes with `hideRightSidebar`, `compactLayout`, `postWidthDesktop`); collapsed state persists in config (`leftSidebarCollapsed`). Anything that changes the column's natural width should dispatch `LAYOUT_CHANGED_EVENT` so it re-measures. Alt+B (Handler.js) dispatches `TOGGLE_LEFT_SIDEBAR_EVENT` to toggle it in Collapsible mode
- `JumpButton.js` - Mobile-view floating jump button (`mobileJumpButton`): tap moves forward, long press back, through targets from the active handler's provider methods (`jumpTargets`, `jumpForward`, `jumpBack`, `jumpPosition`, `canJumpForward`). Feeds: next unread post; thread pages (`PostItemHandler`): top-level replies, found from the DOM: a nested reply has bsky.app's 2px thread-line marker (`div[style*="width: 2px"]`) in its first row, a direct reply to the URL post doesn't (a canary test in `mobile-nav.spec.ts` checks the marker); the button is mounted only in mobile view, and makes way for dialogs and the notification bar's open panel
- `UIManager.js`, `followCenterColumn.js` - The toolbar and the one status bar of all pages (`#bsky-navigator-global-statusbar`). Handlers fill the bar's sections on Home, Profile and Saved (`FeedItemHandler.useStatusBar` / `clearStatusBar`); elsewhere it has the page's name, while nothing is new. It goes right after `main`, not into `body`: all of bsky.app's `#root` is one stacking context, so a child of `body` is either above bsky.app's composer, drawer and image viewer or below the page, while after `main` it covers the page and they cover it. Page changes leave it there; `putBack` moves it back if bsky.app replaces the shell. `followCenterColumn.js` starts it at the center column's left edge; above 800px it ends at the window's right edge (`right: 0` in style.css), below that where the column ends, and it is full width on Messages. What would be on top of it there ends above it: the fixed sidecar with its connector and button (`ItemHandler.getBarTop`), and Bluesky's right column, which comes after it in `#root` (style.css). `followCenterColumn.js` also publishes its height as `--bsky-nav-bar-height`, keeps that much room at the end of the page (`--bsky-nav-page-end`; when the bar gets lower with the page scrolled to its end, the room stays until the reader scrolls away, as the browser would otherwise move the page) and dispatches `BAR_CHANGED_EVENT` when it moves (with `detail.isMoved`: the feed map is drawn anew) or its height changes (`BarPanel.js` does when the panel's height changes). For the bar's height always measure `BAR_ROW_SELECTOR` (`constants.js`), its row and the feed map: the open panel is inside the bar and doesn't count

### Other
- `src/assets/css/style.css` - All CSS styles
- `src/sidecar.html` + `src/handlers/postFormatting.js` - The script's own post templates (sidecar panel, post-view modal replies, unrolled thread posts, reader view, thread captures) and the data they get from API post views, embeds included (images, video posters, link cards, quotes)
- `src/watch/` - Watched threads (bell, `w`/`W`/`Alt+w`, the Watched tab on Notifications, toasts, the nav badge). `WatchPoller` checks each watch with `getPostThread` every few minutes, one at a time with gaps, and `replyTree.js` diffs its replies. Each watch reports its own kinds (`watchKinds.js`): a record's optional `kinds: {replies, reposts, quotes}` with `kindsUpdatedAt`, set from **Watch reposts by default** / **Watch quotes by default** (`watchReposts`, off by default / `watchQuotes`, on by default; replies always on) when the watch is created; records without `kinds` follow those settings (`resolveKinds`). The per-post watch menu (`watchMenu.js`: right-click or long press on the bell, `W` on the focused post, same target as `w`) and the Watched tab's checkboxes change them through `WatchService.setKinds`/`setKind`; opening the menu on an unwatched post watches it with the defaults, and turning every kind off stops watching. Turning a kind off drops its unseen items (and, for reposts/quotes, the sub-record, so turning it back on takes a new silent baseline); with replies off, new replies are still added to `known`, unreported (`applyCheck`'s `report: false`). For a watch's reposts / quotes it also lists reposters (`getRepostedBy`, profiles only, no repost times) and quotes (`getQuotes`, newest first), but only when the thread's `repostCount` / `quoteCount` grew since the last check (`engagement.js`: `needsListing`, `stopPaging`, `applyListing`). A watch record's optional `reposts` (`{count, known: reposter DIDs, unseen}`) and `quotes` (`{count, known: URIs, knownBefore, unseen}`) sub-records appear once that kind is baselined (the first check after turning the setting on lists one page silently); records without them work as before. Paging stops at a page holding a known item, at the end, once enough new items were found, or after `MAX_ENGAGEMENT_PAGES`. Unseen counts, `markSeen`, merging and the Watched tab cover all three kinds. Each reply and quote in `unseen` has optional read marks, `readAt` / `unreadAt` (`readMarks.js`; reposts have none): the newest mark wins, one without marks is unread, and every count (Watched tab, nav badge, bells, hide-read's exception, toasts) counts only unread ones. Merges keep the latest of each mark, and an item one copy knows but no longer lists stays gone. Read ones stay listed (dimmed in the Watched tab) for 24 hours (`HIDE_READ_AFTER_MS`), then are hidden, and are removed from storage 7 days after they were read (`REMOVE_READ_AFTER_MS`): removed any sooner, an unread mark made on another device meanwhile would be taken for a dismissal and lost. Opening a thread, a watch toast or a Watched tab link clears no replies or quotes; opening the watched post's page clears its reposts (`markRepostsSeen`, from `main.js`), and "Mark seen" (`markSeen`) clears everything in the watch. `markPostRead` reports each change to `watchService.notePostRead`, and `batchSeenUpdates` all of its changes at once to `notePostsRead`, both after the read state is updated; the service also copies read times from `state.seen` (`readTimeOf`, `_copyReadTimes`) as it reloads storage and finds posts, so one read elsewhere, or whose mark an older version dropped, stays read. The event this sends arrives in the middle of moving off a post, so the `WATCH_CHANGED_EVENT` listeners in `FeedItemHandler` (muting) and `PostItemHandler` (focusing a new reply) do that work in a microtask, after the move. New replies on the thread page: a reply shows as new while a watch lists it (`watchService.newReplyBatches()`) and it isn't read (`isReplyRead`: the watches' marks, else `state.seen`). `seenBatch.js` builds those batches (`newReplyBatches`, `batchesForPage`, `newReplyKeys`). Only the stored `seenBatch: {at, replies}` field is a leftover, from versions where opening a thread cleared it: it is no longer written, but one an older version stored is still merged, synced and shown as new until it expires (`SEEN_BATCH_TTL_MS`, 24 h), and `main.js` deletes the older localStorage batches (`LEGACY_SEEN_BATCHES_KEY`) at startup. `PostItemHandler` reads `newReplyBatches()` (every watch's current replies, but for hidden ones, plus live legacy batches) when a thread visit starts (`startNewReplyVisit`), on each load and on `WATCH_CHANGED_EVENT` (a poll or sync can bring more), and marks matching items by post id (rkey): `data-bsky-nav-new-reply` plus a `.bsky-nav-new-reply-pill` after the timestamp, on bsky.app's items (`applyItemStyle`, so later-rendered replies and read-state changes too) and the sidecar's `.sidecar-post[data-uri]` (`bindSidecarHandlers`). On a fresh (not Back/Forward) visit it selects the oldest unread new reply of this thread's batch (`batchesForPage`: the watched post's batch, or the one holding the page's reply) once it renders, unless the user moved first, without marking it read, and shows an "N new replies" message (`showMessageToast`) counting the unread ones. Its `markItemRead` override marks a reply shown as new on this visit, or listed by a watch, read when the selection leaves it with a marking move (j / k, and ] / [), even with **Save post state** (`savePostState`) off, which otherwise keeps thread pages from marking posts read. `>` / `<` move through the replies shown as new on this visit (`visitNewReplyKeys`), read since or not, so `<` can go back to one just left; they stop at the last / first one with a "No more new replies" / "No earlier new replies" message (`>` on the last one also marks it read). The poller counts every reply under the post, but bsky.app's thread page leaves some out (its default view requests `getPostThreadV2` with `below=10`, `branchingFactor=1`: one response per nested reply), so `newReplyStops` orders the page's new replies together with the ones it leaves out (`newRepliesElsewhere`). For those it loads the watched thread's reply tree once per visit (`loadNewReplyThreads`, `getPostThread` at the poller's depth), and the pure `src/watch/newReplyTour.js` places each after what the page shows of its conversation; `openNewReplyInSidecar` selects its closest ancestor on the page and drills the sidecar to its level, with no page load. `>` / `<` run through all of them in that order; `>` past the last goes back for any still unread before saying "No more new replies". When the sidecar can't show (off, or a narrow window) `>` opens the oldest unread one on its own page (`openNewReplyElsewhere`). The arrival message says how many aren't on the page (not `n`: bsky.app's `n` opens its composer)
  - How deep a watch goes: a record's optional `depth` (1 to 3; new watches 1, records without it every level) and `depthAt`. `reach.js` (pure) alone decides which replies a watch reports, from the branch and the depth: checks, merges, `_shown` and the bells all ask it (`isReported`, `reportedSince`, `coversRepliesTo`); never test one of the two elsewhere. A reply's `level` is how far below the watched post it is, where posts with which the author goes on count as the watched post (`replyLevelOf`). `collectReplies` puts it on entries of `unseen`; one without it, stored before, shows until a check adds it, and a check never changes one, or it could go back and forth with a merge. Replies found too deep go to `skipped`, as those of a branch that is off. The later `depthAt` wins a merge, but one from before the merged `watchedAt` doesn't count, as with branches. `tests/unit/watchReach.test.mjs` and `tests/e2e-fake/watch-depth.spec.ts` cover it.
  - Bells on replies: a reply below a watched post is *covered* if replies to it are within the watch's depth, and its bell turns its own branch off and on. `branches.js` (pure) holds the rule (the nearest setting above decides, else on) and the record's optional `branches: {[rkey]: {on, at}}`, merged key by key by `at`; `on: null` is a setting taken back, and settings from before the merged `watchedAt` don't count. Entries of `unseen` have a `path`, the rkeys of the replies between them and the watched post. What is off is hidden by `WatchService._shown`, never removed, so count and list only through the service's queries; new replies found below it are only noted. Replies found while their branch is off go to the record's optional `skipped`, not to `known`, as "known but not listed" means dismissed. To each copy a reply is new, skipped, listed or dismissed, and a merge takes the latest of these (top of `watchRecords.js`); keep it that way, or merges depend on their order. A check reports a skipped reply only if its branch was on before it came. Undo of a stop (`restoreWatch`) dates the watch and its settings after the tombstone, or that would win. Versions without these fields drop them when they write, so a copy without them must never win a merge.
  - `replyPaths.js` remembers where replies are, from every thread `api.getThread` loads (whose they are is in their URIs); `WatchService.branchFor` / `setBranch` use it and the entries' paths. Nothing may be requested for it on feeds; a thread page asks once per visit (`PostItemHandler.lookUpReplies`). A press sets every watch above the reply, or another one would go on reporting it.
  - All bells are the markup of `replyBell.js` and get state, label and presses from `watchButton.js` (`bellState`, `pressBell`). They are hidden until `refreshWatchButtons` has run on them: call it after rendering a template (`finishRendered`, `showRenderedPost`).
- `src/news/` - Bluesky's own notifications of the app-password account, for toasts and the notification bar. `newsRecords.js` has the pure rules, `NewsService.js` stores, fetches and hides them and says which get a toast (`NEWS_CHANGED_EVENT`), `SubjectPosts.js` looks up the liked posts, only once somebody asks, `newsToast.js` is the toast's text, `notificationsPage.js` tells what the Notifications page shows, and `blueskyUnread.js` hears of and sets bsky.app's own unread count. Nothing is synced. When changing this:
  - All tabs share one record per account, in `bluesky_navigator_news_<did>`: the record has no account in it. Read it right before each change and write it with no `await` between (`NewsService._change`).
  - All visible tabs together ask once in 30 seconds, through a claim (`bluesky_navigator_news_claim_<did>`, `tabClaim.js`). The tab that asks shows the toasts, and stores them as shown first, also with toasts off, or turning them on would bring all at once. With `newsReplies`, `newsLikes` and `toastNotifications` all off nothing is fetched. Settings are read as stored.
  - A toast for a like waits 3 seconds for the liked post, replies don't wait. A watch's toast leaves out what had one from here (`wasToasted`).
  - One request gives 100. If that doesn't reach back to the last fetch (`reachOf`), `_fetchPages` reads up to 3 pages and then answers alone (`reasons`), as very many likes can come at once: no answer may be missed, likes may. Only what the pages of all kinds cover can count as taken back. If the extra requests fail the merge is `isPartial`: `newestAt` stays, so a later fetch, after 5 minutes (`partialAt`), reaches as far again.
  - A refused login (`newsLogin.js`) is tried again after 2 minutes, then ever longer up to an hour, for all tabs together (`bluesky_navigator_news_login`); any login that works ends the waiting. As the script starts, what is older than 7 days goes, for every account (`_prune`): a record of which nothing is left is stored as `null`.
  - Of more than 20 new items in one request answers get their toasts first. `shown` means that an item needs no toast, `toasted` that it had one: only that, or its being cleared, silences the watch's.
  - Toasts and their dismissal never tell Bluesky anything. Only the bar's top "Mark all" does: `hold(ids, {isAll})` notes the time of the newest notification this page was told of (`toldNewest`), of any kind, and one ms more, as Bluesky counts only what is older as seen. Once Undo has ended that is `tellSeenAt` in the record, written with the cleared items, and stays there until `markAllSeen` has worked. Any tab tries at its polls, one at a time (claim `bluesky_navigator_news_tell_<did>`), and asks for Bluesky's seen time first, so it is told once. Then `showUnread` sets bsky.app's badge through its own `NOTIFS_BROADCAST_CHANNEL`, never before.
  - bsky.app marks all as seen itself when it loads the "All" tab of its Notifications page, also behind the Watched tab. `setNotificationsPage` tells them apart: `list` clears likes, reposts and follows, `watched` keeps them by the record's `unlooked`, a time in which Bluesky's seen time counts for nothing. While the list shows, `noteAllSeen` (bsky.app says that nothing is unread) asks at once. All this only if bsky.app is signed in as the app password's account.
  - A reply cleared here is dismissed in the watches too, whenever one lists it (`clearedAnswers`, `WatchService.dismissPosts`): a watch finds it minutes later, or brings it by sync. While "Mark all" waits, `holdDismissal(selection, uris)` hides it there.
  - With **Watch threads** off nothing shows what the watches list, so `listedUnwatched` lifts the mark `watched` from those posts, not from ones dismissed there.
  - A reply or quote that a watch lists is the watch's news for good, also once dismissed there or the watch is stopped: the item is then marked `watched` in the news record. `takenPosts` in `watchRecords.js` decides it. What a watch only knows counts too if it came after the first check (the optional, synced `baselinedAt`, of the record and of `quotes`) and the last change of kinds, as it was listed then and dismissed, maybe on another device. In doubt a reply shows in the news: twice is better than nowhere. A tombstone tells nothing, so a dismissal elsewhere may not reach a watch stopped since. `main.js` calls `noteWatches` before it dispatches `WATCH_CHANGED_EVENT`, so that no reply is listed twice.
  - Marking posts read goes through `savePostsRead` or `notePostsRead` (`readPosts.js`), which tell both services.
- `src/bar/` - The notification bar: what is new in watched threads and topics and among Bluesky's own notifications, in the status bar's row, and the panel that lists it (`b`). It copies nothing: `barModel.js` (pure) turns the records of `WatchService` and `TopicService` and the items of `NewsService` into groups and rows, `barHtml.js` (pure) is the escaped markup, `BarPanel.js` the DOM, focus, scroll and height, `TaskButtons.js` the row's buttons with the `barNews` setting on "Buttons", in the look of `barButtonStyle` (`fitCount` has their widths from style.css), `HoverPost.js` the post of the row the mouse is on, above it (never marks it read; `src/playVideo.js` plays its video, with hls.js where the browser can't), and `NotificationBar.js` the state, events and keys. When changing this:
  - A thread's replies are listed as conversations. `barModel.js` alone decides that, from `path` and `to` (whom a reply answers) on the entries of `unseen`: `linkReplies` gives rows `above`, `to` and `depth`, `inConversations` orders them. While the panel is open, `arrange` keeps places by the keys of all it has shown (`extendOrder`), so a late reply goes into its conversation and what was below a removed one stays. A check only adds a missing `to` and never changes one: with merges it would flip at every check after a handle changed. Indentation stops in style.css (`--bsky-nav-bar-max-level`). `tests/e2e-fake/threaded-news.spec.ts` covers it.
  - Replies, threads and topics collapse. What is open is in `expanded` (topics, likes and followers, which start collapsed: `startsCollapsed`, by the kind a group's key begins with) and `collapsed` (the other groups, and replies) of `NotificationBar.js`, by the ids of the items, until the list closes. `visibleRows` in `barModel.js` alone decides what shows, and all that counts listed rows goes by it (`shown`, `_makeRoom`, "Show more"). `isExpanded` of an item is undefined with nothing below it. The state is `aria-expanded` on the row's or heading's own link, and the arrow beside it is a button without a tab stop, always there and `hidden` when it has no use. `_fold` draws with `fold`, which leaves that item in its place on the screen.
  - New trending topics are rows of kind `trend`, with `trend` (the announced entry) and no `uri`, which is what keeps reading, the hovered post, `l`, `p` and `P` away from them. Their bell (`bsky-nav-bar-watch`) is not the bell of posts, which `refreshWatchButtons` would overwrite. `getAnnounced` leaves out watched topics; `watchedTrends` names those watched from their rows, which stay until the list closes. A muted one always goes. `tests/e2e-fake/trending-rows.spec.ts` covers it.
  - The topics bar (`topicsBar`, off; `topicsBarSeconds`) is a second line in `.bsky-nav-bar-summary`, so it counts in the bar's height. `tickerTopics.js` (pure) has which topics and their order, `TopicTicker.js` the line: a topic goes once its seconds are over *and* its text has scrolled to the end, each with a wait of its own (`PausableTimer.js`). Every render calls `update`, which must restart nothing while the shown topic is among the topics. It reads what the poller stored and makes no requests. Its bell, Mute and × share `_toggleWatch`, `_mute` and `_dismiss` with the trending rows, and act on the topic shown as the press began; the second press of a double click never mutes the next one. While a tab has the bar, its What's new lists only announced topics with `isMatch` (they matched the filters, if only later: `markMatches`). `getAnnounced` decides that by `matchesOnly` as it is read, so the others must stay stored, and nothing that clears listed rows may drop them. `matchesOnly` follows the tab's own settings, not those stored, as the bar does. `tests/e2e-fake/topics-bar.spec.ts` covers it.
  - The list of topics (`t` with the topics bar on, or a press on the line) is `TopicsList.js`, with its rows in `topicsListModel.js` (pure). It is a second `BarPanel`, and shares the keys (`panelKeys.js`), the row's markup (`trendItemHtml`), `_toggleWatch`, `_mute` and `_giveFocusBack` with What's new. Only one of the two panels is open, and `--bsky-nav-bar-panel-height` is that one's. `updateListed` holds the order while it is open: new topics come last, and none goes but the muted. Closing it calls `TopicService.topicsListed`: "new" ends for what it listed, and the announced topics are dropped but for the matches, later digests included (`listedAt`). `hasTopicsBar` says who has `t`: the list, or the sidecar, which always has `T`. `tests/e2e-fake/topics-list.spec.ts` covers it.
  - Its second line (`topicsBarPosts`, 0) has posts of the topic shown. `RollingLine.js` is what both lines share: rolling, scrolling, waits and holding. `TopicTicker.js` owns what holds them and goes on once both `isOver`; `PostLine.js` goes through the posts. `PositionMarks.js` shows where each line is; its room depends only on how many there can be, so that nothing beside it moves. `TopicPosts.js` reads them for the topic shown and the next (`want`), one topic at a time, and nothing may wait for it. `topicPicks.js` and `topicWords.js` (pure) choose: a quoted post is as untrusted as the others and often by an account that isn't in the feed, so it needs `source.canShow`, which with a login is false until the author is known not to be muted or blocked. A `HoverPost` of its own, made once there are posts, shows them in full; while it does it holds both lines. With 0 there must be no requests and no second `HoverPost` in the page. `tests/e2e-fake/topic-posts.spec.ts` covers it. `]` `[` (posts) and `}` `{` (topics) step through both lines: `NotificationBar._onStepKey` listens on window ahead of the panels, which keep all keys from the page, and has the preview go along. A step works also while the line is held; `isChanging` keeps the topic just left, whose time may be over, from going on meanwhile, and the posts of topics passed on the way aren't read (`_askForPosts`, `isPassing`).
  - Bluesky renames topics, and its API has only the name now. `topicNames.js` (pure) keeps the names in the trend memory (`memory.names`, written by `noteTrends`), so an older version of the script that rewrites the memory drops them, which does no harm. `isOtherSubject` tells a new subject from a new wording; `earlierNameOf` gives what the topics bar shows, and a change makes `TopicPosts` read again. `pickPosts` goes by what the posts say, not by the name: see the thresholds in `topicPicks.js`.
  - `topicsBarPosition` can put the line in the page's toolbar. `TopicsBarPlace.js` alone moves it, with its list, as one element: handlers make and remove `#bsky-navigator-toolbar` without knowing of it, and a `MutationObserver` puts it back before the browser draws, last in the toolbar, or in the status bar on pages without one. A move takes the mouse and the focus from it without an event, so `TopicTicker.moved` must follow each. There the list hangs from the toolbar (`BarPanel.setTop`, `TOP_PANEL_SELECTOR`): it is no part of `--bsky-nav-bar-panel-height` or `getBarTop`, and the fixed sidecar, which would cover it, goes while it is open if the two overlap. `tests/e2e-fake/topics-bar-top.spec.ts` covers it.
  - "Top of page" (`topicsBarPosition`) is also `TopicsBarPlace.js`: the line becomes a fixed child of the status bar, so it inherits that bar's `left`, `right` and `width`, is covered by what covers the bar, and no page change moves it. `followCenterColumn.js` marks `html` with `bsky-nav-bar-full-width` where the bar is over Bluesky's left nav (Messages), which then starts lower. The line's height is `--bsky-nav-page-top` (0 otherwise; `pageTopHeight()` in JS), and whatever is at the window's top has to add it: `main` gets it as its margin, Bluesky's sticky and fixed headers as their `top`, by their inline styles, and the right column, toasts and our toolbar too (style.css); `measureToolbarHeight` and `PostItemHandler.getToolbarHeight` count it. Its list covers the right column, which comes later in `#root`, only because that is clipped by `--bsky-nav-top-panel-height`. `tests/e2e-fake/topics-bar-page.spec.ts` covers it.
  - Bluesky's notifications are the groups `likes:<uri of the post>`, `followers` and `answers` (replies, mentions and quotes, placed by `linkReplies` as those of threads). Their rows have `newsId`. Rows of people have `label` and `action` and no `uri`, which keeps what is for posts away from them, as with trends; the heading of likes has `postUri` for the hovered post. Each group of likes, and the followers, count once in `summarize`. They come after the login (`newsService.ready`), as part of the page load: nothing is announced, and they go to their places, unless the reader is in the list. `tests/e2e-fake/bluesky-news.spec.ts` covers the list, `bluesky-news-clearing.spec.ts` clearing.
  - A post can move to another group, as an answer does once the check of its thread finds it. If the reader is on it or has it open they go with it (`_followMoved`, `BarPanel.rename`): the element stays, with the focus and the open post. Not after the reader's own removal.
  - If the item the reader is on goes by itself, the next key for a row only goes to the one they were put on (`BarPanel.unaskedId`, `ROW_KEYS`), or it would act on what they haven't seen. After their own × it acts at once.
  - Rows never move under the reader. A redraw updates items in place by `data-bar-slot`, never replaces them, and keeps the list's height while the focus or the mouse is in the panel (`BarPanel.draw`).
  - Where the list can't scroll far enough to keep a row in place, as when rows above it go, it gets lower instead, as the panel stands on the bar, and higher again as they come back (`BarPanel._holdScroll`, `loweredPx`). `anchorId` names the row to keep when that isn't the current one, as for a press on another row's bell.
  - Coming to a row opens its post (`OpenPost.js`, loaded by `PostLoader.js`) and marks it read; opening the panel marks nothing. A row the reader was only put on (after a removal or "Show more") waits with the focus, unopened and unread, until they go to it (`waitingId` in `BarPanel.js`). While the panel has the focus, every key without Ctrl or Cmd is kept from the page, and touches always are.
  - "Mark all" (`clearing.js`) is held, not saved, until its message with Undo closes, as "seen" wins every merge: `WatchService.holdDismissal`, `TopicService.holdSeen` and `holdAnnounced`, and `NewsService.hold` leave the items out of every query meanwhile (`_shown`; never save or merge that map). What is saved as a tab closes can be lost, so `PendingClears.js` also writes each hold to `bluesky_navigator_pending_clears` at once, with the time it is due. Any tab applies due entries on load, when it becomes visible, as soon as one it knows of is due and once a minute. The tab that shows the message moves that time on while the message waits. Entries name single items, never `*`, so later finds aren't swept up, and applying one twice changes nothing. Ids undone or applied elsewhere go to `bluesky_navigator_settled_clears`, as a tab that lags behind can write an entry back.
  - The page's counts are in the feed's toolbar (`FeedItemHandler.placeCounts`). Up to 800px wide they are in the bar's `info` section with the dates and the muted-topics button, and that is in the panel.
- `src/renderPost.js`, `src/readPosts.js`, `src/pendingComposer.js` - For showing posts without a page handler, as the bar does, and shared with the handlers: the compiled post templates and `renderPostHtml`; marking posts read in the read state and in the watches (`savePostsRead`, or `markPostsRead` to restyle the page too); and the reply or quote dialog to open on a post's own page
- `src/topics/` - Watched trending topics (the **Trending topics** sections of the Watched tab, bells, digest and new-topic toasts). `topicFeed.js` reads `getTrends` and each topic's feed (login or public API), `TopicPoller.js` runs a round every 10 minutes while the page is visible (trends, then each watched topic, then the muted topics and, with topic badges on, the other trending topics, those last read 25 or more minutes ago, then searches for more posts on the watched topics, one request at a time with a 2 s gap), `topicSearch.js` decides what those searches ask for, `TopicService.js` ties store, poller and toasts together, `topicRecords.js` (new posts, due, ended, seen, merges, limits) and `topicTrends.js` (filters, remembered ids, hourly digest) are the pure logic, `topicRemote.js` is the `RecordStore` adapter for watched topics, `topicsPanel.js` the view state and markup (`WatchedTab.js` does the DOM work) and `topicCopy.js` the toast text. GM storage keys: `bluesky_navigator_topic_watches` (watched topics), `bluesky_navigator_topic_trending` (last trends read and login status), `bluesky_navigator_topic_memory` (remembered topic ids and what waits to be shown), `bluesky_navigator_topic_opened` (visits to the trending list, for "New"), `bluesky_navigator_topic_round` (round claim), `bluesky_navigator_topic_alert_claim` (which tab shows what is due), `bluesky_navigator_topic_matches_claim` (which tab shows held matches) and `bluesky_navigator_topic_announced` (see below). Only watched and muted topics sync; the rest stays on the device. When changing this:
  - Tabs share the trend memory, so `TopicService` reads its settings fresh from storage (`getSettings`, `_loadSettings`); a tab acting on old settings would lose alerts for the others. A tab that loaded with topics off stays off.
  - Only one tab runs each round, and one shows each toast, through claims in GM storage (`tabClaim.js`, used by `createRoundClaim` and `TopicService`). The last tab to write a claim has it, so slow work checks `isMine()` again before it marks posts reported and shows the toast.
  - Reporting doesn't depend on toasts: with them off, a visible tab still marks due posts reported and takes new topics (`_canReport`), as the notification bar lists only what was reported. Taking new topics adds their names and links to the announced list (`announcedTopics.js`), since the trend memory forgets them then. It is what the bar lists as new trending topics for 24 hours, or until the trending list is opened or they are dismissed. `dismissAnnounced` only ends such news, as opening a topic does. `dismissTopic` (× and `x` on a trending row, in the list and in the line) is lasting: `dismissedTopics.js` (pure; GM key `bluesky_navigator_topic_dismissed`, not synced) keeps the topic out of the topics bar and the announced ones, toasts included, until it has been off the trending list for 7 days. Each read of the trends renews it. It is no mute: posts, watches and the Watched tab don't know of it, and "Mark all", opening a page and closing a list must not call it.
  - Digests are shown after a round, when the page becomes visible (or loads) and once a minute (`TopicService._alert`), so short visits get them; always after the first remote sync has settled. While a round is due or running in any tab, what is due waits for it, for at most 25 seconds (`_waitForRound`): a toast for a few stored posts would hold back what the round finds for 1-3 hours. Rounds read topics due for an alert first.
  - Posts by muted or blocked accounts are flagged `hidden`, never removed, so a merge can't bring them back. Bluesky's `getFeed` leaves such posts out without a word, so posts stored before the mute are found by asking `getProfiles` about their authors (`getHiddenAuthors`, answers kept for 10 minutes): before every digest, which waits if that fails, and when a topic is expanded or shows more.
  - A check that finds nothing new must queue no upload: `topicRemote.js`'s `comparable` leaves out what changes all the time (likes, author profiles, `lastCheckedAt`, `searchedAt`).
  - `clearedAt` is when a topic was last stopped: a merge discards copies watched at or before it, so an old copy can't come back after a rewatch.
  - With a login there is never a fallback to the public API, which would let muted or blocked accounts through. A failing login skips the round.
  - Searches (`topicSearch.js`; `topicSearch`, on by default, and `topicReplies`, off, each works without the other) use `app.bsky.feed.searchPostsV2` with filters only, never words: quotes of the listed posts (`embeddedAtUris`), links that listed posts by 3 accounts share (`urls`) and replies in up to 5 threads that grew (`threadRootUri`, which needs a thread's first post). `tests/e2e-fake/topic-search.spec.ts` covers them. Keep these:
    - They come last in a round, after the watched topics, their alerts and the reads for tags, so none of those wait for them. What they find comes in over minutes, so digests are at least 9 minutes apart, by the latest `lastAlertAt` of any watched topic (`_topicsToAlert`). A digest held back comes with the minute catch-up. This never changes which topics a round reads first (`getDueIds`). They give way to `checkNow` and to topics to be read for tags by then, and stop once the next round is due. The topics searched longest ago go first, and ended ones aren't searched. The settings are read as stored before each request, and a late answer is ignored once its setting is off or the topic is stopped.
    - A found post has `via` (`quote`, `link` or `reply`), which gives it its label; a listed one has none. A listed copy wins in a check and in a merge, so the label goes once Bluesky lists the post; seen, reported and hidden stay. At 200 posts the order of dropping is hidden ones, those seen over a day ago (no longer listed; not in ended topics, which keep theirs), found ones, then other listed ones. That day is measured against the record's own `lastCheckedAt` and `updatedAt`, never the clock, so that every device drops the same posts; the state of a dropped post moves to its `known` entry. Found posts count as new and toward a busy topic, but never keep a topic from ending or resume it, and give no signals for tags.
    - `searchedAt` is when the last complete search for quotes and links began. The next one reads pages back to 10 minutes before it (posts can be indexed late), at most 3. A search that reaches that limit, or the only page there is signed out, counts as complete, or a busy topic would read 3 pages every time. A change to it alone is not pushed.
    - Never send `since`: Bluesky refuses it with `urls` or `embeddedAtUris`. After an `InvalidRequest` or a 403 nothing is searched until the page is loaded again, so one bad value would stop all searching.
    - Links are sent as full addresses, as the posts give them, not in the short form of `normalizeLink`: Bluesky tells `http` from `https` and refuses an address without either. The values of a request are cut to 6,500 encoded characters, since a much longer address is refused (414).
    - With the login, searches go to the account's server with the `atproto-proxy` header for Bluesky's appview. Don't count on Bluesky leaving out posts by muted and blocked accounts there, as `getFeed` does: the script's own filter, by the author's `viewer`, has to. Without one they go to `api.bsky.app` (`public.api.bsky.app` refuses them), where a second page is refused.
  - Tags (which trending topics a post is in, and why; badges are off by default, `topicBadges`): `TagService.js` (`tagsFor`, `learn`, `counts`; dispatches `TAGS_CHANGED_EVENT`) collects what each read feed lists, `topicCollection.js` has the pure rules for the collection (merging, 500 posts a topic, 7 days, and past 20,000 posts in all whole topics that left the list are dropped), `CollectionStore.js` keeps it in IndexedDB (database `bsky-nav-topics` in bsky.app's own storage, one record per topic, a `BroadcastChannel` of that name tells other tabs), `topicSignals.js` is the pure matching (`listed`, `thread`, `quote`, `link`, `continues`; link normalization), and `PostFacts.js` looks up what posts refer to, 25 at a time, with the login or, without an app password, from the public API (`publicApi.js`, shared with `topicFeed.js`). `topicBadge.js` and `topicMenu.js` are the badge and its menu (`#`); `ItemHandler` decides which posts get one. The count line in Trending now is filled in by `WatchedTab._renderTaggedLine`, apart from the lists' markup, so it never redraws them. `tests/e2e-fake/topic-tags.spec.ts` covers all of it. Keep these:
    - Collecting is apart from badges: `isCollecting()` is true while badges are on or a topic is muted, `areBadgesOn()` only for badges; both need `trendingTopics`. With nothing muted and badges off (or `trendingTopics` off) nothing runs: no feed reads for tags, no post or handle lookups, no badges, no IndexedDB access. With badges off and a mute, only muted topics are read for tags; watched ones are also collected and indexed (from reads that happen anyway), so that their posts aren't muted. Another tab may have changed the setting, so it is read as stored. Turning `topicBadges` off deletes the collected posts except those of muted and, if anything is muted, watched topics; unmuting the last topic with badges off deletes them all; turning `trendingTopics` off deletes nothing. Muted topics are exempt from the collection's age and size limits. If the database fails at that moment the deletion isn't retried: the posts stay until badges are next on, when the usual pruning removes the topics that are too old.
    - A feed's `facts` cover every post read, and are only for matching, never shown. With a login, Bluesky's `getFeed` itself leaves out posts by muted and blocked accounts, so `facts` never include those; the client's own filter for the posts it shows is a safeguard. Without a login nothing tells whose posts are muted.
    - A shared link or quoted post stands for a topic only once listed posts by 3 different accounts share it. Only listed posts give signals; a post tagged by one doesn't.
    - Removals from the collection missed while the database is slow are dropped, not retried: another tab may have saved the topic anew. The next prune removes it if it is still too old.
    - Watched topics are read, and their alerts run (`onWatchedDone`), before any read for tags, which also gives way to `checkNow`. Turning badges on, or loading a page with them on, reads the topics that are due at once (`readTagsNow`) without moving the next round; without that, a reload during the first read would leave the rest for up to 10 minutes.
    - A badge has its own line at the top of the post, above "Reposted by" and the author (`badgePlaceAbove`), and a press on it never reaches the post. The line is a `span`: the script puts a post's counter (`.item-banner`) in its first `div`.
  - Muting (`topicMutes.js`: the records, limit of 20, merging, and the end after 7 days without new posts (`noteMuteRead`); `muteTopic.js`: mute and unmute as the reader asks, used by `M`, the topic menu and the Watched tab, with `READER_MUTES_EVENT`; `muteToast.js`: the message with Undo; `muteCounts.js`: posts muted per topic since the page loaded; `feedMutes.js`: which loaded posts are muted; `topicMuteRemote.js`: the `RecordStore` adapter). `TopicService` has `mute`, `unmute`, `isMuted` and `getMutes`; watching and muting a topic exclude each other (`_keepApart` after a sync). `tagService.muteInfoFor` gives a post's muted tags and whether it is also in a watched topic, which exempts it and its group. `tests/e2e-fake/topic-muting*.spec.ts` covers it. Keep these:
    - One place decides: `decideMutes`, called through `FeedItemHandler.updateMutes`. One function answers: `isMutedNow(item)`, and everything that adds or removes `.filtered` must ask it.
    - A new match on the screen, above it or selected waits. `settle: true` lets it go, and is only for a moment the reader caused (a sort, filter, hide-read, `,` or load of newer posts) or a fresh feed before the first input. Automatic moments (new tags, redraws, loading more, watch or setting changes) never pass it. After the reader's own mute, `settleTopicIds` does the same for that topic's posts.
    - A post's mute is remembered by `actor/rkey` (`muteIdOf`), not by URI, which can become known only later.
- `src/buttonKeys.js` - Keeps Enter and Space on the script's buttons (`guardButtonKeys`) from the shortcut handlers, and ignores a held key's repeats after it has done its work (`ignoreHeldKey`; `popupMenu.js` uses it for keys that use or close a menu)
- `src/popupMenu.js` - The behavior shared by the watch menu (`src/watch/watchMenu.js`) and the topic menu (`src/topics/topicMenu.js`): position against an anchor, keys, focus, what closes it, and keeping keys from the page. An item can hold a slider. Their focus must not reach `onFocus` in `main.js`, which takes an input for a text field and turns the page's handler off. Each menu module has only its items and state
- `src/watch/RecordStore.js`, `recordQueries.js`, `pollerTools.js` - Shared by watched threads, watched topics and muted topics: GM storage plus one remote table with merge-on-write (`WatchStore` and the topic store supply adapters), the SurrealQL for a table with one record per id (upserts go out in requests of at most 10 records and 500,000 bytes), and the pollers' timer and visibility helpers
- `src/sidecarDrill.js` - What the replies sidecar lists (pure): a level's direct replies, and at the top level (`getThreadReplies`) also other accounts' replies to the posts the author continued the thread with, each with the post it answers ("to post N"). `ItemHandler.completeAuthorThread` first loads the rest of a thread longer than one `getPostThread` answer
- `src/sidecarActions.js` - The reply/repost/like buttons in those templates' footers, handled by one window capture listener. The repost button (`aria-haspopup="menu"`, state in `data-on`) opens a small menu anchored to it (`openSidecarRepostMenu`; `p` on a focused sidecar reply or unrolled post opens it too): Repost / Undo repost (the toggle) and Quote post; while it is open it takes every key (arrows or j/k, Enter/Space, Escape/Tab) before the script and bsky.app see them. Like and repost toggle optimistically, reverting with a toast on failure; without a working API login the like button is display-only (`aria-disabled`) and the menu's Repost item is disabled with the reason (Quote post still works). When bsky.app shows the same post on the page (an item of the active handler, matched by post id via `ItemHandler.nativePostForUri`; on a page without a handler, such as Notifications, found by its like button with `nativeCopyOf`), they press bsky.app's own like button or repost menu item so its copy stays right; otherwise (or when the two copies disagree and the server says bsky.app's is stale) they go through the API (`createLike`/`deleteLike`/`createRepost`/`deleteRepost` in `src/api.js`), which first asks for the post, so that no second record is made. Clicks on bsky.app's like button and repost menu item are mirrored onto footers of the same post. Reply and Quote post call `ItemHandler.openComposerForRenderedPost` (as `r` on a focused sidecar reply), or `composeOnPostPage` without a handler: open the post's page with a `PENDING_REPLY_KEY` / `PENDING_QUOTE_KEY` sessionStorage entry that `PostItemHandler.consumePendingComposer` turns into bsky.app's reply or quote dialog. The handler hands itself to the module with `setSidecarActionsHost` on activate
- `doc/remote_state.md` - Remote state sync setup
- `src/loadMoreSentinels.js` - Which of bsky.app's load-more sentinels U (`loadOlderItems`) and the footer observer trigger. `main.js` proxies `IntersectionObserver` at startup and records every sentinel-like element bsky.app observes (empty divs other than list rows, `feedLoadMore`/loader test ids) with its observer's callback. Every bsky.app List has a tail sentinel, and hidden lists stay mounted (a profile's other pager tabs, the home feed behind a profile) and remount their tail when their height changes, so the most recently observed one is often a hidden list's. `pickLoadMoreTarget` takes the nearest rendered sentinel after the feed's last post (`ItemHandler.lastItemInDocument`), else the most recent rendered one. Showing another profile tab adds no posts, so `ProfileItemHandler` reloads its items on a pager tab click (`onFeedChange`); otherwise they'd stay the hidden tab's
- `src/bskyFeatureOverride.js` - Turns off bsky.app's virtualized feed list (GrowthBook feature `web_list:virtualization:enable`, on for its beta channel, Settings > Beta features), which renders only the rows near the viewport (the rest are `hidden="until-found"` placeholders or spacers) and so breaks hiding, moving to and loading posts. A page function injected at document-start from `main.js` (before `injectPageHook`) rewrites the page's `<script id="bsky-app-config">` bootstrap, GrowthBook's localStorage cache and `events.bsky.app/gb/` responses (through a `fetch` wrapper and `Response.prototype.json`/`text`, since GrowthBook keeps the `fetch` it saw at startup): the feature's `defaultValue` and every rule's `force` become false (the rules stay, so bsky.app's Beta features screen still lists it); the other beta features are untouched. `disableFeaturesInJson` is the pure rewrite (unit-tested); a missing or renamed feature is a no-op. Skipped when `allowBskyListVirtualization` (Advanced settings) is on, read with `GM_getValue` at document-start, so the setting applies after a reload. A script manager may run the script after bsky.app has read its config (seen on Android); `window.__bskyNavFeatureOverride.inTime` says whether it ran while the page was still loading. If placeholders show up anyway, `FeedItemHandler.warnIfVirtualizedList` reloads the page once per session (only when the override ran late, within a minute of loading), then warns in the console once per page load and with a toast once per session. The fake harness's `lateInjection` option (`'first-load'`, `'always'`) runs the script only after bsky.app renders a feed item. bsky.app's source map is public (the `sourceMappingURL` at the end of its `/static/_expo/static/js/web/index-<hash>.js` bundle; its `sourcesContent` has the TypeScript sources), which is the place to read how it loads features (`src/analytics/features`) and how its list virtualizes (`src/view/com/util/List.web.tsx`, `useListVirtualizer.web.ts`)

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
Remote sync (SurrealDB, `src/StateManager.js`) stores five things:
- `state:current` - the whole state minus `filter`, `seen`/`seenRemoved` and non-serializable
  objects. Last-writer-wins by `lastUpdated`: on load the newer copy is used, keeping only the
  local `filter` (device/session-only). `timeouts`, `rulesConfig`, `focusedPostId` etc. sync.
  Writes are conditional (`WHERE lastUpdated <= ours`) so they never clobber a newer copy.
- `seen:<postId>` records - merged per post. Marking a post unread records a tombstone
  (`state.seenRemoved` locally; `timestamp` unset + `removed` set remotely) so the newest
  read/unread mark wins across devices. `state.seen` only ever holds read posts.
- `watch:<postId>` records - watched threads (`src/watch/WatchStore.js`, `watchRemote.js`),
  merged per post with `mergeWatch` (optional `reposts`/`quotes` sub-records merge the same way; `kinds` go to the copy with the later `kindsUpdatedAt`, a copy without them never wins, and what the winning kinds turn off is dropped). Stopping a watch leaves a tombstone (`removedAt` set);
  remote tombstones are deleted after 30 days. Local saves re-read and merge the GM value
  (`bluesky_navigator_watches`) so tabs don't clobber each other; remote pushes are
  read-merge-write, debounced 5 s, and skipped for the session if the initial sync fails.
- `topicwatch:<topicId>` records - watched trending topics (`src/topics/topicRemote.js`, merged
  per topic with `mergeTopicWatch`; seen, reported and hidden on either side win). Same
  tombstones and push rules as `watch`; a change to `lastCheckedAt` or `searchedAt` alone is not pushed. Local
  copy in `bluesky_navigator_topic_watches`.
- `topicmute:<topicId>` records - muted topics (`src/topics/topicMuteRemote.js`, merged per topic
  with `mergeMute`). Same tombstones and push rules as `watch`; only the day of `lastActiveAt`
  counts as a change. Local copy in `bluesky_navigator_topic_mutes`. Not synced while Trending topics is
  off, but once when it is turned on; old tombstones are deleted only if the select returned some.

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

4. **What a post is**: bsky.app's links look like its posts. `FEED_ITEM_SELECTOR` takes only those in `main[role="main"]`, or the feeds in its right column would be filtered, counted and grouped into threads.

5. **Event cleanup**: Always clean up intervals/listeners in `deactivate()`:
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
npm run test:unit                      # tests/unit and tools/fake-bluesky/test (required in CI too)
npm run test:fake                      # Chromium, tests/e2e-fake (the required CI check, job `test`)
npm run test:fake-firefox              # Same specs in Firefox (required in CI too)
npm run test:fake-beta                 # Chromium with bsky.app's beta channel on (advisory in CI)
npm run test:fake -- --grep "name"     # Single test
npm run test:real                      # Real-account smoke tests, CI only (see below)
```

`npm test` is `test:fake`. The fake projects build the script once (`tests/fake-setup.mjs`) and
need no `tests/.env`. bsky.app's own page and bundles still load live from bsky.app, which answers 429
when asked too often: don't run the Chromium and Firefox projects at the same time.

**Real smoke tests (`tests/e2e/`, `test:real`)** run in Firefox + Tampermonkey against bsky.app with
the test account in `tests/.env` (`BSKY_IDENTIFIER`, `BSKY_APP_PASSWORD`). They run only in CI
(`.github/workflows/test-real.yml`: nightly, on pushes to main, or by hand), never as a PR check.
Do not run them locally. Never upload their Playwright output (traces can contain login values) and
never turn `--trace` on for them.

**CI:** `.github/workflows/test.yml` ("Playwright Tests") runs `unit`, and `fake-chromium`,
`fake-firefox` and `test-beta`, on PRs and pushes to main, the last three each split into four parallel parts with
`--shard`. The required check `test` passes only if `unit` and all parts of `fake-chromium` and
`fake-firefox` pass. `test-beta` is advisory (its test step is `continue-on-error`).

**bsky.app's beta channel:** the `betaChannel` fixture option (default on when
`FAKE_BETA_CHANNEL=1`, which `test:fake-beta` sets) makes demo.test a beta user: its preferences say
`isBetaUser`, the page's localStorage has bsky.app's cached copy, and GrowthBook (`/gb/`) answers
with the beta features (`BETA_CHANNEL_FEATURES` in `tests/fixtures/fake.ts`) shaped like the real
payload. `tests/e2e-fake/beta-channel.spec.ts` covers the override and the warning.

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

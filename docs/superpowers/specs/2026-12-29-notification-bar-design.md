# Notification bar

Status: approved. Date: 2026-12-29.

## Intent

Notifications appear as toasts that fade after a few seconds, and "5 new replies" never says which
replies. The user wants them kept in the bottom status bar until dealt with, with each post listed,
and still there after a reload. The model for the interaction is a one-line
summary bar that expands into a list.

## Goals

- See and read each post behind a message like "5 new replies" without leaving the feed.
- Lose nothing to a timeout, a reload, or opening a thread and reading only part of it.
- One status bar on every page.

## Non-goals

- Managing watches from the bar. The Watched tab stays the place for that.
- Desktop notifications.
- Bell (subscribed-post) notifications. The script ignores them today.
- Syncing which likes, follows and other Bluesky notifications were cleared.
- Moving one-off messages (screenshots, sync, mute Undo) into the bar.

## Anti-goals

- The bar and the Watched tab showing different unread replies.
- Rows moving under the reader while the panel is open.
- Feed posts resizing or scrolling when the panel opens.
- Losing anything only the current bar offers: post counts, the date range, the muted-topics
  toggle, the feed map and the settings gear (on mobile, the only way into settings).

## Approaches

The user picked 1.

1. **Read the lists that already exist.** Watches and topics already save their posts; Bluesky
   notifications are fetched again. Nothing is copied, so nothing can disagree. Cost: three sources
   to merge, and very old Bluesky notifications are not fetched.
2. **A new inbox everything is copied into.** Simpler bar, but each reply is stored twice and must
   be kept in step across tabs and devices.

Saving each toast as it appears was dropped: toasts hold counts, not posts, and skip items when
many arrive at once.

## Decided by the user

- An item leaves when it is read or dismissed, not when its thread is opened.
- Toasts stay as a brief heads-up.
- Opening a row expands the post in place, with a way to go to its thread.
- Build on the existing lists.
- The top "Mark all" also clears Bluesky's own unread badge; nothing else in the bar does.

The user also saw the behavior below as proposals and raised no objection. Items marked **(call)**
were added while writing this and need checking.

## Behavior

### The bar

```
│ ▾ 8 new                                 12/80 · 3 new   ⚙ │
├───────────────────────────────────────────────────────────┤
│ Thread by @alice · 5 new replies            [mark all] ×  │
│   ● @bob    "I don't think that's what the…"     2m    ×  │
│   ● @carol  "Source?"                            5m    ×  │
│ Topic: Fed rates · 12 new posts                      ▸ ×  │
│ @dan and 2 others liked your post                      ×  │
├───────────────────────────────────────────────────────────┤
│ ▴ 8 new · @bob: "I don't think that's…"  12/80 · 3 new  ⚙ │  collapsed
```

The diagram shows both states; only one summary row is on screen at a time.

- Collapsed: the number of new items and the newest one. With nothing new, that side is blank on
  Home and shows the page name elsewhere. Opening it then says there is nothing new.
- A topic counts as one item however many posts it has. **(call)**
- Right side: post counts, muted-topics toggle, gear. The date range moves to hover text.
- Clicking the summary or pressing `b` opens the panel upward over the page, up to about 40% of the
  window height, then it scrolls. It never pushes the page. Controls inside the bar don't toggle it.
- Whether it was open is remembered per tab, across reloads. A reload doesn't move focus into it.
  **(call)**
- The feed map, where it is set to show in the bottom bar, stays a strip along the top of the bar as
  now. **(call)**
- Mobile: same bar, above Bluesky's tabs, showing the count and the gear. The post counts, date
  range and muted-topics toggle move to a row in the panel. **(call)** The panel may use more of the
  screen.

### Rows

- Groups: one per watched thread, one per topic, and groups of Bluesky notifications. Groups with
  unread items come first, newest first. Order is set when the panel opens; while it is open, new
  items are added without moving the current row. **(call)**
- A thread group lists its replies, quotes and reposts, 10 at first with "Show more". Topics start
  collapsed. **(call)**
- Moving to a post row expands it: full text, media, and reply, like and open buttons. That marks
  it read. The post is fetched then, with the saved snippet shown meanwhile. If it can't be loaded,
  the snippet and the open button remain, and it says so. **(call)**
- Opening the panel selects the first group heading, so nothing is marked read just by opening.
  **(call)**
- A read row stays, dimmed, for 24 hours. Topic posts stay dimmed only until the panel closes, as
  the Watched tab already keeps them for a day. **(call)**
- `×` removes a post or a whole group. It also leaves the Watched tab's new items and the counts,
  but the post isn't marked read in feeds, so hide-read doesn't hide it. **(call)**
- "Mark all" does the same as `×` for every row in a group, or for everything when used at the top.
  Both offer Undo for 10 seconds. **(call)**

### Keys

While the panel has focus: `j`/`k` or arrows move between rows, `Enter` opens the thread at that
post (or expands a topic), `x` removes the row, `Escape` closes the panel and returns to the post
selected before. The feed must not react to any of these. With focus on the page, every shortcut
works as before, including `x` for toasts.

### Toasts

As now, with the same settings. Differences:

- `x`, `X` and the toast's `×` only hide toasts. They no longer tell Bluesky that notifications
  were seen.
- Clicking a watch toast no longer marks the whole thread seen.
- A toast isn't shown again after a reload or in another tab, whether it was dismissed or timed out.
  The item is in the bar. **(call)**
- Turning toasts off doesn't stop the bar: Bluesky notifications are still checked.

### What marks things read

| Item                                        | Leaves when                                                                                                   |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Reply or quote in a watched thread          | The script marks that post read anywhere, or it is dismissed                                                  |
| Repost of a watched post                    | The watched post's page is opened **(call)**, or it is dismissed                                              |
| Topic posts                                 | Read in the bar or shown in the Watched tab (as now), or dismissed                                            |
| Reply, mention or quote of the user's posts | The script marks that post read, or it is dismissed                                                           |
| Like, follow, repost of the user's posts    | Clicked, dismissed, or Bluesky's own list on the Notifications page is shown (not the Watched tab) **(call)** |
| New trending topics line                    | The trending list is opened, it is dismissed, or 24 hours pass **(call)**                                     |

The top "Mark all" also marks Bluesky's notifications as seen, which clears Bluesky's own badge on
every device. Nothing else in the bar does. It is sent once the 10 seconds for Undo have passed, up to
the time of the newest Bluesky notification fetched when it was used, so later ones stay unread.

- Selecting a post that is in the bar and moving on counts as reading it on thread pages too, even
  with "Save post state" off. That setting is off by default and otherwise stops thread pages
  marking posts read. **(call)**
- Marking a post unread (`.`) makes its row unread again while the row still exists. **(call)**
- A reply already read before the script finds it isn't reported. **(call)**
- With this change, someone who opens a thread and only scrolls, without selecting posts, leaves its
  replies unread. "Mark all" on the group covers that. **(call)**
- Replies read in Bluesky's own app stay in the bar, as Bluesky records only "seen up to this
  time". **(call)**

## How it is built

### Part 1: seen per reply

- Entries in a watch's `unseen` (replies and quotes) gain optional `readAt` and `unreadAt`. The newest
  mark wins, counting the script's read state (`state.seen`) as a read mark at its own time. An
  entry with no marks is unread. Dismissing removes the entry.
- Merges keep the latest of each mark. The existing rule that a known item missing from one copy's
  `unseen` was seen there already makes dismissals sync. Records without these marks stay valid, and
  older versions of the script must still be able to read new records.
- Read entries are hidden 24 hours after they were read, and removed 7 days after, so that a later
  unread mark from another device isn't taken for a dismissal.
- Every count uses the same definition of unread: Watched tab, nav badge, bells, and the rule that
  keeps a read post visible while its watch has new activity.
- Opening a thread, a watch toast or a Watched tab link clears no replies. The Watched tab's "Mark
  seen" still clears the thread.
- "New" marks and `]`/`[` on the thread page follow the unread entries. `seenBatch` is no longer
  written, but live ones from other devices are honored until they expire.

### Part 2: the bar

- One bar replaces `#statusBar` and `#bsky-navigator-global-statusbar`. The test fixtures wait for
  the second id, so keep it.
- Bluesky's page changes remove both bars today, so the panel's state must live outside them.
- Fit-to-screen and viewport checks use the collapsed height only.
- The panel shows watched threads, topics that have been reported, and one line for new trending
  topics when topic alerts are on. Reporting must work with toasts off, and still happen in only one
  tab.
- Existing records cover threads and topics. Dismissing a topic post sets its `seenAt`. The trending
  line needs a small new saved list (name, link, time) written when the alert is taken, since the
  current records drop the names then.
- "Mark all" can't be undone once saved, since "seen" wins every merge. Hide the rows at once and
  save when the 10 seconds end, or when the page is left. Counts in that tab leave out the hidden rows
  meanwhile, so the bar and the Watched tab agree.
- Other tabs catch up when they become visible, as watches do now.
- Accessibility: a real button with `aria-expanded`, a labeled panel, and a polite announcement of
  the new count, not of every item.
- Text and links from Bluesky or sync are escaped and checked as in the Watched tab.

### Part 3: Bluesky notifications

- On load, fetch up to 100 notifications from the last 7 days, then poll every 30 seconds as now.
- Save, in this browser only: a starting point (Bluesky's seen time on first run, so the bar
  doesn't fill with old items), the ids cleared since, and the ids already shown as toasts. Ids older
  than 7 days are dropped.
- Likes, follows and reposts show when newer than Bluesky's seen time and not cleared. Replies,
  mentions and quotes show when newer than the starting point, not cleared and not read.
- Likes and reposts group by post, follows group together.
- A reply or quote that is also in a watched thread shows once, under the thread.
- Opening the Notifications page clears likes, follows and reposts.
- Without an app password this part is absent and the rest works.

Each part ships as its own pull request.

## Testing

Unit tests for the merge, unread, expiry and grouping rules, including records from older versions.
Browser tests against the fake server in Chromium and Firefox: a reload keeps unread items; reading
one of five leaves four; keys don't reach the feed; opening the panel doesn't resize or scroll the
feed; Undo; no repeated toasts after a reload; two tabs; mobile width; the gear on every page. Nothing runs against live Bluesky.

## Left to the builder

File layout, markup, exact sizes and styling within the existing theme, how full posts are drawn
(reuse the sidecar's post templates if practical), and wording.

# Bluesky notifications in What's new (part 3)

Updates "Part 3" of `2026-12-29-notification-bar-design.md` for what the list has become since:
conversations, collapsing, buttons in the bar, the hovered post, trending rows. What that design
decided stands unless changed here. "(call)" marks choices made while writing this, to check.

## Behavior

```
▾ ♥ 3 likes   Your post's first words                        Mark all
    @dan  @erin  @finn                                   2m         ×
▾ ↩ 2 replies and mentions                                   Mark all
  ● @gita  "Have you tried the other one?"               5m      🔔 ×
  ● @hugo  mentioned you: "ask @you about this"          9m      🔔 ×
▾ + 2 new followers   @ines · @jo                            Mark all
```

- **Groups:** likes and reposts of one post together, one group per post; new followers in one
  group; replies, mentions and quotes in one group. The bar's buttons show them as they do threads. **(call)**
- **Likes and reposts:** the heading leads to your post, and resting the mouse on it shows that post.
  They start collapsed, as names only. Expanded, each person is a row that leads to their profile.
  **(call)**
- **Counting:** each reply, mention or quote counts, as in threads. A group of likes and reposts, and
  the followers, count once each, or popular posts would fill the count. **(call)**
- **Replies, mentions and quotes** are post rows: reading, `l`, `p`, `w`, the bell and the hovered
  post work as they do in threads. One that a watched thread lists shows only there.
- **Leaves when:** as the table in the earlier design says. Likes, reposts and followers also go once
  Bluesky counts them as seen, so also after its Notifications page was opened on another device.
- **First run:** starts from what Bluesky counts as unseen, at most 7 days back.
- **`×` and "Mark all"** work as for threads, with Undo for "Mark all". Only the "Mark all" at the top
  also marks everything seen on Bluesky, once Undo has ended.
- **Toasts** no longer tell Bluesky anything: today `x`, `X`, their × and a click on one mark
  notifications seen there. One already shown isn't shown again after a reload or in another tab.
- **Settings**, both on by default **(call)**: "Replies, mentions and quotes in What's new" and
  "Likes, reposts and follows in What's new". Independent of toasts.
- Without an app password none of this shows, and the rest works.

## Data

- One entry in this browser's storage per account: the notifications of the last 7 days (at most 200,
  only what the rows show), Bluesky's seen time, the starting point, and the ids cleared, read and
  shown as toasts. Nothing is synced between devices. Older ids are dropped.
- All tabs share it: a tab asks Bluesky only if no tab has for 30 seconds, and hidden tabs don't. **(call)**
- The posts that were liked are fetched together, up to 25 a call, and once each.

## A wider bar on desktop

Asked for with this part: "widen the bottom status bar on desktop. it should expand to the right,
reserving space so the sidecar doesn't occlude it, but not to the left where the sidebar is".

```
          ┌ feed ──────────────┐  ┌ sidecar ─────────────┐
 left nav │                    │  │                      │
          │                    │  └──────────────────────┘
          ├ What's new ────────┴─────────────────────────────┐
          │ 🧵 @alice  5 new replies  The thread's first words │
          ├──────────────────────────────────────────────────┤
          │ ▾ 7 new  [buttons in all the room there is]                ⚙ │
```

- Above 800px the bar starts at the feed's left edge, as now, and ends at the window's right edge.
  Narrower windows and Messages stay as they are.
- The sidecar, beside the feed or over it, always ends 8px above the bar, on every page and as the
  bar gets higher or lower. So do its replies: the last one can be scrolled into full view.
- The What's new list is as wide as the bar (the user's choice), so its rows show more of each post.
  While it is open the sidecar ends above it, and gets its height back as it closes. The hovered post
  keeps a width that is good to read.
- The buttons and the feed map use the added room; the counts and the gear are at the right end.
- What Bluesky shows in its right column can scroll clear of the bar. Toasts at the bottom right stay
  above it, as they do now.

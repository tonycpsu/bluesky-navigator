# A bell on every reply

In a watched thread each reply gets a bell that turns the news from its own branch off and on.
Extends `2026-11-27-watch-threads-design.md` and `2026-12-29-notification-bar-design.md`.
"(call)" marks choices made while writing this.

## Why

A watch covers every reply below a post, at any depth, and is all or nothing. One side argument can
bury the rest. The bells on replies start a watch of their own and don't show that the thread is
covered already; the replies the script draws have none.

## Behavior

A reply is **covered** when a post above it is watched. For a covered reply:

- **On** (filled bell) or **off** (crossed-out bell), as its own setting says, else the nearest one
  above it, else on. A click flips it. The label says it: "Watching replies to this. Click to turn
  them off" / "Replies to this are off. Click to turn them on".
- Off: new replies below it, at any depth, aren't reported: no toast, count or row. The reply itself
  and the rest of the thread are as before.
- Turning one off takes the unread replies below it out of What's new, the counts and the badge,
  and shows "Turned off replies to @name" with Undo for 10 seconds.
- They are hidden, not removed: turned on again, by Undo or later, those listed at the time are back.
  Replies that a check found while it was off are never reported. One that no check has found by the
  time the branch is on again is reported as any other: reporting one too many beats losing one.
  **(call)**
- Undo leaves everything as it was before: the reply has the setting it had, or none, and a watch of
  its own that was ended is back with its unread items. **(call)**
- With a watch of its own as well, turning it off ends that watch too. On again by the bell is only the setting.
  **(call)**
- A right-click, long press or `Alt+w` still opens the menu of the reply's own watch. **(call)**

For a reply that isn't covered the bell does what it does now: it watches the reply. So does the bell
of a watched post itself.

`w` does the same as the bell on the focused post, also in the What's new list, where it acts on the
row's reply. On a thread's heading there it stops watching the thread, and shows "Stopped
watching @name's thread" with Undo for 10 seconds, which brings the watch back as it was. It is stopped
at once, so it stays so if the tab is closed. On a topic's heading it does nothing. **(call)**

In What's new the row stays where it is as rows above it go: the list gets lower, and higher again when
they are back.

**Where.** Wherever the script draws a post: the replies sidecar, unrolled threads, the post window,
the post opened in What's new and the one shown for the mouse. On What's new's reply rows, before the
`×`. And on Bluesky's own posts, which have a bell already.

Whether a reply is covered is known from the threads this tab has loaded. On a page that shows a
reply without its thread, such as a feed, an unknown one counts as not covered. A thread page looks
it up. **(call)**

## Data

- `WatchRecord.branches`, optional: `{[rkey]: {on: boolean|null, at: ISO time}}`; null: none of its
  own, left by Undo. In a merge the later `at` wins for each key, and settings from before the merged
  `watchedAt` are dropped. At most 200, the latest kept. A stopped or renewed watch has none.
- `WatchRecord.skipped`, optional: `{uri, indexedAt}[]`, the replies found while their branch was off.
  They aren't in `known`: a copy that knows a reply without listing it has dismissed it. For each reply
  a merge takes the latest state any copy has: new, skipped, listed, dismissed. A check reports a
  skipped reply only if its branch was turned on before the reply came, so one skipped by a device that
  hadn't heard. At most 500; the oldest are known for good after that.
- Undo of a stop gives the watch a `watchedAt` after the stop, and its settings that time too unless
  they are later: a stop wins over every watch that began before it.
- `path` on the entries of `unseen`: the rkeys of the replies above it, from the top, without the
  watched post. Entries stored before get theirs at the next check, which also corrects one that
  differs. Until then the tab goes by the threads it has loaded. One with a gap is never stored. In a
  merge the longer one wins.
- Copies without these fields never win: other devices may run an older version.

## A bell on the headings

Asked for once it was built: in What's new the heading of a thread or topic has a bell before "Mark
all", which stops watching it, with Undo for 10 seconds. `w` does the same on both. A right-click or
long press on a thread's bell opens its watch menu, as `W` does. The heading's own text says how many
are new, so its bell has no count.

# How deep a watch goes

Extends `2026-11-27-watch-threads-design.md` and `2026-12-30-reply-bells-design.md`. "(call)" marks
choices made while writing this.

## Behavior

- A watch has a **depth**, 1 to 3: how many levels of replies below the watched post it reports. 1,
  the default for new watches, is replies to the post itself only.
- Posts with which the author continues the watched post as a thread of their own count as the
  watched post: replies to any of them are at level 1, and so are those posts. **(call)**
- Watches from before have no depth and go on reporting every level, until it is set. **(call)**
- Depth is about replies only, not reposts and quotes.
- New watches also report quotes, not reposts: **Watch quotes by default** is on by default. Settings
  saved with it off keep that, watches with their own kinds don't change, and one that begins to report
  quotes notes those already there silently. _(Asked for while this was built.)_
- Making it less hides listed replies that are too deep, and making it more brings them back.
  Replies that came while they were too deep aren't reported later, as with a bell that is off.
- **Reply bells:** a reply is covered only if replies to it are within the depth. Those that aren't
  have the plain bell, which watches that reply on its own, with depth 1. So with depth 1 every
  reply has a plain bell. **(call)**

## Keys and the watch menu

- `W` opens the watch menu of the focused post, as `Alt+w` did: on feeds, thread pages, sidecar
  replies, unrolled posts and in What's new, there also on a thread's heading. A right-click or long
  press on a bell opens it too, as before. Opening it on an unwatched post watches it, as before.
- `Alt+w` (Option+w) opens the Watched tab, as `W` did, from the same places, and from What's new.
- The menu has a slider below **Replies**: "Depth", 1 to 3, with what it means beside it: "Direct
  replies", "2 levels", "3 levels". For a watch without a depth it is at 3 and says "All levels",
  until it is moved. Off and unreachable while Replies is off.
- Up and down go to the slider as to the other items; left and right change it, also `h` and `l`.
  Every change is saved at once, as the checkboxes are.
- Each watch in the Watched tab has the same choice beside its checkboxes, as a select. **(call)**

## Data

- `WatchRecord.depth` (1 to 3) and `depthAt`, both optional: the later `depthAt` wins a merge, and a
  copy without them never does. One from before the merged `watchedAt` is dropped, as with branches: it
  is of a watch stopped before.
- Entries of `unseen` gain `level`, with `path` and `to`: the levels below the watched post, as
  counted above. An entry without it is shown until a check adds it.
- Replies found too deep go to `skipped`, as those of a branch that is off, and by the same rule: one
  that came after the depth was made more, but was found by a device that hadn't heard, is reported.

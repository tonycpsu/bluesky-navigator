# Threaded replies in What's new

Extends `2026-12-29-notification-bar-design.md` and `2026-12-30-reply-bells-design.md`. "(call)" marks
choices made while writing this.

## Why

A watched thread's new replies are a flat list, newest first. It doesn't show what answers what, nor
which rows a reply's bell will turn off.

## Behavior

```
🧵 @alice · 5 new replies   The thread's first words
  ● @bob    "Source?"                       12m  🔔 ×
    ● @carol  "Here, page 4"                 8m  🔔 ×
      ● @bob    "Thanks, that's it"          2m  🔔 ×
  ● @dan    "Actually…"                      9m  🔕 ×
  ↳ to @erin
    ● @fay    "Same here"                    5m  🔔 ×
```

- A listed reply is below the nearest reply above it in the thread that is listed too, one level
  further in. Replies to the same post are oldest first, so that a conversation reads downward.
- Conversations (what is below one reply at the first level) come with the newest reply first. While
  the list is open they keep their places, and a new conversation goes last, as groups do. **(call)**
- A reply that comes while the list is open goes to its place in its conversation. The row the reader
  is on doesn't move on the screen.
- If the post it answers isn't listed, a line above the row says who that is: "↳ to @erin". Not for
  answers to the watched post itself, and only if the name is known. The line is no row: keys pass
  it, and it goes with its reply. A screen reader hears it as part of the row's name. **(call)**
- Indentation stops at 4 levels, at 2 on narrow screens; deeper replies stay at the last. The open
  post is indented as its row.
- Quotes and reposts follow the replies, flat, newest first. Topics stay as they are.
- Removing a reply leaves those below it, which move up to the next listed one above. "Show more"
  adds rows in this order.
- A thread's heading, and wherever its title shows, has "🧵 @alice" for "Thread by @alice". Screen
  readers still hear "Thread by @alice".

## Data

Entries of `unseen` gain `to`, optional: the handle of the author of the post they answer, or its DID
without a handle. Entries stored before get theirs at the next check, as with `path`; it is left out
for answers to the watched post. A copy without it never wins a merge.

## Collapsing

Asked for once the threads were in: keys as in a tree.

- `←` on a reply with listed replies below it collapses them. On a collapsed one, or one with nothing
  below, it goes to the listed reply above it, else to the thread's heading. On a heading it
  collapses the thread; on a collapsed heading it does nothing.
- `→` on a collapsed row or heading expands it. On an expanded one it goes to the first row below,
  which reads it, as `j` does. On a row with nothing below it does nothing.
- A topic's heading is the same: `→` lists its posts, `←` hides them, and on a post `←` goes to the
  heading.
- A collapsed row says what is hidden: "3 replies, 2 new", without the second part if all are read.
  Quotes and reposts are only hidden with the whole thread.
- `j`, `k` and "Show more" pass what is collapsed. Collapsing reads nothing and changes no count.
- What is pressed with the mouse stays under it, also if that leaves blank room, but for a list that
  has to get higher to show what opens. By key a whole
  thread or topic lets the list have the height it needs.
- With the row the reader is on hidden by a press of the mouse, the collapsed row gets the focus.
- The mouse: a small arrow before a row or heading that has something below. It turns as it opens.
  On narrow screens it is at least 40px high to tap. Screen readers hear "collapsed" or "expanded".
- All is expanded as the list opens, but for topics, and stays as the reader has it until the list
  closes. A new reply below a collapsed row stays hidden and is counted there. A click on a thread's
  button in the bar expands the thread.
- `Shift+←` and `Shift+→` go to the previous and next thread or topic, which `←` and `→` did. On a
  playing video that has the focus all four are the player's.

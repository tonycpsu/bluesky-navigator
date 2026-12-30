# Taskbar view of the notification bar

An option to show what is new as a row of buttons in the status bar, like the Windows 95 taskbar.
Extends `2026-12-29-notification-bar-design.md`. "(call)" marks choices made while writing this.

## Why

The bar says "49 new" and names only the newest item. Seeing which threads and topics have news
takes opening the list, and toasts that say so float over the page and go away.

## Goals

- See each thread and topic with news at a glance, and get to it in the list with a click.
- The summary stays the default, unchanged.

Only the display changes: the list, its keys, clearing and Undo stay as they are.

Not goals: clearing from a button; a list of only one thread or topic; a Windows look in colors or fonts; buttons for open pages; replacing the toasts' setting.

## Approaches

1. **One button per thread or topic, with its count (chosen).** A busy thread takes one button.
2. One button per reply or post. Closer to a toast each, but one busy thread fills the bar.

## Design

```
(↻) ▲ 49 new [🔔 youtu.be/Z…  3][🔔 Feeling so… 10][# Truce  4][+2]   2/6 (6 new) [⚙]
```

**Setting.** "Status bar news" (`barNews`), in the Notifications section: "Summary" (default) or
"Buttons". It applies on save, without a reload.

**Buttons**

- One for each group with unread items: a watched thread (bell), a topic (`#`), and the line for new
  trending topics. Likes and follows get theirs when they come to the bar (part 3).
- Text: the thread's snippet, without a leading "https://", "http://" or "www.", or "Thread by @name" without one; the topic's name; "4 new trending
  topics". Then the number of unread items, which is never cut off; the trending line has it in its
  text already. The tooltip and the name for screen readers say it in full: "Thread by @alice: 5 new
  replies".
- Newest first to begin with. A new one comes in at the left and the others keep their order, so
  none changes places as counts change, and the newest is never the one without room. **(call)**
- They share the room equally, 96 to 180px each. Those that don't fit are behind "+2", which opens
  the whole list. The page's counts, the load button and the gear keep their room. **(call)**
- Raised, in the script's own light and dark colors. While the list is open, the button of the thread
  or topic the reader is in looks pressed in. **(call)**
- A button goes once everything in its thread or topic is read or cleared.
- The button for the whole list stays at the left with its count, without the newest item's text.
- With nothing new there are no buttons, and the page's name shows as now.

**A click** opens the list as it is now, at that thread's or topic's heading; a topic's posts are
listed. Nothing is marked read by that. With the list open, a click goes to that heading, and a click
on the pressed one closes the list. "+2" opens the list at the first thread or topic without a
button. The trending button always opens the trending list, as its line does.

**Phones.** The same, with buttons 40px high. One or two fit beside the count.

**Looks.** Asked for once it was built: the setting's option is called "Buttons", and "Button style"
(`barButtonStyle`) gives their look. "Soft pills" is the default, after Bluesky's own chosen feed and
unread badge; the others are "Underlined tabs" (gray lines, blue
under the current one), "Outlined chips" and "Windows 95", the first one
described above. Sizes and behavior are the same in all of them.

## The post under the mouse

Asked for while this was built: resting the mouse on a post in the list shows it as the replies
sidecar does, with the same template (`renderPostHtml`).

- Right above the row, or below it where there is more room, floating over the page.
- After 0.3 seconds, so passing over rows shows nothing and loads nothing. **(call)**
- It doesn't mark the post read; a click on the row does, as before. **(call)**
- The mouse can go onto it. Its reply, repost and like buttons work, and its links are followed as in
  the list: those to Bluesky's pages close it, others open a new tab.
- An image opens in the script's media viewer, with the post's other images. **(call)**
- A video plays in place. It goes on wherever the mouse is, until a press elsewhere, `Escape` or
  another of the list's keys; `Space` pauses it. If it can't be played, its link comes back and opens the post. **(call)**
- The keyboard focus stays in the list through all of that.
- Not for reposts, which have no post of their own, the post open in the list, or touch.

## Going back to the list with `b`

With the list open but the focus elsewhere, `b` goes back to where the reader was in it, without
marking anything read. Pressed in the list it closes it, as before.

## Left and right arrows

In the list, `Shift+→` and `Shift+←` go to the heading of the next and previous thread or topic, as a click on
its button does: a topic's posts are listed and nothing is marked read. They follow the order of the
buttons, also of those without room, or of the list without buttons, and stop at the ends. On the
player of a video that has the focus they seek. (`→` and `←` alone did this first; they collapse and
expand now, see the threaded list's design.)

## Like and repost keys

Asked for while this was built: with a post of the list focused, `l` likes or unlikes it, `p` opens
its repost menu and `P` reposts it, as in a feed. Pressed while the post loads, they act once it is
there. A row that waits unopened, as the one before was removed, is opened and read
by them. On a heading, or a repost's row, they do nothing.

## The post counts

Asked for while this was built: "1/80 (3 new)" is in the toolbar at the top of the feed, before the
filter, on Home, profiles and Saved, with the date range as its tooltip as before. The bar's buttons
have its room. On narrow screens the toolbar has none, so the counts stay in the list there, and so
they do in the bar on a page without a toolbar. **(call)**

## Toasts

Asked for while this was built: "Toasts for watched threads and topics" (`watchToasts`, on by
default) below "Toast notifications" turns off those only, for threads, topics and new trending
topics. What's new, the bells and the badge don't depend on either.

## New trending topics by name

Asked for while this was built: the trending line, its button and the bar's summary name the topics,
newest first: "2 new trending topics Comet · Bake off final". The button has the names, an arrow
going up as its icon and the count, as the others have.

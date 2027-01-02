# Topics bar

Asked for: "add an optional topics bar to the what's new that adds another line to the bar. if
enabled the second line cycles through each new trending topic that hasn't been muted. it should be a
vertically rotating ticker type display showing the short topic name in bold and scrolling
horizontally if the description is long. it should be on for a configurable number of seconds,
default 5, and should never cycle to next if it's still scrolling a long description."

"(call)" marks choices made while writing this; the rest was approved.

## Approaches

- **A. Everything trending now, new ones first and marked (chosen).** Keeps running after What's new
  has been read, and works with alerts for new topics off.
- B. Only the new topics as What's new counts them. Quieter, but mostly empty, and needs alerts on.

## Behavior

```
│ 3 new · Orla replied to you                   1/50   ⚙    │
│ 📈 Harbor Bridge NEW  Crews reopened two lanes after the… │
```

- **Settings**, under Topics, shown with "Trending topics" on: "Topics bar" (`topicsBar`, off) and
  "Seconds per topic" (`topicsBarSeconds`, 5, from 2 to 60, shown with the topics bar on). Saving
  them applies at once. They are not in other tabs until those reload. **(call)**
- **Topics:** all that trend now but the muted ones; the new ones (`isNewSinceOpened`) first, then by
  rank. Watched topics stay in. A new topic has a small "new" after its name.
- **Line:** the trending icon, the name in bold, the description. Without a description, the
  category; with neither, the name alone. The name and "new" stay in place while the description
  scrolls; a name over half the line is cut, with all of it in the tooltip. **(call)**
- **Timing:** a topic stays for the set seconds. If its description doesn't fit: wait 2 s
  plus 50 ms per character of the name (5 s at most), scroll once to the
  end at 40 px/s, wait 2.5 s. The next topic comes when both the seconds and the scrolling are done.
  It rolls up into view from below, as the one before leaves at the top.
- **Position:** bars at the right show which topic it is; see 2027-01-01-topic-posts-design.md.
- **One topic:** no rolling. A long text scrolls again each time its seconds are over, from the start.
  **(call)**
- **None**, topics off or the setting off: no line, and the bar has its old height.
- **Pause** while the mouse is over the line, the keyboard focus is in it, or the tab is hidden. It
  goes on from where it was, scrolling included.
- **Click** or Enter opens the topic's page, like its row in What's new, and the topic is no longer
  announced there. Other clicks (Ctrl, middle) are the browser's.
- **Changes** of the topics: the one shown stays until its time is over, unless it is muted or has
  stopped trending; then the next comes at once.
- **Reduced motion** (`prefersReducedMotion(config)`): no rolling or scrolling. A long text ends in
  "…", with all of it in the tooltip.
- **Screen readers:** the line is a link with the whole text, and is not announced as it changes.
- The line counts as part of the bar's height, so posts fit to the screen, the page's end and the
  list of What's new make room for it. On phones too.
- Needs no requests of its own: the trends are read every 10 minutes already.

## What's new while the topics bar is on

Asked afterwards: why new topics are in both. Each now has one place, by whether the reader asked to
hear of it. "On" means the setting and "Trending topics".

- What's new lists, counts and names only the new topics that matched the keywords or categories. The
  others, those of the hourly digest, are only in the topics bar.
- Matches still pass in the topics bar, which has all that trends. Toasts don't change, nor do the
  new posts in watched topics.
- This is decided as the list is read, not as topics are announced: turning the topics bar off brings
  the others back. Entries stored before have no mark of a match and count as others. **(call)**
- With the topics bar off all is as before.

## Watch and mute in the line

- Two buttons at the right end: the bell and 🚫, as on a trending row, with the same labels, messages,
  limit and Undo. Dismiss came later (see the end).
- With a mouse they show while it is over the line or the focus is in it; the bell of a watched topic
  always shows. On narrow screens both always show, 40px to tap. Their room is always kept, so
  nothing moves as they come. **(call)**
- They are beside the link, not in it. Tab goes link, bell, mute. The focus in them holds the topic.
- Watching: the topic stays, its bell filled. Muting: the next topic comes at once, and a focus on the
  button stays there. The second press of a double click, or a held key, must not mute that one too.
- They act on the topic shown when pressed, also during a roll.

## The list of topics

Asked for: "what about moving it to the topics bar so clicking the topics bar opens it up and add a
key, e.g. 't' and move current t to T". This replaces what is said above about a click on the line.

- A plain click on the line, Enter on it, or `t` opens a list above the bar, where What's new opens
  and looking like it, headed "Trending topics". It starts on the topic shown in the line. The same
  again, or Esc, closes it and gives the focus back as What's new does. `t` from elsewhere while it is
  open goes to it, as `b` does for What's new. Only one of the two is open: opening one closes the other.
- **Topics:** those of the line in the same order: all that trend but the muted, new ones first. All are
  listed, without "Show more". The order holds while it is open. Each row has the name, "new", the
  description (else the category), the bell and 🚫. A topic that stops trending leaves as it is
  closed. **(call)**
- **Keys:** `j`/`k` and the arrows move, Enter opens the topic's page, `w` watches, `M` mutes, with the
  messages, limit and Undo of What's new. As there, keys without Ctrl or Cmd are kept from the page
  while the focus is in it. Muting puts the reader on the next row; the last one muted closes it.
- **Click** on a row opens the topic's page and closes the list. Ctrl, Cmd and middle clicks are the
  browser's, on a row and on the line, whose link still leads to the topic's page.
- The line doesn't move while the list is open, and goes on after it.
- **"New"** ends for the topics listed once the list closes, here and on the trending list in the Watched
  tab. In What's new the keyword and category matches stay until they are dealt with there. The
  others count as seen: they don't come back to What's new if the topics bar is turned off. **(call)**
- **Keys elsewhere:** `T` always shows or hides the sidecar. `t` opens the list while the topics bar is
  on, and otherwise still shows or hides the sidecar. With the bar on but no topics, `t` does nothing.
  The `?` overview shows what holds by the settings. **(call)**
- **Phones:** a tap on the line opens it; rows are at least 40px high and the list scrolls.
- **Screen readers:** the line says that it opens a list and whether it is open.
- Turning the topics bar off closes it. It doesn't open again after a reload. **(call)**

## Dismissing a topic

Asked for: "is there no way to remove from the list without muting or watching? what about 'x' to
dismiss and an icon".

- **×** at the end of each row of the list, after 🚫, and `x` on it. Tooltip "Dismiss", for screen
  readers "Dismiss: Comet". In the line too with a mouse, with the other two; not on narrow screens,
  where the description needs the room and the list is a tap away. **(call)**
- The topic goes from the line and the list, and from What's new if it is there as a match. Nothing is
  muted: its posts show as before, a watch on it goes on, and it is still under "Trending now" in the
  Watched tab. **(call)**
- × or `x` on a topic in What's new does the same, so that it isn't in the line after that. **(call)**
- It stays away as long as it trends, and comes back only if it starts trending again after 7 days off
  the list. Watching it from elsewhere doesn't bring it back. **(call)**
- No Undo and no message, as with × in What's new; announced to screen readers. **(call)**
- After it the reader is on the next row, as with Mute; the last one closes the list. In the line the
  next topic comes at once. The second press of a double click, or a held key, dismisses nothing more.
- Kept in this browser for all tabs, not synced; other tabs follow as with the other topic state. **(call)**

## At the top or the bottom

Asked for: "add option for topic bar to be at top or bottom. if at top, put it under the feed map".
The top is the toolbar at the top of the page.

- **Setting** "Topics bar position" (`topicsBarPosition`), after "Topics bar" and shown with it on:
  "Top toolbar" or "Bottom status bar" (default), worded as for the feed map. Saving applies at once.
- **At the top** the line is the last thing in the page's toolbar: below the feed map if that is there
  too, else below the toolbar's row. It is as wide as the toolbar and sticks to the top with it.
- **Pages without that toolbar**, such as a post, Notifications or Settings, have the line in the
  status bar, so that it and `t` work everywhere.
- It is the same line throughout: moving between pages or places keeps the topic shown, and its
  scrolling starts over at most. The toolbar is removed and made again by page changes, window widths
  and bsky.app's own redraws: the line must come through each of them, never twice and never gone.
- **The list** opens from the line: downward over the feed when that is at the top, at most as high as
  the room above the status bar; upward as now when it is in the status bar. It is as wide as the
  line. Keys, focus and contents don't change. Should the line change places while the list is open,
  the list closes.
- Opening What's new and the list still excludes the other. **(call)**
- The heights follow: at the top the line counts as part of the toolbar, for posts fit to the screen,
  for where a selected post is scrolled to and for what sticks below the toolbar; not as part of the
  status bar. An open list at the top covers the feed and doesn't add to the page's end.
- On phones the same, with the line 40px high.

## At the top of the page

Asked for: "add an option to have the topic bar at the top of the page", and "width should extend to
the right same as at bottom".

- **Setting:** "Top of page", a third choice of "Topics bar position". The others and the default stay.
- **Place:** the window's top edge, on every page, also while the page scrolls. It never goes to the
  status bar. Its left and right edges are those of the status bar at every width: to the window's right
  edge above 800px, the column's width below that, and all of the window on phones and Messages.
- **Room:** the page, Bluesky's headers, the toolbar, the right column and the fixed sidecar begin below
  it, and posts are selected and fitted to what is left. Without topics, or with the setting off, no
  room is kept. On Messages, where it is over the left nav too, that begins lower. **(call)**
- **Scrolled pages** stay where they are as the line comes or goes. **(call)**
- **List:** opens downward, as wide as the line, and so over the right column. The fixed sidecar goes
  while it is open, as with the toolbar's list where the two overlap, and so does the "New posts"
  button. **(call)**
- **Covered by** Bluesky's composer, drawer, dialogs and image viewer, as the status bar is.

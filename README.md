Bluesky Navigator
=================

Bluesky userscript that adds keyboard shortcuts, read post tracking, and more. 


Usage
-----

1. Install [TamperMonkey](https://en.wikipedia.org/wiki/Tampermonkey) on your
   favorite browser
2. Install [the script](https://github.com/tonycpsu/bluesky-navigator/raw/refs/heads/main/dist/bluesky-navigator.user.js)


Features
--------

- Navigation:
    - navigate between posts with Vim-like keyboard shortcuts (`j`/`k` for
      next/previous, `J`/`K` to mark read and advance, `gg` / `G` to go to
      top/bottom of page)
    - keyboard shortcuts for post actions, e.g. like, reply, repost, follow
    - keyboard shortcuts to switch between feeds
    - keyboard shortcuts to switch between home, search, notifications, chat, etc.
    - press `?` to view all keyboard shortcuts
- Display features:
    - visual indicator for post read/unread status
    - **Feed Map**: visual overview of all posts in feed showing read/unread status,
      engagement heatmap, content type icons, and more (see below)
    - configurable override of main content width
    - **compact layout** option to remove whitespace next to left navigation
    - optionally reverse sorting of feeds to browse them in chronological order
      (currently only works on "Following" feed)
    - optionally show only unread posts
    - optionally move position of like/reply/repost buttons
    - configurable formatting of post timestamps
    - optionally highlight timestamp age (in feeds, reposts, quoted posts, the sidecar and
      post pages), with an "old" marker past a chosen period and optional custom colors
    - optionally hide right sidebar
    - repost timestamps showing when content was reposted
- Additional functionality (`(*)` = requires AT protocol agent, see below):
    - **toast notifications**: popup alerts for new likes, reposts, replies,
      follows, quotes, and mentions (*)
    - **notification bar**: new replies in watched threads, new posts in watched topics, and likes,
      reposts, follows and replies to you (*) stay in the status bar until you've read or dismissed
      them, and open in place (`b`)
    - automatic "unrolling" of threads (*)
    - show replies in a "sidecar" next to each post (*) - inline or fixed panel mode
    - **fixed sidecar panel**: persistent side panel with keyboard/hover navigation,
      reply count badge, and toggle button to reopen when closed
    - navigate within unrolled threads using j/k keys
    - full-screen post view with sidecar (`v`) and reader mode (`V`)
    - capture post screenshots to clipboard (`c`, or `C` for a clean one), or a whole thread
      (`Alt+c` / `Alt+C`, from the feed, any post list, thread view and reader view)
    - dynamically filter posts by authors, keywords, etc. using configurable
      rules (with visual rule builder UI)
    - **rule color coding**: highlight matching authors and content phrases with
      customizable category colors
    - **include rules**: rules can reference other rule categories for reuse
    - **Add/Remove from Rules**: quickly add authors to rules from profile hover
      cards or via `+` shortcut (supports numeric category selection with 1-9
      keys, Enter to confirm); remove authors with `-` shortcut (shows only
      categories containing the author, removes from backing list if applicable)
    - **Author Timeouts**: temporarily hide posts from specific authors using
      the `!` shortcut (1 hour to 30 days, syncs across devices)
    - optionally disable embedded video previews
    - **markdown links**: type `[text](https://…)` in the composer and it posts as `text` linked
      to the URL, with a live preview under each editor, blocking of broken link markup, and
      posting through your app password when the page hook can't run; write `![text](https://…)`
      (or click a link in the preview) to pick which link gets the link preview card
    - sync read/unread state between multiple browsers via cloud service(s)
    - optionally disable built-in behavior of loading more items when scrolling
      (can still load more using toolbar button or keyboard shortcut)
    - configurable scroll-to-focus and hover-to-focus behavior
    - works with Bluesky's beta channel (Bluesky's Settings > Beta features): the script turns
      off just one of its beta features, the virtualized feed, which renders only the posts
      near the screen and so gets in the way of the script's navigation; the other beta
      features stay on. **Allow Bluesky's virtualized feed (beta)** (Advanced settings,
      off by default) leaves it on; the change applies after reloading the page
- Mobile/Touch:
    - swipe gestures for navigation (configurable)
- Accessibility:
    - reduced motion support (follows system preference or can be forced)
    - high contrast mode option


Feature Tour
------------

Short clips of the features in use, recorded against an invented account and feed (no real
posts or people). Settings that are off by default are named by their label in the settings
window (press `Alt+.`). Every clip also has **Smooth scrolling** (Display settings) on and
**Position** (Feed Map settings) set to Top toolbar, so the feed map shows in the toolbar; both
are off or elsewhere by default. Features that "need an App Password" work only once the script
has its own login (see [AT Protocol Agent](#at-protocol-agent-beta) below).

[![Bluesky Navigator walkthrough video](https://tonycpsu.github.io/bluesky-navigator/poster.jpg)](https://tonycpsu.github.io/bluesky-navigator/)

**[Watch the full walkthrough](https://tonycpsu.github.io/bluesky-navigator/)**, with a chapter per feature, or the clip under each
feature below. The videos are recorded and published automatically after each merge to `main`
that passes the tests.

### Navigation and read tracking

`j` and `k` move through the posts, and the position indicator shows the selected post, how many
are shown and how many are new. **Smooth scrolling** animates the move. Posts you move past are
marked read: dimmed, and no longer counted as new. With **Show replies sidecar** on (Threads & Sidecar settings, off by default), the
replies to the selected post show beside it; the sidecar needs an App Password (AT Protocol settings).

[▶ Watch the clip](https://tonycpsu.github.io/bluesky-navigator/#navigation)

### Unread filter and sort order

`"` switches between all posts and only the unread ones, and `:` switches between newest first
and oldest first. Needs no setting changes.

[▶ Watch the clip](https://tonycpsu.github.io/bluesky-navigator/#unread-sort)

### Feed map

A map of the whole feed, with a segment per post shaded by engagement, a tooltip on hover, a
click to jump to a post, and a zoomed view around your selection. Uses **Style** set to Advanced,
**Heatmap mode** set to Raw Engagement, and **Enable zoom view** (Feed Map settings; the defaults
are Basic, None and off), with **Position** set to Top toolbar. It also uses **Show replies sidecar** (Threads & Sidecar
settings, off by default); `t` (`T` with the **Topics bar** on) shows the replies sidecar for the selected post. The sidecar needs
an App Password (AT Protocol settings); the feed map doesn't.

[▶ Watch the clip](https://tonycpsu.github.io/bluesky-navigator/#feed-map)

### Threads

A self-thread shows as one post you can step through with `j` and `k`, and the replies to the
selected post appear in a sidecar you can enter with `→` and leave with `←`. Uses **Unroll
threads**, **Unrolled post selection** and **Show replies sidecar** (Threads & Sidecar settings,
all off by default). Needs an App Password (AT Protocol settings).

With **Unroll threads** on, the author's own replies that a feed also shows as posts of their
own are hidden as soon as the feed loads, when the thread's first post is in the feed, unread,
and not yet passed (before them, or after them but still ahead of you, as with oldest first):
they show in its unrolled thread instead, in order, and are marked read with it. If the thread's
first post is already read, or you've already passed it, they stay.

[▶ Watch the clip](https://tonycpsu.github.io/bluesky-navigator/#threads)

### Thread view and reader mode

A reply that continues in more posts is unrolled in the feed, with the post it answers and the
replies beside it in the sidecar. `v` opens the thread full screen with its replies, and `V`
opens reader mode: the thread author's own posts, numbered. Uses **Unroll threads** and **Show
replies sidecar** (Threads & Sidecar settings, both off by default). Needs an App Password (AT
Protocol settings).

To save a thread as one image, press `Alt+c` on a thread's page or in reader view (Option+c
on macOS). It copies the selected post's author's thread: their chain of self-replies, from its
first post. `C` and `Alt+C` leave out the script's styling and the post numbers. A long thread
wraps into up to four columns, read down then across, so the image comes out roughly square.
In reader view, `c` / `C` copy just the post nearest the top of the window.

[▶ Watch the clip](https://tonycpsu.github.io/bluesky-navigator/#thread-view)

### Filters and rules

Filter posts as you type with `/`, add an author to a rule category with `+`, show only the
posts matching a rule with `Alt+1` to `Alt+9` (hide them with `Alt+Shift+` the number), and clear
the filter with `Alt+0`. Uses **Color-code rule matches** (Rules settings) and **Show replies sidecar** (Threads &
Sidecar settings), both off by default; `t` (`T` with the **Topics bar** on) hides the replies sidecar. The sidecar needs an App
Password (AT Protocol settings); filters and rules don't.

[▶ Watch the clip](https://tonycpsu.github.io/bluesky-navigator/#filters)

### Replying and reposting

`p` opens the repost menu (Repost or Quote post) and `P` reposts at once. `r` opens bsky.app's
composer to reply to the selected post. On a focused sidecar reply, `r` opens its post and replies
to it, `p` opens its repost menu (Repost or Undo repost, and Quote post, which opens its post and
quotes it), and `P` reposts it; its reply, repost and like buttons do the same with the mouse. After sending, bsky.app confirms it; after a reload, your
reply shows in the feed and the post counts one more reply. Needs no setting changes.

[▶ Watch the clip](https://tonycpsu.github.io/bluesky-navigator/#reply-repost)

### Markdown links

Write `[text](url)` in the composer and see a preview under the editor. Click a link in the
preview to choose which one gets the link card (`![text](url)`), then post. Needs no setting
changes (**Markdown links in posts** is on by default).

[▶ Watch the clip](https://tonycpsu.github.io/bluesky-navigator/#composer)

### Timestamp ages and watched threads

Post times take a color by age, a time past the "Old after" period is drawn as a pill, and `w`
watches a thread so a toast, a count on the bell and a badge on Notifications tell you about new
replies. Uses **Highlight timestamp age** (Display settings, off by default); **Watch threads**
is on by default. Checking watched threads for new replies needs an App Password (AT Protocol
settings). A watch can also report who reposts the post and new quote posts of it, with the
same toast, bell count, badge and Watched tab (e.g. "3 new replies, 2 reposts, 1 quote"). Choose
per post what to watch (Replies, Reposts, Quotes) from the watch menu: right-click or long-press
the bell, or press `W` on the focused post. Opening the menu on a post you don't watch yet starts
watching it, and unchecking all three stops. The Watched tab (`Alt+w`, Option+w on macOS) has the
same choices on each watched post. `w` and a plain click on the bell still just toggle the watch:
new watches report direct replies, plus quotes while **Watch quotes by default** is on (the default)
and reposts with **Watch reposts by default** (off by default). Reposts and quotes cost an extra
request only when the post's repost or quote count has grown, and the first check after turning one
on only notes what is already there.

**Depth**, the slider below Replies, sets how many levels of replies a watch reports: direct replies
to the post, 2 levels or 3. Posts with which the author continues the thread count as the post
itself, so replies to those are direct replies too. Making it less hides the listed replies that are
too deep, and making it more brings them back, but replies that came while they were too deep are
not reported later. Posts watched before there was a depth report every level ("All levels") until
you move the slider.

Where a watch goes deep enough to report the replies to a reply, that reply's bell turns the news
from its own branch off and on: in the replies sidecar, unrolled threads, the full-screen post view,
the status bar's list and on Bluesky's thread page. Click it when a side argument gets too long: the
bell is crossed out, new replies below that reply, at any depth, are no longer reported, and the
unread ones leave every count and list. A message offers **Undo** for 10 seconds. A reply further
down can be turned on again by its own bell. Turned on later, the replies that were listed are back,
but not those found meanwhile. `w` does the same on the focused reply, and `W` still gives it a watch
of its own, which turning it off ends. All other replies have the ordinary bell, which watches that
reply: those a watch doesn't go deep enough for, which with direct replies only is nearly every one,
those in threads you don't watch, and those in a feed whose thread the script hasn't loaded.

A new reply or quote post stops counting as new once you read it: move off it with `j` / `k` or `>`
/ `<` (on a thread page this works even with **Save post state** off), or mark it with `.`, which
also marks it unread again. `.` marks a reply on the page, not one focused in the sidecar. Opening
the watched thread (from the Watched tab, a watch toast, or just visiting the post) doesn't clear
replies or quotes; it only clears new reposts. Read replies and quotes stay in the Watched tab,
dimmed, for 24 hours, and **Mark seen** there clears everything for that post. A new reply that is
deleted before you read it is still counted until you come to its row in the
[status bar](#whats-new-in-the-status-bar), which says it is no longer available and clears it.

The thread page marks every new reply with a green bar and a **New** pill, in the replies sidecar
too. The oldest is focused, a short message says how many there are, and `>` / `<` move to the next
/ previous one (including ones read since arriving), stopping at the last / first. Bluesky's thread
page leaves out some nested replies (by default it shows one response to each nested reply): the
message says how many of the new ones aren't on the page. With **Show replies sidecar** on, `>` /
`<` go through those in the sidecar, one conversation at a time, without leaving the page (showing
the sidecar again if `t` or `T` hid it). With it off, or in a window too narrow for it, `>` past the last
one shown opens the rest, each on its own page.

What you've read syncs with the watch when remote state sync is on, so a reply read on one device
isn't new on another. A device still running an older version of the script may count replies you
have read as new until it updates, for up to about a week, and opening the thread there still clears
all of its replies on every device.

[▶ Watch the clip](https://tonycpsu.github.io/bluesky-navigator/#ages-watch)

### What's new in the status bar

The bar at the bottom of every page says how many items are new, in the threads and topics you watch
and among your Bluesky notifications, and shows the newest one. A topic counts as one item, however
many posts it has. Click that text, or
press `b`, to open the list above the bar; do the same again, or press `Esc`, to close it. Opening
it marks nothing read, and the page behind stays where it is. After a click elsewhere on the page,
`b` goes back to the open list.

In a window more than 800 pixels wide the bar and its list start at the left edge of the feed and end
at the right edge of the window. The fixed sidecar panel ends above them.

- **Threads** (🧵) list their new replies, then quotes and reposts, 10 at first, with a button for
  more. A reply is indented below the one it answers, and the conversation with the newest reply comes
  first. If the post it answers isn't in the list, a line above says who wrote that: **↳ to @erin**.
  The small arrow before a reply or a thread hides what is below it. The row then says what that is:
  **3 replies, 2 new**. Hiding marks nothing read, and all of it shows again once the list is closed
  and opened.
- **Topics** open and close with a click or `Enter`. Their new posts show up here once their digest
  is due (see [below](#watching-trending-topics)), not as each one is found.
- **New trending topics** have a row each under one heading, if **Alert on new trending topics** is
  on; together they count as one item. With the **Topics bar** on (below), only those that match your
  keywords or categories are listed. On a row the bell, or `w`, watches the topic; 🚫, or `M`,
  mutes it, with **Undo**; and `×`, or `x`, dismisses it, also from the topics bar. `Enter` or a click opens the
  topic's page. The heading opens the trending list.
- **Likes and reposts** are listed by post, and **new followers** together. Each of these groups
  counts as one item and starts closed, showing only names. Rest the mouse on the heading of a liked
  post to see the post, or click it to go there. Open the group with the arrow, or `→`, for a row per
  person, which leads to their profile.
- **Replies, mentions and quotes** of your posts are together in one group. You read and answer them
  like the replies in a thread. One in a thread you watch is listed only there.

The last two are your own Bluesky notifications and need an app password. Each can be turned off in
Settings > Notifications: **Likes, reposts and follows in What's new** and **Replies, mentions and
quotes in What's new**.

To see each thread, topic and other group without opening the list, set **Status bar news** (Settings >
Notifications) to **Buttons**. The bar then has a button for each one with something new, with its
count. A click opens the list there, and a click on the pressed button closes it. New buttons come in
at the left. What doesn't fit is behind **+2** (or however many there are). **Button style**
chooses their look: soft pills, underlined tabs, outlined chips or Windows 95.

**Topics bar** (Settings > Topics, off by default) adds a second line to the bar that shows
what is trending, one topic after the other: its name in bold and its description. The topics you
haven't seen on the trending list come first, marked **new**, and muted ones are left out. The bars at
the right show which one it is. Narrow windows, as on phones, leave these and the buttons beside them
out for the text, and have a dot for **new**; tap the topic for the list, which has the buttons. Each stays
for 5 seconds (**Seconds per topic**, 2 to 60), and longer if its description has to scroll to its
end. The line waits while the mouse is over it. With reduced
motion on nothing rolls or scrolls, and a long description is in the tooltip.

Bluesky renames topics as a story goes on, while most posts are still about what it was. For 6 hours
after a topic has turned to something else, its earlier name follows the new one: "· earlier: …".

**Posts of each topic** (none by default) shows posts of the topic, one after the other, before the
next topic comes:

- **Below the topic**: in a line of their own.
- **Right of the feed**: the whole post, small, at the top of the window, with the topic's name. Rest
  the mouse on it to open it at its normal size, with its buttons. With **Top of page** (below) it is a
  part of the topics bar. It needs about 280 pixels beside the feed; in narrower windows, on phones and
  in Messages nothing is shown there. The replies sidecar and Bluesky's right column begin below it.
- **Both**. With the keyboard focus on the line the post beside the feed opens.

**Posts per topic** (1 to 5, 3 by default) is how many there are at most. First comes the post most others respond to, marked **Source** or
**Most quoted**, or one with the article most of them share; then lively ones about the topic, each by
another author. In narrow windows a flag stands for **Source**, a quote mark for **Most quoted** and a page
for a shared article. If enough new posts are about a topic's new name, one of them comes first. Dots
show which post it is. There are none if nothing tells what a topic is about, as with
memes. Rest the mouse on a post in the line to see all of it
and to like or repost it; click it to open its page. Posts with content warnings and authors in a
timeout are left out, and with an app password also accounts you have muted or blocked. This takes up
to 5 requests per topic, at most every 10 minutes.

To go through the bar yourself, press `]` and `[` for the next and previous post, and `}` and `{` for
the next and previous topic. After a topic's last post `]` goes on to the next topic, and before its
first `[` goes back to the one before. They work on every page; `]` and `[` need **Posts of each topic**.

**Topics bar position** puts the line in one of three places:

- **Bottom status bar** (the default)
- **Top toolbar**: below the feed map. Pages without a toolbar, such as a post or Notifications, have it
  in the status bar.
- **Top of page**: above everything else, on every page, as wide as the status bar. The page begins
  below it.

In both places at the top its list opens downward.

Click the line, or press `t`, to open the list of all these topics, on the one shown;
the same again, or `Esc`, closes it. There a click or `Enter` opens a topic's page, and the bell (`w`)
and 🚫 (`M`) watch and mute it. `×` (`x`) dismisses it: it goes from the topics bar and from What's new
for as long as it trends, and can come back only after 7 days off the trending list. That mutes
nothing, ends no watch, and leaves it under **Trending now** in the Watched tab. What's new closes as the list opens, and the other way round. Once the list
closes, its topics are no longer **new**. While the topics bar is on, the sidecar's key is `T`.

At the right end of the line are the bell, which watches the topic shown, 🚫, which mutes it, with
**Undo**, and, in wide windows, `×`. With a mouse they show while it is over the line, and the bell of a watched topic
always does. With the topics bar on, the list and the count of what's new leave out new topics that
don't match your **Topic keywords** or **Topic categories**: those are only in the topics bar. Turn it
off and those you haven't seen in its list are back. Toasts stay the same.

Click a row, or move to it with `j` / `k` or the arrow keys, to read the whole post right there,
with its media and its reply, repost and like buttons. **Open**, or `Enter`, goes to the post's own
page. `←` hides what is below a reply, thread or topic, and `→` shows it. With nothing to hide `←`
goes to the reply above, or the heading, and with nothing to show `→` goes to the first row below.
`Shift+→` and `Shift+←` go to the next and previous group, without marking anything read. `l` likes it, `p` opens its repost menu and `P` reposts it, as in a feed. While you are in the list, the feed's shortcuts are off.

Rest the mouse on a row to see its whole post above it, without marking it read. Move onto the post
to use its links and buttons, open its images, or play its video there.

The bell on a reply's row, or `w`, turns the replies to it off and on (see
[above](#timestamp-ages-and-watched-threads)): the rows indented below it go, and the row itself
stays. On the heading of a thread or topic `w` stops watching it, with **Undo** for 10 seconds.

`×` or `x` removes a row without marking its post read in your feeds. The next row is selected
then, but not opened or marked read: press `x` again to remove that one too, or `j` or click it to
read it.

What else clears an item depends on what it is:

- A **reply or quote** is no longer new once you have read it, here or anywhere else the script
  marks posts read. It stays in the list, dimmed, for 24 hours.
- A **topic post** is no longer new once you have read it here or the Watched tab has shown it.
  Reading it in a feed doesn't count. It stays, dimmed, until you close the list.
- A **repost** clears when you open the watched post's page.
- A **like, repost or new follower** clears when you go to that person's profile or the liked post
  from the list, or when you open Bluesky's own list on the Notifications page, here or on another
  device. Opening the Watched tab there clears nothing.
- A **new trending topic** clears when you watch, mute, dismiss or open it, when you open the trending list,
  or after 24 hours. One you watch stays, dimmed, until you close the list.

A post deleted in the meantime says so when you come to it, and clears.

The bell on the heading of a thread or topic does the same as `w` there. A right-click or long press
on a thread's opens its watch menu, as `W` does.

**Mark all** clears one group, or everything with the one at the top. It shows a message
with **Undo** for 10 seconds, longer while you point at it. Closing the tab before that doesn't lose
it: the script finishes the job in another Bluesky tab, or the next time you open one.

The **Mark all** at the top also marks your notifications as seen on Bluesky, once **Undo** is gone, so
Bluesky's own badge goes away on all your devices. Nothing else in the list or the toasts does that.

With **Toast notifications** off, or only **Toasts for watched threads and topics** below it, new
replies and topics still collect here. The gear at the right
end of the bar opens the script's settings, on every page. On a phone the bar is above Bluesky's
tabs, and the post counts, the dates of the posts loaded and the muted-topics button are at the
bottom of the list.

### Watching trending topics

The Watched tab on Notifications (`Alt+w`) also lists Bluesky's 25 trending topics under **Trending
now**. Click a topic's bell to watch it: it moves into **Topics you're watching** as well, and stays
there until you stop watching it (click the bell again), even after it drops off the trending list.
Expand a watched topic to read its new posts, newest first, and click one to open its thread; the
posts listed are marked seen and stay, dimmed, for 24 hours. New posts arrive as a digest toast,
never one toast per post: about every 3 hours for a busy topic (10 or more posts in the last hour)
and about hourly otherwise, counted from when you started watching. Topics due around the same time
share a toast, and there are at least 9 minutes between two of these toasts. A topic with no new
posts for 24 hours is marked **Ended**; it keeps its posts, is still checked hourly for a week and
whenever it trends again, and resumes if new posts appear. You can watch up to 20 active topics, and
50 including ended ones.

Bluesky lists only some of a topic's posts (about 150 of a busy one), so watched topics are also
searched for new posts that quote the listed ones or share a link that at least 3 accounts in the
topic have shared. They appear among the others, labeled **Quote** or **Shared link**, and count as
new posts in the digests. Posts that share a link without any words of their own, or that link to
more than 3 pages, are left out. Turn this off with **Find more posts in watched topics** (Topics
settings, on by default). **Include replies to the topic's posts** (off by default) adds new replies
in the topic's most active threads, labeled **Reply**, with or without the other setting. A topic
keeps up to 200 posts; beyond that, posts you saw over a day ago go first (except in ended topics),
then those found by searching. The number of posts here can differ from the count Bluesky shows for
a topic: not every post it counts can be found, and some found here may not be in its count.

A topic can't be both watched and [muted](#muting-topics): watching a muted topic unmutes it, and
muting a watched one stops watching it. Muted topics are left out of **Trending now** and of
new-topic alerts.

Uses **Trending topics** (Topics settings, on by default). **Alert on new trending topics** (off by
default) tells you when a topic new to the list matches **Topic keywords** (whole words or phrases
in its name or description) or **Topic categories**, both comma-separated; more than three matches
at once share one toast, and the other new topics are collected into one toast an hour. With
**Toast notifications** off there are no toasts, but new topics and new posts in watched ones still
show in the [status bar](#whats-new-in-the-status-bar). With the **Topics bar** on, its list has only
the matching new topics. Topics are checked every 10 minutes while a
Bluesky tab is visible, and watched topics sync between devices when remote state sync is on. No
App Password is needed, but without one (AT Protocol settings), posts by accounts you've muted or
blocked can't be left out, and each search for more posts finds only the newest 100; with one that
isn't working, topics aren't checked for new posts.

### Topic badges

With **Show topic badges on posts** on (Topics settings, off by default, shown while
**Trending topics** is on), posts that belong to one of Bluesky's trending topics get a small badge
with the topic's name at the top, and `+1` if they are in another topic too. A solid outline
means Bluesky itself lists the post in the topic. A dashed one means the script recognized it: it
replies in a listed post's thread, quotes a listed post, shares a link or quoted post that at least
3 accounts in the topic have shared, or continues its author's own tagged thread. Hover over the
badge for the topic's summary and the reason. In an unrolled thread, later posts have a badge only if
their topics differ from the first post's.

Click a badge, or press `#` on the selected post, for the topic's menu: its description, **Watch** /
**Stop watching**, **Open topic page**, and **Mute topic** / **Unmute topic**. Trending now in the
Watched tab says how many of the posts loaded on Home since the page opened are tagged, and why,
e.g. "41 of 260 posts tagged: 25 listed, 9 by thread, 4 by quote, 3 by link".

This reads all 25 trending topics about every 30 minutes, which uses about 5 MB of data an hour
while Bluesky is open and visible. Looking up the posts you see (in feeds, profiles and threads)
comes on top of that. With the setting off and no topic muted, nothing extra is read. What it
collects (up to about 3.3 MB) stays on the device, and turning the setting off deletes it, except
what muting still needs. No App Password is needed.

### Muting topics

Mute a trending topic to see less of it on your Home feeds: press `M` on the selected post, choose
**Mute topic** in a badge's menu (or `#`), or click **Mute** beside the topic in the Watched tab
(`Alt+w`). `M` needs **Show topic badges on posts**; if the post is in several topics, the menu opens to
choose one. On profiles `M` still mutes the account. The other two ways work with badges off.

A post is in a topic for the same reasons it would get a badge: Bluesky lists it, it replies in a
listed post's thread, quotes a listed post, shares a link or quoted post that at least 3 accounts in
the topic have shared, or continues its author's tagged thread. For a repost, the reposted post
counts. Posts shown as one group are muted together when the first one matches; when only a later
one does, only that one is muted (in an unrolled thread it stays). Your own posts, posts and
threads you watch, and posts that are also in a watched topic are never muted, nor is a group
holding one. Posts that only talk about the subject, with no listing, link, quote or thread to go
by, get through. Only Home feeds are affected, not profiles, search, saved posts, post pages or
notifications.

**Posts in muted topics** (Topics settings, shown while **Trending topics** is on) sets what
happens to them. **Hide** (the default) takes them out of the feed, and the status bar says how
many, e.g. "12 in muted topics" (on a phone, in the list the bar opens); click that to show them in
place, each under a line naming the topic, and again to hide them. **Collapse** leaves one line per
post or muted group, e.g. "Muted: Kerch Bridge attack · @author · Show"; **Show** opens it until
the page reloads. `j` / `k` skip collapsed posts. Muting never marks a post read.

Muting applies to the loaded feed at once, and shows a message with **Undo** for 10 seconds, which
also restores a watch that muting ended. A post recognized later is muted at once if it is below the
screen; one on the screen or above it waits for the next reload, feed change, sort, refresh, load of
newer posts, or change of the filter or unread-only view, so it doesn't vanish while you read. On a
fresh feed, until you first scroll, click or press a key, matches are muted as they are found.

The Watched tab's **Muted topics** section has **Unmute** and the number of posts each mute has
caught on Home since the page loaded. You can mute up to 20 topics. A mute ends by itself once a
check finds that the topic's feed has listed nothing new for 7 days. Mutes sync between devices when
remote state sync is on; each device collects the topics' posts itself. Turning **Trending topics**
off shows all posts again and keeps the mutes.

A muted topic is read about every 30 minutes, also with badges off (about 0.2 MB of data an hour
per topic, plus lookups of the posts you see) and after it leaves the trending list. No App Password
is needed; with one that isn't working, topics aren't read, and only posts listed in what was
collected before are caught.

### Author timeouts

`!` on a post opens the timeout popup: pick how long (1 hour to 30 days) and confirm, and the
author's posts and reposts are hidden from the feed until the timeout ends. The Timeouts tab of
the settings window lists active timeouts, and its `✕` ends one early. Needs no setting changes
(the default duration, 1 day, is in the Timeouts settings).

[▶ Watch the clip](https://tonycpsu.github.io/bluesky-navigator/#timeouts)

### Most-blocked accounts

Authors on the most-blocked lists from [Skylens](https://skylens.redflag.ps/) (the all-time top
and the top of the last 24 hours) have their handle marked in color, with a style and color for
each list in the Most Blocked settings. The lists refresh hourly.
Needs no setting changes (**Mark most-blocked accounts** is on by default).

**Mark accounts blocked by many** (off by default, in the same tab) also marks any author blocked
by at least a number of accounts you choose (**Blocked by at least**, default 1,000), with its own
style and color; hovering the marked handle shows the count. The counts come from
[Constellation](https://constellation.microcosm.blue/), microcosm's public index of AT Protocol
links: the script sends it one request per author it shows (each author's DID, cached for a day),
so turning it on shares the authors you see with that third-party service. An author on either
most-blocked list keeps that list's style.

**Measure** picks how "blocked by many" is judged. **Block count** (the default) is the raw number
above. **Block share** is blocks ÷ (blocks + followers), both counted by Constellation, so a big
account isn't marked just for being big: nytimes.com, blocked by about 21,000 accounts, has a 5%
share, while an account with 4,356 blocks and 13,068 followers has 25%. Authors with a share of at
least **Block share at least (%)** (default 35) are marked; those with fewer than **Minimum
blocks** (default 100) never are, since a small account's share swings easily. Share mode sends
Constellation a second request per author (for the follower count), skipped for authors under the
minimum.

Constellation's index only has history since early 2025, so for older accounts its follower count
runs well below Bluesky's and their share reads high (hence the 35% default). The threshold uses
Constellation's counts, which at least cover the same period for blocks and followers. Hovering a
marked handle shows both shares, e.g. "Blocked by 6,108 accounts · 24% block share (12% using all
44,740 followers)": the second uses Bluesky's own follower count, fetched through your Bluesky
login (AT Protocol tab) for marked authors only, up to 25 per request, and cached for a day.
Without a login it is left out.

Accounts you follow get none of these marks (lists, count or share), and aren't looked up on
Constellation, unless you turn on **Also mark accounts you follow**. Who you follow comes from
your own Bluesky login (the app password in the AT Protocol tab); without it, follows aren't known
and everyone is marked. The list is kept in the userscript's local storage (not the synced state)
and fetched again when it is over an hour old.

[▶ Watch the clip](https://tonycpsu.github.io/bluesky-navigator/#clearsky)

### Keyboard shortcuts

`?` opens the shortcuts help, grouped into Global Navigation, Navigation, Post Actions, Feed
Controls, Quick Filters and Other; `?` or `Esc` closes it. Needs no setting changes.

[▶ Watch the clip](https://tonycpsu.github.io/bluesky-navigator/#shortcuts)

### Settings

A tour of the settings window, which opens with `Alt+.` and closes with `Esc`, and of a few of
its tabs, including State Sync (beta, off by default), which carries read state and timeouts
across browsers through a SurrealDB database you set up (see "Remote State Sync (beta)" below).
Needs no setting changes.

[▶ Watch the clip](https://tonycpsu.github.io/bluesky-navigator/#settings)


Keyboard Shortcuts
------------------

Press `?` to show the keyboard shortcuts overlay at any time. The overlay is
context-sensitive and shows only shortcuts relevant to the current page (feed,
post, or profile).

### Navigation

 | key          | function                                           |
 | -------------|----------------------------------------------------|
 | j / ↓        | move to next item                                  |
 | k / ↑        | move to previous item                              |
 | J            | mark thread read, move to next post                |
 | K            | mark thread read, move to previous post            |
 | gg           | move to first item                                 |
 | G            | move to last item                                  |
 | h            | go back to previous page                           |
 | →            | enter replies sidecar / drill into replies         |
 | ←            | up a level / leave replies sidecar                 |

### Post Actions

 | key          | function                                           |
 | -------------|----------------------------------------------------|
 | o / Enter    | open post (feed view) or embedded post (post view) |
 | O            | open embedded post (feed view)                     |
 | i            | open link in post (or in the selected thread post) |
 | m            | view media or link preview in post, play/pause     |
 |              | video (in an unrolled thread: all its media, from  |
 |              | the selected post); i opens the link               |
 | a            | show author hover card (press again to dismiss)    |
 | A            | open post author's profile                         |
 | r            | reply to post (or to the focused sidecar reply)    |
 | f            | follow post author                                 |
 | F            | unfollow post author                               |
 | +            | add post author to filter rules                    |
 | -            | remove post author from filter rules               |
 | !            | timeout author (temporarily hide their posts)      |
 | l            | like/unlike post                                   |
 | p            | repost menu (or the focused sidecar reply's)       |
 | P            | repost immediately (or the focused sidecar reply)  |
 | s            | save/unsave post                                   |
 | S            | open share menu                                    |
 | w            | watch/unwatch thread for new replies and quotes;   |
 |              | on a reply in a watched thread, its branch off/on  |
 | W            | watch menu: replies, their depth, reposts, quotes  |
 | #            | topic menu: trending topics the post is in         |
 | M            | mute the post's trending topic (Home feeds)        |
 | ] / [        | next / previous new reply of a watched thread      |
 | c            | capture selected post screenshot to clipboard      |
 | C            | capture a clean screenshot (no script styling)     |
 | Alt+c        | capture the whole thread (Option+c on macOS)       |
 | Alt+C        | capture a clean whole thread                       |
 | v            | open full-screen post view with sidecar            |
 | V            | open reader mode (full thread)                     |
 | T            | show or hide sidecar; also t with the Topics bar   |
 |              | off                                                |

### Feed Controls

 | key          | function                                           |
 | -------------|----------------------------------------------------|
 | /            | focus filter search box                            |
 | u            | load newer posts                                   |
 | U            | load older posts                                   |
 | ,            | refresh items                                      |
 | :            | toggle between forward/reverse order               |
 | "            | toggle show all or only unread posts               |
 | .            | mark post read/unread                              |
 | ;            | expand/collapse replies sidecar                    |

### Quick Filter Rules

 | key          | function                                           |
 | -------------|----------------------------------------------------|
 | Alt+1...9    | activate rule N                                    |
 | Alt+Shift+1-9| negate rule N                                      |
 | Alt+0        | clear filter                                       |

### Profile View

 | key          | function                                           |
 | -------------|----------------------------------------------------|
 | f            | follow author                                      |
 | F            | unfollow author                                    |
 | L            | add author to list                                 |
 | M            | mute author                                        |
 | B            | block author                                       |
 | R            | report author                                      |

### Global Navigation

 | key          | function                                           |
 | -------------|----------------------------------------------------|
 | 1...9        | switch between feeds/tabs                          |
 | Alt+h        | open home page                                     |
 | Alt+s        | open search page                                   |
 | Alt+n        | open notifications page                            |
 | Alt+m        | open messages page                                 |
 | Alt+f        | open feeds page                                    |
 | Alt+l        | open lists page                                    |
 | Alt+p        | open profile page                                  |
 | Alt+w        | open the Watched tab, threads and topics (Option+w)|
 | Alt+,        | open settings page                                 |
 | Alt+.        | open Bluesky Navigator config panel                |
 | x            | dismiss oldest toast notification                  |
 | b            | go to what's new in the status bar, or close it    |
 | t            | with the Topics bar on: go to its list, or close it|
 | ?            | show keyboard shortcuts help                       |
 | Esc          | close overlay/modal                                |

### What's New (in the status bar)

These work while the list is open and has the keyboard focus.

 | key          | function                                           |
 | -------------|----------------------------------------------------|
 | j or ↓       | next row (opens the post and marks it read)        |
 | k or ↑       | previous row (opens the post and marks it read)    |
 | →            | expand, or go to the first row below               |
 | ←            | collapse, or go to the reply above or the heading  |
 | Shift+→ / ←  | next / previous group                              |
 | Enter        | open the thread, post or profile, or expand a group|
 | x            | remove the row (dismiss a trending topic), or clear|
 |              | a whole group                                      |
 | w            | replies to the row's reply off/on; on a thread's   |
 |              | or topic's heading, stop watching it; on a new     |
 |              | trending topic, watch it or stop                   |
 | M            | mute the new trending topic                        |
 | W            | watch menu of the row's post, or of the thread     |
 | Alt+w        | open the Watched tab (Option+w)                    |
 | b or Esc     | close the list                                     |

In the list of the topics bar `j` / `k` and the arrows, `Enter`, `w`, `M`, `x` and `Alt+w` do the same, and
`t` or `Esc` closes it.

Dynamic Post Filtering
----------------------

The text box at the left of the toolbar allows you to filter posts using search
terms.

A plain search string will be interpreted as a search of words/phrases in either
the author's handle, display name, or the content of their posts. Phrases can be
wrapped in quotes. Multiple words/phrases must all match.

If a search term is preceded by a `@` character, the matching will be confined
to the user's handle and display name. 

If a search term is preceded by a `%` character, the matching will be confined
to the content of the post.

If a search term is preceded by a `$` character, then matching will be performed
according to rules configured in the `Rules` section of the script configuration
panel. The Rules tab provides both a **Visual Editor** for creating rules with
dropdowns and a **Raw** text editor for direct editing. Here's an example
configuration:

``` ini
[music]
deny all
allow from @thecure.com
allow content "Pearl Jam"

[news]
@cnn.com
weather forecast

[favorites]
$music
$news
@friend.bsky.social
```

With this configuration, you can type `$music` to show posts from `@thecure.com`
or that contain the phrase `Pearl Jam`, or `$news` to match posts from
`@cnn.com` or that contain the phrase "weather forecast". The `$favorites`
category uses **include rules** (prefixed with `$`) to combine the music and
news categories plus an additional author. This matching is not case sensitive.

**Rule color coding**: When enabled, posts matching rules are visually
highlighted - author names get a colored background when matching `from` rules,
and matching phrases in post content are highlighted when matching `content`
rules. Each category can have its own custom color. Highlights also apply to
posts in the sidecar panel.

You can also quickly activate rules using `Alt+1` through `Alt+9` to apply rules
by their order, `Alt+Shift+1-9` to negate them, or `Alt+0` to clear the filter.

These searches can be combined, and any search can be negated by prefixing it
with `!`.

### List-Based Filtering

Filter posts based on Bluesky list membership:

```ini
[favorites &"My Favorites"]         # category backed by a list
allow from @special.bsky.social     # plus individual author rules

[vips]
allow from list "VIP List"          # show posts from list members
deny from list "Muted"              # hide posts from list members
&"Close Friends"                    # shorthand for: allow from list

[combined]
$favorites                          # include the favorites category
$vips                               # include other categories
```

**Backing Lists:**

Categories can be backed by a Bluesky list using the `&"List Name"` syntax in the
header. When backed by a list:
- List members are automatically included in the category filter
- Using `+` to add an author shows two buttons: "Add to List" and "Add to Rules"
- Using `-` to remove an author removes from the backing list (if present) or rules
- The visual editor shows a dropdown to select or change the backing list

**Syncing with Lists:**

The Rules tab includes sync buttons next to each category. Use these to:
- **Push to List**: Export all `@handle` rules to a Bluesky list
- **Pull from List**: Import list members as rules
- **Bidirectional**: Sync both directions (additive only)

Note: List-based filtering requires the AT Protocol agent to be configured.


Feed Map
--------

The Feed Map provides a visual overview of all loaded posts in your feed. It can
be positioned at the top toolbar or bottom status bar (or hidden).

**Features:**
- **Click navigation**: Click any segment to jump directly to that post
- **Hover tooltips**: Hover over segments to see a preview of the post content,
  author, timestamp, and engagement stats
- **Color themes**: Choose from Ocean, Campfire, Forest, or Monochrome themes
- **Scale**: Adjust the size from 50% to 400%

**Advanced mode** (enable in settings) adds:
- **Heatmap**: Color intensity based on engagement (likes, reposts, replies)
  with multiple calculation modes
- **Content icons**: Visual indicators for post type (post, reply, repost,
  thread) and media (image, video, embed)
- **Avatars**: Show user avatars in zoom segments (configurable scale)
- **Reposter overlay**: For reposts, shows original author's avatar with a
  small reposter indicator overlay
- **Handles**: Show user handles with domain highlighting (two-line display
  with larger username)
- **Timestamps**: Show relative timestamps in zoom segments
- **Zoom window**: Shows a magnified view of posts around your current selection
  with smooth scroll animation
  - Enable/disable via checkbox, size adjustable via slider (3-20 posts)
  - **Zoom gestures**: Ctrl+wheel or pinch to change zoom window size
  - **Pan gestures**: Scroll wheel to pan through the feed
  - Visual indicators when reaching start/end of feed
- **Rule color coding**: Highlight handles matching author rules and timestamps
  matching content rules with customizable category colors


Fixed Sidecar Panel
-------------------

The sidecar (replies panel) can be displayed in two modes:

- **Inline**: Replies appear next to each post as you navigate (traditional mode)
- **Fixed**: A persistent panel on the right side of the screen

In either mode, you can drill into a reply's own replies: press → on a reply that
has replies (or click its reply count or ›), press ← or click a breadcrumb to go
back up, and press `r` to reply to the focused reply. The full-screen post view
(`v`) drills the same way, independently of the sidecar.

When the selected post's author continued it in a thread, the sidecar also lists other
people's replies to those later posts, each marked with the post it answers ("to post 6").

**Fixed panel features:**
- Stays visible as you navigate through posts
- Keyboard navigation within the panel (arrow keys when focused)
- Hover navigation support
- Reply count badge shows number of replies
- Toggle button to reopen when panel is closed
- Context indicator on minimized panel

Configure in Settings → Threads & Sidecar → Sidecar panel.


Toast Notifications
-------------------

Toast notifications provide real-time popup alerts when you receive new activity
on Bluesky. Requires the AT Protocol agent to be configured.

**Supported notification types:**
- Likes (including likes on your reposts)
- Reposts (including reposts of your reposts)
- Replies to your posts
- New followers
- Quote posts
- Mentions

**Features:**
- Configurable display duration (2-15 seconds)
- Position options: Top Right, Top Left, Bottom Right, Bottom Left
- Click any toast to go to the notifications page
- Close button or `x` hotkey to dismiss the oldest, `X` to dismiss all. This only hides toasts: your
  notifications stay unread on Bluesky
- Each notification gets one toast, not another after a reload or in a second tab
- Shows post content preview for likes and reposts
- Checks for new notifications every 30 seconds while a Bluesky tab is visible, once for all tabs
- Test mode to verify toasts are working

**Configuration:**
Enable in Settings → Notifications. **Toasts for watched threads and topics** turns off only
those, and leaves likes, follows and the rest. A reply in a watched
thread gets one toast, not one for each. Test mode shows your most recent notification on page load to verify the
feature is working.

**Replies, mentions and quotes in What's new** and **Likes, reposts and follows in What's new**
(both on by default) choose which of these the list in the status bar takes in, with toasts on or
off. With both and the toasts off, the script doesn't ask Bluesky for notifications at all. What it
has seen is kept in this browser for 7 days and isn't synced.


Author Timeouts
---------------

Temporarily hide posts from specific authors for a configurable duration.
Useful for taking a break from certain accounts without permanently blocking
or muting them.

**How to use:**
1. Press `!` on any post to open the timeout popup
2. Select duration (1 hour to 30 days)
3. Confirm to start the timeout

**Features:**
- Hides both posts and reposts from timed-out authors
- Timeouts sync across devices (when remote sync is enabled)
- View and manage active timeouts in Settings → Timeouts
- Timeouts automatically expire after the configured duration

**Configuration:**
Configure the default timeout duration in Settings → Timeouts.


AT Protocol Agent (beta)
------------------------

To enable additional functionality, such as automatic unrolling of threads and
showing post replies inline, you can generate a Bluesky [app
password](https://bsky.app/settings/app-passwords) and enter it into the
script's configuration dialog in the AT Protocol Agent section. This means the
script has access to do anything with your account for as long as the app
password is active, so you'll have to either trust that it's not doing anything
malicious or leave this functionality disabled.

Remote State Sync (beta)
------------------------

By default, read/unread state is kept in browser local storage using the
[GM_setvalue
function](https://www.tampermonkey.net/documentation.php?locale=en#api:GM_setValue).
To support persisting this state and potentially syncing between multiple
browsers, you can set up a cloud service to store the state using the
instructions [here](doc/remote_state.md).

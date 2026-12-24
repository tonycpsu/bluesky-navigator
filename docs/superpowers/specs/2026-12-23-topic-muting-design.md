# Muting trending topics

Status: on hold. [Tagging posts](2026-12-23-topic-tags-design.md) is built first; this document will then be
updated to use its tags instead of its own matching and collecting, and to add `M` on Home to mute
the selected post's topic. Date: 2026-12-23.

## Intent

The user wants to use the trending-topic data to effectively mute a topic from their other feeds.
Matching words was ruled out: too many false positives. So a post counts as being about a topic
only through signals tied to specific posts, starting from the ones Bluesky assigned to it.

## Goals

- Mute a trending topic with one click and see less of it in the Home feeds.
- Use every post-based signal: listed posts, their threads, quotes and shared links.
- A setting for whether matching posts are hidden or collapsed.
- Make mistakes easy to notice and undo.

## Non-goals

- Matching by words, or guessing with a language model.
- Silencing a topic completely. Posts with no link, quote or thread to go by get through.
- Muting on profiles, search, saved posts, post pages, notifications or topic pages.
- Carrying a mute over when a story returns as a new topic.
- Changing Bluesky's own muted words or accounts.

## Anti-goals

- Hiding posts with no way to see that it happened or why.
- Posts vanishing from under the reader, or the page jumping.
- Extra requests or slower feeds for people who mute nothing.

## What the data shows

Measured on 41 topic feeds (about 5,900 posts) saved on 2026-12-23.

- No listed post was a reply. 37% quoted another post and 31% had a link.
- Each topic was split in half by time, to see how many later posts the earlier half recognizes:
  8% quote a listed post; 15% with outside posts quoted by 3 or more listed posts; 19% with links
  shared by 3 or more.
- These signals matched other topics' posts 0.16% of the time, partly closely related stories.
- This measures Bluesky's own selection. How much of a real Home feed is caught isn't known.

## Approaches

1. Listed posts only: simplest and safest, lets the most through.
2. All signals, hidden, with a count that reveals them.
3. All signals, collapsed to one line each.

The user picked all signals, with a setting for hidden or collapsed.

## Behavior

Items marked _(call)_ are proposals the user can change.

### Muting a topic _(call)_

- Each topic in the Watched tab has a **Mute** button beside its bell. Muted topics move to a
  "Muted topics" section after "Topics you're watching", with an **Unmute** button and the number
  of posts muted on Home since the page loaded. They leave "Trending now".
- Muting a watched topic stops watching it, and watching a muted one unmutes it.
- Muted topics are left out of new-topic alerts.
- At most 10 muted topics.
- A muted topic ends as a watched one does. It keeps muting for 7 days after that, because feeds
  still show older posts, then it is removed.
- It needs the app password. Without a login the Mute button is shown disabled, with the reason.

### Which posts match

A post on a Home feed matches a muted topic when any of these holds. For a repost, the reposted
post is tested.

1. **Listed:** the topic's feed has included it since it was muted.
2. **Thread:** it is a reply whose thread root or parent is a listed post.
3. **Quote:** it quotes a listed post, or a post quoted by at least 3 listed posts.
4. **Link:** its link card or a link in its text is shared by at least 3 listed posts. Links are
   compared without query or fragment, except YouTube's video id. A bare home page and GIF hosts
   never count.

Only listed posts produce signals; a post that matched by signal doesn't, so a mute can't spread.

Never muted: the user's own posts, posts and threads the user watches, and the selected post while
it is selected. _(call)_

**Threads and groups** _(call)_

- When a post is muted, its author's own replies continuing that thread are muted with it, even if
  the feed shows them as separate posts.
- Posts the feed shows together as one group are muted together when the first one matches, even if
  that first post is already hidden for being read. If any post in the group is never muted, the
  whole group stays.
- When only a later post matches, only that post is muted. If it is drawn inside an unrolled
  thread, it is left alone.

### Hidden or collapsed

A setting, **Posts in muted topics**, with two choices: **Hide** (default _(call)_) and
**Collapse**. Changing it applies at once.

**Hide**

- The post is taken out of the feed. `j`/`k`, counts, the feed map and unread counts skip it.
- When any are hidden, the status bar says "12 in muted topics", separately from the filtered
  count. Clicking it shows them in place, each with a line above it, "Muted: Kerch Bridge attack".
  Clicking again hides them.
- The number covers only posts the mute alone hides, not ones also hidden as read or by a filter.
- Revealed posts are ordinary posts: `j`/`k` reach them and they can be marked read. Revealing also
  covers posts that load later, and lasts until the number is clicked again, the feed tab changes
  or the page reloads. _(call)_

**Collapse**

- The post becomes one line: "Muted: Kerch Bridge attack · @author · Show". **Show** opens it in
  place until the page reloads.
- `j`/`k`, counts and the feed map skip collapsed posts _(call)_. Show can be reached with Tab.
- A group collapses to one line, and Show opens all of it. A post opened with Show is
  an ordinary post again.

**Both**

- The line's tooltip says why it matched: "Listed in this topic", "Reply in a listed thread",
  "Quotes a listed post" or "Shares a link with the topic".
- Posts are never marked read by being muted.
- If every loaded post is muted, the feed says so instead of "You're all caught up", and loading
  more still works.

### Timing _(call)_

- Listed posts are recognized at once by post id, as read posts are. The other signals need the
  post's details, fetched up to 25 at a time, only while a topic is muted, once per post.
- **Nothing on screen or above it is taken away while reading.** Posts below the screen are muted
  as soon as they match. Others wait for something the user does: reloading, changing the feed tab,
  sorting, loading newer posts, or changing a filter or hide-read. Automatic updates, such as more
  posts loading or Bluesky redrawing a post, never remove one.
- The exception is a freshly loaded feed: until the user first scrolls, clicks or presses a key,
  matches on the first screen are muted as they are found.
- A post kept only because it was selected goes at the next such action after the selection moves.
- If a lookup fails, posts stay visible.

## Collecting

- Muted topics join the existing 10-minute rounds, after the watched ones. Muting reads the feed at
  once, which gives about 150 posts to start with.
- For each listed post, its address, quoted post and links are kept: up to 1,000 per topic, newest
  first. This stays on the device.
- The mute itself (topic id, name, when it was muted, ended or removed) syncs between devices like
  a watched topic. Each device collects its own posts.

## Settings

| Setting                                | Default |
| -------------------------------------- | ------- |
| Posts in muted topics: Hide / Collapse | Hide    |

It shows when **Trending topics** is on. Turning **Trending topics** off stops muting and shows
the posts again; the mutes are kept.

## Testing

- Unit tests: each signal, the threshold of 3, link comparison, no spreading, exemptions, ending
  and removal, merges, the 1,000-post cap, watch and mute excluding each other.
- End-to-end, in both modes: each signal; the count and reveal; Show; switching the setting;
  `j`/`k`; a post on screen isn't taken away; unmuting restores; a repost; a thread group; read state unchanged; a match arriving while reading; an author's own replies; a group with an exempt post; a feed
  where everything is muted; nothing requested when nothing is muted; works with hide-read and with a text
  filter.
- Existing feed, filter and topic-watch tests pass unedited.

## Left to the builder

From a check of the code, for the plan:

- Feed links carry handles and listed posts carry account ids, so looking up details needs handles
  resolved in batches, not one request per author.
- The status bar's filtered count is taken after filtered posts are removed, so it can't serve as
  the model for the muted count.
- Three places remove the `.filtered` mark by themselves (Bluesky redrawing a post, reply context,
  marking unread). Each must respect muting.

Names, exact markup and styling, how the collapsed line is attached to Bluesky's elements, and how
post details are shared with the lookup that already exists for self-replies.

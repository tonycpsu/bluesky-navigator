# Muting trending topics

Status: approved 2026-12-24. First written 2026-12-23, then updated to build on
[topic tags](2026-12-23-topic-tags-design.md), which already tell which topics a post belongs to.

## Intent

The user wants to use the trending-topic data to effectively mute a topic from their other feeds.
Matching words was ruled out: too many false positives. So a post counts as being about a topic
only if a tag says so.

## Goals

- Mute a trending topic with one key or click and see less of it in the Home feeds.
- Use every signal the tags have.
- A setting for whether muted posts are hidden or collapsed.
- Make mistakes easy to notice and undo.

## Non-goals

- Silencing a topic completely. Posts with no link, quote or thread to go by get through.
- Muting on profiles, search, saved posts, post pages, notifications, topic pages or feeds opened
  on their own page. Badges still show there.
- Muting a story that returns as a new topic.
- Changing Bluesky's own muted words or accounts.

## Anti-goals

- Hiding posts with no way to see that it happened or why.
- Posts vanishing from under the reader, or the page jumping.
- Extra requests or slower feeds for people who mute nothing.

## What is known

- On 41 saved topic feeds, half of a topic's posts recognized 19% of the other half by quotes and
  links, and other topics' posts 0.16% of the time. Listed posts and replies come on top.
- How much of a real Home feed is caught isn't known. With badges on, the Watched tab's "41 of 260
  posts tagged" line shows it for the user's own feeds: muting can't catch more than that.

## Approaches

1. Listed posts only: safest, lets the most through.
2. All signals, hidden, with a count that reveals them.
3. All signals, collapsed to one line each.

The user picked all signals, with a setting for hidden or collapsed.

## Behavior

Items marked _(call)_ are proposals the user can change.

### Muting and unmuting

- **`M` on Home** mutes the selected post's topic. If the post is in several, the topic menu opens
  to choose. If it is in none, a message says so; with badges off it says that `M` needs them, since
  topics that aren't muted are then not read. On profiles `M` still mutes the account.
- **The topic menu** (a click on a badge, or `#`) gets **Mute topic** / **Unmute topic**.
- **The Watched tab** gets a **Mute** button beside each topic's bell, and a "Muted topics" section
  with **Unmute** and the number of posts muted on Home since the page loaded. Muted topics leave
  "Trending now".
- Muting shows "Muted Kerch Bridge attack: 6 posts hidden" with an **Undo** button for 10 seconds,
  whether or not notification toasts are on. Undo also restores a watch that muting ended.
- Muting a watched topic stops watching it; watching a muted one unmutes it. _(call)_
- Muted topics are left out of new-topic alerts.
- At most 20 muted topics. _(call)_
- A mute ends by itself once a check finds that the topic's feed has listed nothing new for 7 days.
  _(call)_

### Which posts are muted

- A post on a Home feed with a muted topic among its tags, whatever the reason: listed, reply in a
  listed thread, quote, shared link, or its author continuing a tagged thread. For a repost, the
  reposted post counts.
- Never: the user's own posts, posts and threads the user watches, and posts that are also in a
  watched topic. _(call)_
- Posts the feed shows as one group are muted together when the first one matches, even if that one
  is already hidden as read, unless one of them is never muted. When only a later post matches, only
  that one is muted; inside an unrolled thread it is left alone. _(call)_

### Hidden or collapsed

A setting, **Posts in muted topics**: **Hide** (default _(call)_) or **Collapse**. A change applies
at once.

**Hide**

- The post is taken out of the feed. `j`/`k`, counts, the feed map and unread counts skip it.
- The status bar says "12 in muted topics", counting only posts the mute alone hides. Clicking it
  shows them in place, each under a line "Muted: Kerch Bridge attack"; clicking again hides them.
- Revealed posts are ordinary posts. Revealing lasts until the number is clicked again, the feed tab
  changes or the page reloads.

**Collapse**

- The post becomes one line: "Muted: Kerch Bridge attack · @author · Show". **Show** opens it until
  the page reloads. A group becomes one line.
- `j`/`k`, counts and the feed map skip collapsed posts; Show can be reached with Tab. _(call)_

**Both**

- The line's tooltip gives the reason, in the badge's words.
- Muting never marks a post read.
- If every loaded post is muted, the feed says so instead of "You're all caught up", and loading
  more still works.

### Timing

- Muting a topic, unmuting and Undo apply to the whole feed at once, and the post at the reader's
  place stays where it is. If the selected post is muted, the next one that is shown is selected.
- A post recognized later, while the user reads, is muted at once only if it is below the screen.
  One on the screen or above it goes at the next reload, feed change, sort, load of newer posts,
  or change of a filter or hide-read. Bluesky loading more or redrawing a post is not such a moment.
- Until the user first scrolls, clicks or presses a key on a fresh feed, matches on the first screen
  are muted as they are found.
- If a lookup fails, posts stay visible.

## Reading and storing

- Tags are collected while badges are on or a topic is muted. With badges off only the muted topics
  are read and no badge is shown. With nothing muted and badges off, nothing is read or stored.
- A topic is read right after it is muted, then about every 30 minutes, ahead of the other topics
  read for tags, also when it is off the trending list.
- With badges off, that is about 0.2 MB an hour per muted topic, plus lookups of the posts loaded.
- Muted topics are kept in the collection until the mute ends. Turning badges off deletes only the
  other topics.
- The mutes themselves (topic, name, when muted, removed and last seen active) are stored like watched
  topics and sync between devices when remote sync is on. Each device collects its own posts.
- Works without an app password, as tags do. With one that fails, only listed posts are recognized,
  from what was collected before.
- Turning **Trending topics** off shows all posts again; the mutes are kept.

## Settings

| Setting                                | Default |
| -------------------------------------- | ------- |
| Posts in muted topics: Hide / Collapse | Hide    |

In the Topics section, shown while **Trending topics** is on.

## Testing

- Unit: exemptions, groups, several topics, a mute ending, merges between devices, watching and
  muting excluding each other, collecting with badges on and off.
- End-to-end, in both modes: `M`, the menu, the Watched tab and Undo; each reason; a repost; a group
  with an exempt post; the count and reveal; Show; switching the setting; `j`/`k`; a match arriving
  while reading; a feed where everything is muted; hide-read and a text filter; read state
  unchanged; signed out; nothing requested when nothing is muted and badges are off.
- Existing feed, filter, tag and topic-watch tests pass unedited.

## Left to the builder

From a check of the code, for the plan:

- `tagService.isEnabled()` now means both "collect" and "show badges"; muting needs them apart.
- The collection drops topics 7 days after their last new post; muted ones must be exempt.
- The status bar's filtered count is taken after filtered posts are removed, so it can't be the
  model for the muted count.
- `.filtered` is taken off in several places (`filterItems`, reply context, marking unread, Bluesky
  redrawing a post). Each must respect muting, so one function should decide.

Names, markup, styling, and how the collapsed line is attached to Bluesky's elements.

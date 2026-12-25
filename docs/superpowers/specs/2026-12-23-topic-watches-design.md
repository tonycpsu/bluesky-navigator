# Watching trending topics

Status: approved, then changed so watching pins a topic. Date: 2026-12-23.

## Intent

Bluesky's web app lists 10 trending topics and forgets them once they drop off. The user wants
to keep following the discussion on a topic after that, and be notified of new posts "as long as
it's not a firehose". They also want to hear about topics that start trending.

## Goals

- Watch a trending topic and keep following it until its feed dries up, on or off the list.
- Watching pins a topic: it stays in the Watched tab until the user stops watching it.
- Report new posts as digests, never one toast per post.
- Alert right away on new topics that match the user's filters; collect the rest into one hourly
  digest.
- Read a topic's new posts in the Watched tab.

## Non-goals

- "New" badges or `]` on Bluesky's own topic pages.
- Following a topic by search after its feed ends.
- Bells on Bluesky's sidebar or topic pages.
- Liking or replying from the list. Opening a post goes to its thread.

## Anti-goals

- A stream of toasts, however many topics are watched.
- Any change in how thread watches behave.
- Posts from accounts the user has muted or blocked.

## What Bluesky provides

Checked against the live public API on 2026-12-23.

- `app.bsky.unspecced.getTrends?limit=25`: 25 is the maximum, with no paging. Fields: `topic`
  (id), `displayName`, `description`, `link`, `startedAt`, `postCount`, `status`, `category`,
  `actors`. Statuses seen: trending, saturating, cooling, stale. Categories seen: politics,
  entertainment, science-tech, culture, business, other. Others may exist.
- Each topic is a feed, `at://did:plc:qrz3lhbyuxbeilrc6nekdqme/app.bsky.feed.generator/<topic>`,
  read with `app.bsky.feed.getFeed`. It holds about 150 posts over two pages of 100, not in date
  order. The four feeds inspected held no replies.
- Most topics had 10-70 posts from the last hour in that window; one had 106.
- Feeds outlive the list. Of 12 topics that had dropped out earlier, 8 had posts from the last
  100 minutes and 4 had none for 7-14 hours. Feeds last updated on Dec 21 still loaded; one from
  Dec 16 returned `UnknownFeed`. A made-up id returns `InvalidRequest`, "could not find feed".
- Four topics entered the top 25 in about 35 minutes (one small sample).
- These endpoints are `unspecced` and may change without notice.
- Both work without a login. Logged-out responses carry no mute or block information.

## Approaches

**Where new posts are read** (the user picked 1):

1. **A list in the Watched tab.** Only new posts, newest first. Quick to scan and simplest to
   build; no liking or replying in place.
2. Bluesky's topic page with badges and `]`. Full posts, but new ones are scattered through an
   undated, lazily loaded page. Most work, most fragile.
3. Both, in stages.

**Structure:** topics get their own records and checker beside `src/watch/`, reusing toasts,
the Watched tab and remote sync. Extending `WatchService` was rejected because it assumes a post
with replies throughout. Search was rejected because it needs a login and is untested.

## Behavior

### Decided by the user

- Busy topics send a digest every few hours; slower topics alert when there is something new.
- New topics matching filters always alert. The rest go into an hourly digest.
- New posts are read in a list in the Watched tab.
- Watching a topic pins it, so it stays after it drops out of the top 25. The bell is the only
  control; there is no separate pin.

Items marked _(call)_ below are proposals the user can change.

### Checking _(call)_

- Every 10 minutes, only while a Bluesky tab is visible, as with thread watches.
- One round: one `getTrends` request, then each watched topic (up to two feed pages), one request
  at a time with a 2-second gap.
- Tabs share the last round's time in GM storage, so only one tab runs each round.
- With the app-password login, requests use it, and posts by muted or blocked authors are
  dropped. Bluesky itself leaves these out of the feed, without saying so. For posts stored before
  the author was muted or blocked, the script asks for the authors' profiles
  (`app.bsky.actor.getProfiles`, 25 per request, answers kept for 10 minutes) before every digest
  and when a topic is expanded or shows more, and hides the posts for good. If that check fails,
  the digest waits for the next chance.
- Without a login, the public API is used, posts labeled `!no-unauthenticated` are dropped, and the
  panel says that mutes and blocks can't be applied.
- If a login is set up but failing, the round is skipped, as thread watches do, and the panel says
  so. It never falls back to the public API, which would let muted or blocked accounts through.
- Posts collected on a device without a login are flagged. A device with one hides them until its
  own check confirms the author isn't muted or blocked.
- An error skips that topic until the next round. A rate-limit response ends the round.

### New posts in a watched topic _(call, except the digest itself)_

- Posts from before the topic was watched are recorded silently, never reported.
- A post is new if its URI is unknown and it was indexed after the topic was watched. Older posts
  that surface later are recorded silently.
- **Busy** means 10 or more of the topic's posts were indexed in the last hour.
- A topic is due when it has unreported posts and its last toast (or the start of the watch) was
  at least 3 hours ago if busy, 1 hour if not.
- When any topic is due, one toast covers it and every other topic due within 30 minutes. It
  shows up to three topics with their counts and the most-liked new post of the first, then
  "and N more topics".
- Digests are shown after a round, and also when the page becomes visible and once a minute, so
  that a short visit doesn't miss them. One tab at a time does this.
- If a round is due or running, in any tab, the digest waits for it, for at most 25 seconds, so
  that it covers the posts made while the user was away. After that it covers what is stored. Rounds
  read topics that are due for a digest first.
- After time away, everything unreported arrives in that same single toast.
- Clicking the toast opens the Watched tab with the first topic expanded.
- Posts already seen in the list are not reported.
- Just before a toast, the topic's synced record is read again so another device's digest isn't
  repeated. If sync is unavailable the toast is shown anyway; a rare duplicate is acceptable.

### When a topic ends _(call)_

- It ends when a successful check finds its newest post is over 24 hours old, or the feed no
  longer exists. A network error never ends it.
- It stays in the list as "Ended" with its last posts, and is never removed automatically: only
  "Stop watching" removes it. Unreported posts still get their toast. Ending causes no toast of its own.
- For 7 days after ending, a topic is checked once an hour. If new posts appear, the watch resumes
  and reports them. After that it is checked again only if it returns to the top 25. In a merge, the copy with the later newest post decides whether it has
  ended.
- Falling off Bluesky's list never ends a watch or removes the topic.

### New-topic alerts

- A topic is new the first time its id appears in the top 25. Ids are remembered for 30 days, so
  a returning topic isn't new. The first check is silent _(call)_.
- **Filters** _(call)_: a keyword list and a category list. A topic matches if any keyword appears
  as a whole word or phrase in its name or description, ignoring case, or its category is listed.
- Matches alert at the next check. More than three at once become one toast.
- Non-matches collect into one toast an hour: the five highest-ranked by name, then a count. An
  hour with none sends nothing. A topic that has been off the list for 24 hours is dropped from it. With no filters set, every new topic goes here.
- Topics already being watched are left out.
- Clicking opens the Watched tab at the trending list.

### The Watched tab

```
Threads   (as today)

Topics you're watching
 ▾ Kerch Bridge attack          38 new   cooling   [stop]
     @author · 12m  Satellite images show the damaged…  ♥ 412
     @author · 25m  Rail traffic is still suspended…    ♥ 57
     Open topic page →
 ▸ Opposition to data centers    6 new   off the list

Trending now
 1  Russo brothers on Avengers   New   entertainment   [bell]
 2  ICE arrests of US citizens         politics        [bell]
 …25
```

_(call)_ for the details:

- Expanding a topic marks the posts it lists as seen. They stay listed, dimmed, for 24 hours (once a
  topic has ended, until it is no longer watched), so
  opening one and coming back loses nothing.
- Up to 50 posts are listed, unseen first, then "and N more", which lists the next 50. Posts not
  listed yet stay unseen.
- "New" in Trending now means the topic first appeared since the tab was last opened.
- The Notifications badge and the Watched tab's count stay threads-only. Topic counts would
  swamp them.
- At most 20 active watched topics, and 50 including ended ones; the bell explains the limit.
- Watched topics with unseen posts come first, then by newest post, with ended ones last.

### Settings _(call)_

| Setting                                                             | Default |
| ------------------------------------------------------------------- | ------- |
| Trending topics (the two sections and topic watches)                | on      |
| Alert on new trending topics (filter matches and the hourly digest) | off     |
| Topic keywords, comma-separated                                     | empty   |
| Topic categories, comma-separated                                   | empty   |

New-topic alerts default to off because the script has other users, who would otherwise start
getting hourly toasts after an update. Toasts also need the existing **Toast notifications**
setting; the lists and counts work without it. The Watched tab is available when either
**Watch threads** or **Trending topics** is on.

## Data

- `topicWatch` record: topic id, name, category, `watchedAt`, `updatedAt`, `removedAt`, `clearedAt` (the last time it was stopped, so an old copy can't come back after a rewatch), `endedAt`,
  `lastAlertAt`, `lastNewestAt`, `known` (up to 1,000 URIs, newest kept), `posts` (up to 200, each with
  author, text, time, likes, when it was seen, and whether it was reported or is unfiltered).
- Watched topics sync between devices in their own remote table, with tombstones for 30 days and
  the same merge-on-write approach as `WatchStore`. In a merge, seen and reported win. Uploads are
  split into requests of at most 10 records and 500,000 bytes, and changed like counts or author
  profiles alone cause none.
- Remembered topic ids and the hourly timer stay on each device _(call)_, so two devices in use
  at once can both alert on a new topic.
- Remote and API text is untrusted: escape it, and pass links through `safeAppPath`.

## Testing

- Unit tests with injected time: new-post detection, busy/slow timing, combining, ending, merges,
  filter matching, the hourly digest, returning topics.
- Fake-Bluesky support for `getTrends` and topic feeds, whose contents tests can change.
- End-to-end tests: watch from the list, a watched topic that leaves the top 25 stays listed and
  still reports, digest toast, expand and seen, ended topic
  that resumes, filter match, hourly digest, failed login, back from an opened post, two tabs giving one toast, muted author dropped.
- Existing thread-watch tests pass unchanged.

## Left to the builder

Module and function names, markup and styling in line with the Watched tab, exact wording, and how
much of the store and remote code to share.

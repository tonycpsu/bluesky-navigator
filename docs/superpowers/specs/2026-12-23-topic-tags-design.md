# Tagging posts with trending topics

Status: approved. Date: 2026-12-23. Builds on
[watching trending topics](2026-12-23-topic-watches-design.md). Comes before
[muting trending topics](2026-12-23-topic-muting-design.md), which will use these tags.

## Intent

The user wants to mute topics from their feeds, and asked for this step first: recognize which
trending topic a post belongs to, and optionally show it as a badge. Tags make the recognition
visible, so its reach and mistakes can be judged on a real feed before anything is hidden.

## Goals

- Work out which trending topics a post belongs to, from post-based signals only.
- An optional badge on tagged posts.
- One shared piece that muting, and later features, can ask "which topics is this post in, and why?"
- Show how much of the user's feed is tagged.

## Non-goals

- Muting, hiding, sorting or filtering by topic. Those come later.
- Matching words, or topics Bluesky doesn't list as trending.
- Saving tags on posts. A tag is worked out from what is known now.

## Anti-goals

- Any extra request when tags are off.
- Badges that make the feed jump or crowd posts.

## What the data shows

Measured on 41 topic feeds (about 5,900 posts) saved on 2026-12-23.

- With each topic split in half by time, the earlier posts recognized 19% of the later ones through
  quotes and shared links; 0.16% of other topics' posts matched wrongly, partly related stories.
- 5% of listed posts were in two topics, none in more.
- One topic's feed page is about 70 KB compressed. All 25 topics, both pages, is roughly 2.5 MB.
- Kept compactly, a listed post takes about 165 bytes.
- 18 of the 25 topics seen in the afternoon were still listed about five hours later.

## Approaches

1. **Read every trending topic on a slow timer and tag as posts load (chosen).** Tags are ready when
   a post appears, and collecting starts when a topic does, which later makes muting better.
2. Look a post up only when asked. No steady cost, but no badges, a wait each time, and posts that
   have left the 150-post window are missed.
3. Tag only watched topics. Cheap, but shows little and doesn't help find what to mute.

The user asked for tags on posts in general, which rules out 2 and 3.

## Behavior

Items marked _(call)_ are proposals the user can change.

### Which posts get a tag

A post is in a topic when any of these holds. For a repost, the reposted post is tested.

1. **Listed:** the topic's feed has included it.
2. **Thread:** it is a reply whose thread root or parent is a listed post.
3. **Quote:** it quotes a listed post, or a post quoted by listed posts by at least 3
   different accounts.
4. **Link:** its link card or a link in its text is shared by listed posts by at least 3 different
   accounts. Links are compared without the fragment, and without the query when the last part of the
   path already identifies an article: a title of three or more words, or a number of six or more
   digits. A script such as `story.php` needs both. Otherwise the query counts, apart from tracking
   and sharing parameters. All forms of a YouTube video's link are the same, and a web.archive.org
   copy is the same as the page it copies. Bare home pages, profile and channel pages, and GIF hosts
   never count.

Only listed posts produce signals; a post tagged by signal doesn't. An author's own replies
continuing a tagged post's thread get its tags too. A post can have several topics, listed ones
first, then by the topic's rank.

### Collecting _(call)_

- Every trending topic is read every 30 minutes, in the existing rounds: a visible tab, one tab at a
  time, one request at a time. That is about 5 MB an hour while Bluesky is open and
  visible. Lookups of the posts in the user's own feeds come on top of it.
- Watched topics are still read every 10 minutes and feed the same collection.
- Up to 500 posts are kept per topic and 20,000 in all (about 3.3 MB). A topic is kept for at most
  7 days after it was last listed or updated. When space runs out, whole topics that left the list
  longest ago go first. Topics still on the list keep their posts.
- The collection stays on the device and is shared by its tabs. Turning the setting off deletes it.

### The badge _(call)_

- A small pill on a line of its own at the top of the post, above "Reposted by", the author and the
  time. It reads `Kerch Bridge attack`, with `+1` when there are more topics.
- The line makes a tagged post slightly taller. It never narrows the name, handle or time. Only a name
  longer than the whole line is cut off, with an ellipsis.
- In an unrolled thread, the first post carries the badge; later posts show one only if their topics
  differ.
- Listed posts have a solid outline. Posts recognized by a signal have a dashed one, so guesses can
  be told from Bluesky's own assignments.
- The tooltip gives each topic's full name, its summary and the reason: "Listed in this topic", "Reply in a listed
  thread", "Quotes a listed post", "Shares a link with the topic" or "Continues a tagged thread".
- Clicking it opens a small menu: the topic's name and description, **Watch** or **Stop watching**,
  and **Open topic page**. A click never opens the post, selects it or marks it read.
- Badges appear on Home feeds, profiles, saved posts, other feed and list pages, and post pages,
  including the posts of an unrolled thread and sidecar replies, and on
  Bluesky's own topic pages, where a missing badge would look like a fault.

### How much is tagged _(call)_

The Watched tab's Trending now section says, for the posts loaded on Home since the page opened:
"41 of 260 posts tagged: 25 listed, 9 by thread, 4 by quote, 3 by link". Each post counts once, under its
first reason; continued threads count as thread.

### Settings

| Setting                    | Default                                     |
| -------------------------- | ------------------------------------------- |
| Show topic badges on posts | off _(call)_, because of the extra data use |

It shows when **Trending topics** is on. Collecting runs only while this is on. Later, a muted topic
will also turn it on.

### Lookups

- Listed posts are recognized at once by post id. Other signals need the post's details, fetched up
  to 25 at a time, once per post, only while tags are in use. Feed links carry handles while listed
  posts carry account ids, so handles are resolved in batches, never one request per author.
- Without the app password the lookups go to Bluesky's public service, with no credentials. With one
  whose login fails, nothing is looked up.
- If a lookup fails, the post has no tag, and is tried again with a later load.
- When new topic posts come in, posts on the page are tested again without new requests.

## Testing

- Unit tests: each signal, the threshold of 3, link comparison, no spreading, own replies, several
  topics, the caps and expiry, two tabs writing at once.
- End-to-end: a badge for each signal; the menu and that a click does nothing else; several topics;
  a repost; an unrolled thread; a badge surviving Bluesky redrawing a post; badges off means no
  requests; the count line; the badge's line above the name and
  "Reposted by", changing nothing else in the header; a long name cut off; a digest not delayed by trending reads; 375 px wide, light and dark.
- Existing tests pass unedited.

## Left to the builder

From a check of the code, for the plan:

- The full worst case, 20 watched and 25 trending topics at two pages each, is about 91 requests, or
  4-5 minutes. It fits the 10-minute claim.
- Watched topics are read first and their alerts run before the trending topics are read, so digests
  aren't delayed. Clicking a bell goes ahead of the trending reads too.
- When each trending topic was last read is stored, since rounds are often cut short; the ones read
  longest ago go first.
- Looking up 260 posts takes about 22 requests.

Names, markup and styling, where the collection is stored (it is up to about 3.3 MB, so not in one
value rewritten on every change), and how post details are shared with the existing self-reply
lookup.

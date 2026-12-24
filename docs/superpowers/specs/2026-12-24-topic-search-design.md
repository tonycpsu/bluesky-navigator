# Finding more posts in watched topics

Status: approved 2026-12-24.
Builds on [topic watches](2026-12-23-topic-watches-design.md) and
[topic tags](2026-12-23-topic-tags-design.md).

## Intent

A topic's feed stops at about 150 posts, however many Bluesky counts. The user wants more of the
discussion in the topics they watch, without the false positives of matching words.

## Goals

- List new posts that quote a watched topic's posts or share its links, marked as such.
- Optionally, list new replies to its posts.
- Keep the digests as rare as they are now.

## Non-goals

- Searching topics that aren't watched, or changing which posts get badges. A post found by search
  gives no signals of its own.
- Searching by words, or by the topics authors now declare on posts (1 of 976 posts had one).
- Getting every post Bluesky counts. Nothing returns those.

## What Bluesky provides

Checked live on 2026-12-23 and 24. `app.bsky.feed.searchPostsV2` takes filters without any words:

- `embeddedAtUris`: posts that quote any of a list of posts. Up to 51 were passed at once.
  Signed in, 662 of the 664 quotes it reported for 7 topics were returned, in 12 requests.
- `urls`: posts that link to any of a list of pages.
- `threadRootUri`: a thread's replies, nested ones too; one thread per request.
- `sort=recent` gives the newest first. `since` is refused together with `embeddedAtUris` or `urls`.
- Signed in, all pages can be read. Signed out, it works at `api.bsky.app` (not at
  `public.api.bsky.app`), but only the first page of 100.
- Signed in, every author in 712 results had a `viewer`, so mutes and blocks can be told. None of them
  was muted or blocked, so a marked post hasn't been seen.
- Quotes about doubled the busiest topics (148 to 270, 145 to 289) and added 5-16 to quiet ones.
- Links that 3 accounts in a topic share were on topic in all 17 cases found, by a look at three
  posts each. Most had 3-46 posts, two had 289 and 1,192. Popular links are therefore not a sign of
  a general page. Some of the posts are only the link, or lists such as "Top 10 most-shared articles".
- The topic feeds themselves change about every 10 minutes, so reading them more often gains little.

## Approaches

1. **Search from the watched topics' own posts (chosen).** Few requests, and every post found has a
   concrete tie to the topic.
2. Search every trending topic. Rejected: only watched topics list posts, and badges already
   recognize quotes, links and replies as posts load.
3. Read the feeds more often. Rejected: 10-minute reads missed nothing in 20 of 25 topics.

## Behavior

Items marked _(call)_ are proposals the user can change.

### Searching

- After a round has read all watched topics' feeds, each active one is searched: once for quotes of
  the posts its feed lists that have any, and once for the links that listed posts by at least 3
  accounts share. A topic with neither is not searched. The 2-second gap between requests stays.
- A search reads pages until one reaches the time of the topic's last complete search, less 10
  minutes for posts that are indexed late, and at most 3 pages _(call)_. Usually that is one page.
- With the login, requests use it, and posts by muted or blocked accounts are dropped exactly as for
  the feed. Without an app password only the first page is read, from `api.bsky.app`.
- If a search fails, the topic keeps what its feed gave. After an "invalid request" or "forbidden"
  answer, searching stops until the page is loaded again, as the call may have changed.
- An ended topic isn't searched. Posts found by search never keep a topic from ending, or resume it.

### Which posts count

- As with the feed: only posts indexed after the topic was watched, each once.
- Skipped _(call)_: posts that share a link without any words of their own, and posts that link to
  more than 3 different pages.
- A post that is in the feed too is an ordinary one, with no mark.

### In the Watched tab and digests

- The list shows them among the others, newest first, with a small label: **Quote**, **Shared link**
  or **Reply**.
- They count as new posts, and toward a topic being busy, so a topic with many of them moves to a
  digest every 3 hours instead of getting more toasts.
- The post shown in a digest is one from the feed if there is any _(call)_.
- A digest covers what has been found when it is shown. It doesn't wait for searches.
- Digests are at least 9 minutes apart, also across tabs and synced devices, as searches bring in
  posts over some minutes. What is due sooner comes in the next one.
- A topic stores up to 200 posts. When there are more, they go in this order _(call)_: hidden ones;
  ones seen more than a day ago, which are no longer listed (an ended topic still lists them, so
  there they don't count as such); posts found by search; other listed ones. The oldest go first.

### Settings _(call)_

| Setting                              | Default |
| ------------------------------------ | ------- |
| Find more posts in watched topics    | on      |
| Include replies to the topic's posts | off     |

Both are in the Topics section. With replies on, each check reads the threads of up to 5 listed
posts whose reply count grew the most since the last check, one page each.

## Cost

One or two more requests per watched topic every 10 minutes, and up to 5 more with replies on. With
20 watched topics a round takes up to about a minute and a half longer, or five minutes with replies.
Tag reads and digests come before the searches of a round, so neither waits.

## Data

- A stored post gets an optional `via`: `quote`, `link` or `reply`; none for a listed one. In a
  merge, a copy without it wins. Older versions of the script ignore it.
- A topic record gets `searchedAt`, the start of its last complete search. In a merge, the later one
  wins.

## Testing

- Unit: where paging stops, the page limit, late posts, skipped posts, a post first found by search
  and then listed, what is dropped at 200 posts, ending, merges with older records.
- Fake Bluesky: `searchPostsV2` with the three filters, refusing `since` with them, and refusing a
  second page signed out.
- End-to-end: a quote, a shared link and a reply listed with their labels and in the digest; muted
  authors left out; search failing; signed out; both settings off means no search requests.
- Live, read-only: a signed-in check that mutes and blocks are reported in search results, before
  relying on it.

## Left to the builder

Names, where the code lives, the look of the labels and the exact wording.

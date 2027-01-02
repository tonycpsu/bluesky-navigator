# Posts in the topics bar

Asked for: "adding a second line to the topic bar that scrolls N posts in the topic but i'd want them
to be the most on-topic / interesting ones not just the most widely shared or liked". Later: "a lot of
times the topic is evolving and becomes about different things than what Bluesky's summary says".

"(call)" marks choices made while building this; the rest was approved.

```
↗ Musk's plan for automated factories  A reporter's claim that Elon Musk…     🔔 🚫 ×
  Source · Eric Lipton: Get ready folks....Musk owns a robotics company…
```

## Approaches

- **A. Every post of a topic before the next topic (chosen).** The responses make sense right after
  the source. Topics stay longer; the list (`t`) is there for a quick overview.
- B. One post per visit. Topics go on nearly as fast as without posts, but the source and its
  responses are minutes apart.

What to prefer: explaining posts, conversation, or both. **Both (chosen)**: first the post most
others respond to, then the liveliest responses.

## The line

- **Setting:** "Posts of each topic" (`topicsBarPostsPlace`), none by default: no line, no requests, the
  old height; and "Posts per topic" (`topicsBarPosts`), 1 to 5. See "Beside the feed". The line goes
  wherever the topics bar is.
- **Timing:** each post stays for "Seconds per topic". It is cut at 200 characters and scrolls once to
  its end, with the waits of descriptions. The next topic comes after the last post.
- **The top line** stays at the end of its description meanwhile. **(call)**
- **Held** by whatever holds the topic, and while the post shows in full.
- **In full:** the mouse or the keyboard focus brings the whole post, as in What's new, to like, repost
  and play there. Escape closes it. With the keyboard its buttons can't be reached. **(call)**
- **Click:** the post's page. Clicks with Ctrl and the like are the browser's.
- **No posts:** the line keeps its height. Posts that come late appear then, and nothing waits for
  them.
- **Likes and replies aren't shown:** the post in full has them. **(call)**

## Beside the feed

Asked for: "The right side on desktop is empty, and could possibly fit a preview of the current post in
the topic bar", and after a trial: "make it optional. user should be able to show just topics, posts
underneath scrolling, posts on right side, or both. make it clear visually that the post preview when
shown is related to the topic bar".

- **Settings:** "Posts of each topic": None (default), Below the topic, Right of the feed, Both. "Posts
  per topic" is 1 to 5, 3 by default, and shows only with one of the last three. Settings from 1.0.110:
  1 or more is Below the topic with that number, 0 is None.
- **Small at rest:** in small type, no higher than the page's header, so that the sidecar fits below it. A
  quote or link card is below the text at full width, photos and videos are at the right, and lines are
  never cut in half. Its height depends on neither the post nor the scroll position. A topic without posts
  leaves its place empty, so that nothing moves.
- **Open** under the mouse, or with the keyboard focus on the line: the whole post with its buttons, over
  the sidecar. The bar waits meanwhile. The pop-up of the line doesn't come as well.
- **Color:** the bar and the post share a gray surface of their own, with a darker outline and text of
  higher contrast. Blue is for the selected post.
- **Related to the bar:** it has the topic's name with the trending icon in the link color, and the mouse on
  one lights up the other. With the bar at the top of the page both are one surface: the lines of the bar
  end at the feed's edge, the post begins at the window's top edge, and the bar's lower line runs on
  around it.
- **Right of the feed only:** the bar has one line, and the dots are in the post. A long post stays for
  50 ms per character if that is longer than "Seconds per topic": it doesn't scroll, which would give it
  that time **(call)**.
- **No room** (under about 280px beside the feed, phones, Messages): as None, without requests, or with
  Both the line alone.
- A change fades, or is at once with reduced motion.
- For screen readers it isn't there, as the pop-up; with Right of the feed only, the keyboard can't open
  it **(call)**.

## Which posts

Bluesky gives no relevance, and lists a topic's posts about by likes. Of up to 100 posts of its feed:

1. **First** the post at least 4 accounts quote, or the article at least 5 link to, whichever has more;
   each counts half after 4 hours **(call)**. "Source" if it is from within 6 hours of the topic's
   start, else "Most quoted", or "Shared article". Without one, the post that tells most about the
   topic, if 40% of the posts have 2 words of its name and description **(call)**. Else none, as for
   memes.
2. **Then** by replies, quotes and bookmarks for the likes, by reactions for the author's followers, and
   by how well they fit. One per author, none that says the same as another, none under 60 characters.
3. **Fit** is by words that many posts of the topic have and few others. What others have is known
   from the topics read before and the names and descriptions of all that trend, so no topic is read
   just for that. **(call)**

Left out: posts with labels (content warnings), authors in a timeout and, with an app password, those
muted or blocked, also of quoted posts. People the reader follows get a small boost. Filter rules
don't apply: they work on posts on the page. **(call)**

## Topics that are renamed

Within 11 minutes "Reported US MOAB Iran strike" became "Saeed Jalili reportedly killed", while nearly
all of its posts stayed about the bomb. Decided:

- **Cover both.** With enough new posts about the name as it is now, one of those comes first, then the
  source and the responses. With few, it starts with the main discussion. "Posts per topic" is the
  total; with 1, the post about the name wins, as it is what the line above says **(call)**.
- **Enough** is 5 accounts and 10% of the posts of the last 2 hours, and at least twice the part it is of
  those before **(call)**. A post is about the name if it has half of its words (2 at least), or one of
  them and 3 with those of the description. In the saved data of the example that is 4 of 65, so it
  starts with the bomb. None of the other 24 topics there changes by this.
- **Words of the name and description** count more only as far as the posts have them: fully from 10%.
- **The earlier name** is shown after the new one, before the description: "· earlier: Reported US MOAB
  Iran strike". It scrolls with the description, so the name stays readable. Also with 0 posts.
  - For 6 hours after the change **(call)**. Of several, the one the topic had longest **(call)**.
  - Not for other wordings: names with over half of the shorter one's words in common are about the
    same subject **(call)**.
  - From the script's own reads every 10 minutes, so names in between, or while no tab was open, are
    missed. Kept in the trend memory until 6 hours after the topic left the list, for 200 topics at most.
  - Not in the list of topics, whose rows have little room. **(call)**
- **Picks again:** after such a change the posts are read again; the old ones stay until then.

## Keys

Asked for: "add keybindings for navigating next/prev topic in topic bar and next/prev post in the
topic".

Decided after trying others: "use [ and ] for next topic, { and } for next post. existing [ and ]
behavior in watched thread should go to < and >. have ] advance to next topic when on last post and [ to
previous when on first post", and then "changing my mind: [ and ] advance posts, { and } advance
topics".

- **`]` / `[`** go to the next and previous post, with "Posts of each topic" on.
- **`}` / `{`** go to the next and previous topic, around the ends, at its first post.
- **`]` after the last post** goes to the next topic. **`[` before the first** goes to the last post of the
  topic before, if its posts are there; otherwise that topic starts as usual, and stays at its first
  post once they come **(call)**. A topic without posts, or whose posts aren't there yet, is passed
  like one with a single post **(call)**.
- **`>` / `<`** go to the next and previous new reply of a watched thread, in place of `]` / `[`, with the
  topics bar on or off. Without it the other four do nothing.
- They go by what the key types, so they work on other keyboards, also with AltGr.
- On every page and from What's new and the list, not while typing or in a dialog.
- What comes has its full time, and is held if the line is. The previous one comes from above.
- Held down, they step about twice a second. **(call)**
- Topics passed aren't read: posts are asked for once the reader has stayed half a second. **(call)**
- The post shown in full goes along.
- German keyboards for the Mac type these with Option and a digit, which applies a filter rule, as
  before: there `]` and `[` didn't go to new replies either. `>` and `<` have a key of their own.

## Where the reader is

Asked for: "add a visual indicator of position in list of topics and posts like dots or bars or something
suitable". The look is a **(call)**:

- **Topics:** a short thin bar for each at the right end of the line, before the buttons, also without
  posts. The current one is taller and has the accent color. In windows up to 800px there are none,
  nor the buttons beside them: the text needs the room, and the list of topics has the buttons. "Source" and
  the like are icons there, and "new" is a dot.
- **Posts:** a small ring for each at the right end of theirs, the current one filled.
- They sit still while the text rolls and scrolls, and change at once. The room for posts is that of the
  most there can be, so the text keeps its place from topic to topic.
- None for a single one. Nothing to press, and hidden from screen readers. New topics aren't marked there:
  the line says "new".

## Requests

One for the feed and up to 4 for the accounts, for the topic shown and the next one only, kept for 10
minutes. None while the tab is hidden or after a 429. A failed read is made again after a minute at the
earliest.

## Left to do, if wanted

- Posts muted or blocked within the 10 minutes stay until the next read.
- It can't tell wit, accuracy or insight.

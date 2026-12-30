# New trending topics as rows in What's new

Asked for: "expand individual topics within the 'x new topics' heading. allow watch and ignore on
them". Extends the notification bar's designs of 2026-12-29 and 2026-12-30. "(call)" marks choices
made while writing this.

## Behavior

```
▾ ↗ 2 new trending topics                                    Mark all
    Comet            A comet visible to the naked eye     30m  🔔 🚫 ×
    Bake off final   The winner of this year's final      35m  🔔 🚫 ×
```

- The heading has a row for each topic, newest first, 10 at first with "Show more". It starts
  expanded, and collapses and expands as the others do, with `←`, `→` and its arrow. Collapsed it
  names the topics, as it does now; expanded it doesn't. **(call)**
- A row has the topic's name, its description if known (else its category), and how long ago it was
  found.
- **Watch:** the bell, or `w`. It is filled then, the row stays, dimmed, until the list closes, and
  no longer counts as new. Pressed again it stops watching. At the limit of watched topics it says so.
- **Mute:** 🚫, or `M`. The button's tooltip is "Mute topic", and screen readers hear "Mute topic:
  Comet". It does what "Mute topic" does elsewhere, with its message and Undo. The row goes, and
  Undo brings it back.
- **Ignore:** `×`, or `x`. Only the row goes; the topic isn't announced again. Nothing is muted.
- `Enter`, or a click on the row, opens the topic's page, and the row is done with, as is the case
  when the trending list is opened. A click on the heading still opens that list. **(call)**
- Coming to a row marks nothing: there is no post to read. The button in the bar and the count follow:
  the line counts as one while any topic is new, as now.
- As the list closes, topics watched or muted are done with: they aren't new again when that ends.
- "Mark all" on the heading, and 24 hours, clear the rows as they clear the line now.
- On narrow screens all there is to tap is at least 40px high; the description gives way first.

## Data

The announced topics (`bluesky_navigator_topic_announced`) gain an optional `description` and
`category`, cut to 200 characters, from the trend as it is announced. They stay in this browser.
Entries from before have neither.

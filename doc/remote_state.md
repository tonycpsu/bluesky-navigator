Remote State Sync (beta)
========================

Bluesky Navigator supports syncing read/unread article state to a remote server,
and potentially between multiple browsers.

Right now, [SurrealDB](https://surrealdb.com/) is the only supported cloud
service.

## Cloud Setup

### Option 1: Surreal Cloud

The easiest way to get setup is via [Surreal
Cloud](https://surrealist.app/cloud), which is (as of this writing) offering
free cloud-hosted SurrealDB instances. Steps to get connected are as follows:

1. Create a Surreal Cloud account.
2. [Create a free instance](https://surrealist.app/cloud/provision) (this takes
   a few minutes).
3. Once the instance is created, you'll need to create a system account to
   connect to the database:
   1. [open the authentication settings
   page](https://surrealist.app/authentication)
   2. Click the `+` icon, then select "New system user".
   3. Enter a username and a secure password. For these instructions, we'll use
      `example` and `trustno1`.
   4. Under "Select a role" check the "Editor" and "Viewer" boxes.
   5. Click the "Create user" button.
4. You will need the instance URL to configure the script. To get it, open the
   instances page, then click the `⋮` overflow menu next to your instance, then
   click "Copy hostname". The URL for your instance will be
   `https://{hostmame}`, e.g.
   `https://instance-name-029ujemablqrs4d0un2jktj7e4.aws-use1.surreal.cloud`.

### Option 2: SurrealDB Self-Hosted

If you don't want to be dependent on a third-party cloud service, you can host
SurrealDB on your own hosting infrastructure. This option takes a bit of work to
set it up, so it's not for the faint of heart.

Instructions for SurrealDB setup vary, but I used [these Docker
instructions](https://surrealdb.com/docs/surrealdb/installation/running/docker),
with an Nginx reverse proxy on my web host.

## Configuring the Remote State Connection

Once you have a working SurrealDB setup, enter a JSON object like the
following in the `State Sync Configuration (JSON)` field in the configuration
dialog (accessible by clicking the gear icon in the bottom right corner of the
page or using the `Meta/Alt+.` keyboard shortcut):

```json
{
    "url": "https://instance-name-029ujemablqrs4d0un2jktj7e4.aws-use1.surreal.cloud",
    "username": "example",
    "password": "trustno1"
}
```

To enable state sync, check the `Enable State Sync` box in the config, then
click the `Save` button. Reload, and if all goes well, the script state should
be loaded from and saved to the remote database.

## Watched threads

When state sync is enabled, watched threads (see "Watch threads" in the
settings) sync through a `watch` table, one record per watched post:
`watch:<postId>`, where `<postId>` is the post's record key with `-` and any
other character outside `[a-zA-Z0-9_]` replaced by `_` (the same mapping as
the `seen` table). Each record holds:

| Field | Meaning |
| --- | --- |
| `postId` | The post's record key (the unmapped original) |
| `url` | `/profile/<handle or did>/post/<rkey>` |
| `uri` | The post's `at://` URI, or null until it is resolved |
| `authorDid`, `authorHandle` | The post's author, when known |
| `snippet` | Up to 100 characters of the post's text |
| `watchedAt`, `updatedAt`, `lastActivityAt` | ISO timestamps |
| `removedAt` | ISO timestamp, or null; set means the watch was stopped |
| `baselined` | False until the first successful check of the thread |
| `knownBefore` | ISO timestamp, or null; replies indexed at or before it count as known |
| `known` | Reply URIs already known, oldest first |
| `unseen` | New replies not yet marked seen, oldest first (up to 200) |
| `unavailable` | True once the post is not found or blocked; it is no longer checked |
| `kinds` | Optional: what the watch reports, `{replies, reposts, quotes}` (booleans). Records without it (older versions) follow the **Watch reposts by default** / **Watch quotes by default** settings, with replies always on |
| `kindsUpdatedAt` | ISO timestamp of the last change to `kinds` |
| `reposts` | Optional, once the watch reports reposts: `{count, known, unseen}`, the repost count at the last check, reposter DIDs already known and new reposters not yet marked seen (`{did, handle, name, avatar, foundAt}`) |
| `quotes` | Optional, once the watch reports quotes: `{count, known, knownBefore, unseen}`, like the reply fields above but for quote posts |
| `seenBatch` | Optional: the replies last marked seen, `{at, replies: [{rkey, uri, indexedAt}]}` (`at` an ISO timestamp, replies oldest first, up to 200). The thread page marks those not read yet as new, on every device, for 24 hours after `at` |

Stopping a watch leaves a tombstone (`removedAt` set) instead of deleting the
record, so the removal reaches other devices. Tombstones older than 30 days are
deleted: locally whenever watches are saved, and remotely on page load.

Records are merged per post, never overwritten: on page load the whole table is
merged with the local copy, and each save reads the remote rows for the changed
posts, merges them and writes the result back (debounced 5 seconds). A newer
tombstone wins over an older watch, `known` replies (and reposters and quotes)
are combined, and a reply, repost or quote marked seen on one device stays seen
on the others. `kinds` come from the copy whose `kindsUpdatedAt` is later (on a
tie, the copy updated last); a copy without `kinds` never wins over one with
them. Whatever the merged `kinds` turn off is dropped: unseen replies when
replies are off, the whole `reposts` / `quotes` sub-record when that kind is
off. Records written by older versions have no `kinds`, `reposts` or `quotes`
and merge as before. An older version merges a record without keeping its
`kinds`, so a device still running one can drop the per-post choices it
syncs back; that watch then follows the global settings again. `seenBatch`
comes from the copy whose `at` is later; a copy without one never wins, and
marking a watch seen with nothing unseen (as a second device opening the thread
after sync does) leaves it as it is. A stopped watch's tombstone has none, and
an expired one (older than 24 hours) is dropped from the local copy. Malformed
batches are dropped when the rows are loaded. Older versions merge a record
without keeping its `seenBatch`, so a device still running one can drop it;
its replies then no longer show as new anywhere. Whether a reply shows as new
also depends on the read state (the `seen` table): reading it on any device
clears its mark on all of them. If the remote can't be
loaded at startup, watches work locally and nothing is pushed for the rest of
the session.

## Watched topics

Watched trending topics sync the same way, through a `topicwatch` table with one
record per topic: `topicwatch:<topicId>`, where `<topicId>` is Bluesky's id for
the topic. Ids with characters outside `[a-zA-Z0-9]` are not synced. Each record
holds (timestamps are ISO strings):

| Field | Meaning |
| --- | --- |
| `topicId` | Bluesky's id for the topic |
| `name`, `category` | The topic's name and category |
| `watchedAt`, `updatedAt` | When the watch started, and when the record last changed |
| `removedAt` | Timestamp, or null; set means the watch was stopped |
| `clearedAt` | When the topic was last stopped before being watched again, or null |
| `endedAt` | Timestamp, or null; set while the topic has ended (no recent posts, or its feed is gone) |
| `lastAlertAt` | When a toast last covered the topic, or null |
| `lastNewestAt` | When the newest post found so far was indexed, or null |
| `lastCheckedAt` | When the topic was last checked, or null. A change to this field alone is not pushed |
| `baselined` | False until the first successful check of the topic |
| `knownBefore` | Timestamp, or null; posts indexed at or before it count as known |
| `known` | Posts already known, `{uri, at}` (`at` is when the post was indexed), up to 1,000 |
| `posts` | New posts found since the watch started, up to 200: `{uri, authorDid, authorHandle, authorName, authorAvatar, text, indexedAt, likeCount, seenAt, reportedAt, unfiltered, hidden}`. `seenAt` and `reportedAt` are timestamps or null; `unfiltered` is true until a device with a login confirms the author isn't muted or blocked; `hidden` is true once a device finds the author muted or blocked, and the post is then never shown. A change to `likeCount` or the author's handle, name or avatar alone is not pushed |

Records are merged per topic, with the same page-load sync, debounced pushes and
30-day tombstones as watched threads. A post seen, reported or hidden on one
device is so on all of them. When a topic has more than 200 posts, hidden ones
are dropped first, then the oldest. A topic's row is also read again just before
a toast about it, so that devices don't repeat each other's toasts; if that read
fails, the toast is shown anyway and later syncing goes on.

Bluesky leaves posts by muted and blocked accounts out of a topic's feed, so a
device with a login finds whose stored posts to hide by asking Bluesky about
their authors, before a toast and when a topic is opened in the Watched tab.

Records are pushed in requests of at most 10 records and 500,000 bytes; a single
larger record goes alone. Before the first read, the script runs
`DEFINE TABLE IF NOT EXISTS topicwatch`, because SurrealDB 3.0 and later answer
a read of a missing table with an error. If that fails, it is logged and the
read is tried anyway.

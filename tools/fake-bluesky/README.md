# Fake Bluesky

A fake Bluesky service that stands in for the real one behind bsky.app's own page in a browser, so
the userscript can be run against invented accounts and posts: nothing real is shown and nothing is
posted anywhere. The walkthrough video (`tools/walkthrough/`) records against it; the end-to-end
tests can run against it too. Run the unit tests with `node --test tools/fake-bluesky/test`.

## Using it

Everything is exported from `index.mjs`:

```js
import {
  createFakeBluesky, // the fake appview + PDS over a world: handle({method, nsid, params, body, auth})
  installRoutes, // route every request of a Playwright context (see below)
  classifyRequest, // who answers a URL: 'page', 'fake-xrpc', 'fake-image', 'blocked', ...
  EXPECTED_ERRORS, // error answers a normal run triggers on purpose
  sessionInitScript, // seeds bsky.app's stored login for demo.test on the fake PDS
  FAKE_PDS,
  userscriptInitScript, // injects the built userscript with stand-ins for the script manager's functions; window.__fakeGm.dump() returns the stored values; `persistGm: true` keeps them across the tab's page loads (sessionStorage), `sharedGm: true` shares them between the context's tabs (localStorage)
  parseHeader,
  scriptSettings, // the GM values the script reads at start
  World, // the in-memory world; createWorld() in world/world.mjs builds the base one
  FAKE_NOW, // the instant every relative time is measured from
  timeAgo,
  facet,
  textFacets,
} from './index.mjs';
```

`installRoutes(context, fake, { world, onBlocked, onFakeError, extraRoutes })` takes an optional
`extraRoutes(url)` hook for URLs a caller answers itself. It runs before the shared routing and
returns a `route.fulfill` response (`{status, contentType, body}`) or `undefined` to leave the URL
to the shared routing. The shared router has no caller-specific paths: the walkthrough's title card
URL (`https://bsky.app/__walkthrough/card`) is an ordinary bsky.app `'page'` to it, and the
walkthrough answers it through this hook (`tools/walkthrough/card-route.mjs`).

## How it works

- **The script** is the built userscript, injected into the page with stand-ins for the script
  manager's functions (`browser/userscript.mjs`). Its settings are preset (`browser/settings.mjs`,
  `scriptSettings({ pds, overrides })`): the script's defaults, plus what it needs to run against
  the fake (a login to the fake PDS, no migration of legacy settings, no remote state sync).
  Callers add their own through `overrides`.
- **The fake API** (`fake/`) answers bsky.app's XRPC calls from an in-memory invented world
  (`world/`): about 30 posts in the Following feed from ten followed `*.test` accounts, four more
  accounts that only reply, about 150 replies under those posts (out of the feed; seen in reply
  panels and thread views), and a demo account (`demo.test`). `world/world.mjs` has the base feed,
  and `world/content.mjs` the conversations, the extra accounts and the quote, link, hashtag and
  self-thread posts. A world can also have a custom feed (`withCustomFeed`), pinned before
  Following: it serves the timeline's posts in an order the test gives, and bsky.app doesn't
  group a custom feed's posts by thread. The feed is longer than bsky.app's first page of 30 items, so the oldest posts
  load only when scrolled to. Writes (likes, posts, follows) change the world. `ENDPOINTS.md` lists
  what bsky.app calls and what the fake answers.
- **Trending topics** (`withTrends`): `getTrends` lists them, and each has a feed of posts that stay
  out of the timeline. For what the builder has no method for, `withEdit((world, refs) => …)`
  changes the finished world, e.g. to have a topic list a feed post
  (`world.topicFeeds.get(id).push(uri)`), to add a post replying to or quoting a listed one, or to
  save posts (`world.bookmarks`); what it returns is added to `refs()`.
- **Reposts and quotes of a post**: `getRepostedBy` lists the reposts the world recorded
  (`world.reposts`: `addRepost`, demo.test's own reposts, and `addReposter({uri, by, createdAt |
minutesAgo, timeline?})`, which also raises the post's `repostCount`, as a repost made while the
  page is open does). Seeded repost counts are made-up numbers, so they don't match the list.
  `getQuotes` lists the posts whose quote embed points at the post; `addQuote({uri, author, text,
createdAt | minutesAgo, timeline?})` adds one (and raises `quoteCount`). Both answer newest
  first and page with a cursor.
- **Searches** (`searchPostsV2`) work on the world's posts, by what they quote, link to or reply
  to, and answer differently without a login; `ENDPOINTS.md` has the rules.
- **Skylens** (`fake/skylens.mjs`): the script's request for Skylens' public stats file
  (`https://skylens.redflag.ps/stats.json`) is answered from the world too: its all-time and
  last-24-hours most-blocked lists (`teasers.alltime.blocked` and `top.blocked24h`) list the
  accounts in `world.skylens` (empty unless a caller fills it). Any other path on that host fails
  the run, as an unknown XRPC method does. The script resolves handles to DIDs through the fake
  XRPC. See `ENDPOINTS.md` for the answer's shape.
- **Constellation** (`fake/constellation.mjs`): the script's block-count requests to microcosm's
  backlink index (`https://constellation.microcosm.blue/links/count`, made only when
  `blockCountEnabled` is on) are answered with `{total}` from `world.blockCounts` (DID -> count;
  `withBlockCounts({[accountIndex]: count})` fills it), 0 for any other account. In Block share
  mode it also asks for follower counts (`collection=app.bsky.graph.follow`), answered from
  `world.followerCounts` (`withFollowerCounts`). Any other path on that host fails the run.
  The hover text of a share mark also uses Bluesky's own follower count (the API's
  `getProfiles`), which `withProfileFollowerCounts({[accountIndex]: count})` sets.
  The script leaves accounts demo.test follows unmarked by default; `withUnfollowed([index])`
  unfollows accounts while keeping their feed posts on the timeline.
- **Images** (`assets/`): avatars, post images and link-card thumbnails are real photos, vendored in
  the repository: public domain or CC0 only, so nothing needs attribution, and no people, logos,
  brands or text in them. `assets/README.md` has the rule and the list, and `assets/manifest.json`
  records each file's source page, author, license, retrieval date and sha256. The fake answers
  every image URL (`cdn.bsky.app/img/...`, cardyb's thumbnail proxy and video posters,
  `video.bsky.app/watch/<did>/<key>/thumbnail.jpg`) with the JPEG for its key
  (`world/images.mjs`); a key with no vendored file fails the run instead of showing a stand-in.
  Nothing is fetched at run time. Profiles have no banner. Videos (`withVideo`, and the `'video'`
  reply embed) have a poster but no stream: bsky.app's player requests to `video.bsky.app` are
  dropped without failing the run.
- **A fixed clock**: `FAKE_NOW` is Monday 2026-06-01 12:00:30 in New York, so relative timestamps
  look the same on every run. A caller installs it on the page's clock.
- **Routing rules** (`browser/route.mjs`): bsky.app's own page and bundles load from the internet,
  everything else is faked, answered locally or refused. A request to an XRPC method the fake
  doesn't know fails the run; so does a request to any host not on the allowlist (it is aborted and
  reported to `onBlocked`), an error answer (4xx/5xx) from the fake that isn't on `EXPECTED_ERRORS`,
  and a crash inside the fake (both reported to `onFakeError`).

## When bsky.app shows a new announcement dialog

A dialog over the feed means bsky.app added an announcement ("NUX") the fake's preferences don't
list as seen. The seen list is `KNOWN_NUXS` in `fake/xrpc.mjs` (returned by `getPreferences` in the
`nuxs` list of the app state preference, all marked completed). Find the new id in the `Nux` enum
in bsky.app's `src/state/queries/nuxs/definitions.ts` (read it from the source map at the end of
the `index-<hash>.js` bundle bsky.app loads from `web-cdn.bsky.app`), or by looking at the dialog
in a headed run; add it to `KNOWN_NUXS`. The dialogs bsky.app may show are queued in
`src/components/dialogs/nuxs/index.tsx`, each with its own `enabled` check.

To test with announcements showing, pass `unseenNuxs` (ids, or `true` for all) to
`createFakeBluesky` (the Playwright fixture option of the same name). putPreferences keeps the app
state preference bsky.app writes when it marks one completed, so it shows once per test.

## Refreshing ENDPOINTS.md

`ENDPOINTS.md` records bsky.app's API surface. When bsky.app changes (a run fails with an unknown
endpoint or a blocked request), refresh it with the walkthrough's recon tool
(`node tools/walkthrough/recon.mjs`; see `tools/walkthrough/README.md`), then update `ENDPOINTS.md`,
the fake, and the allowlist from it.

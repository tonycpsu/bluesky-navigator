# bsky.app's API surface (for the walkthrough's fake Bluesky)

Recorded on 2026-12-01 by [`recon.mjs`](recon.mjs) against the live bsky.app, logged in
with the e2e test account, read-only. Every non-GET XRPC request other than
`createSession`/`refreshSession` was aborted. The canary `POST com.atproto.repo.createRecord`
was aborted before anything else ran after login. Everything here is structure only: key
names, value types, lexicon `$type` ids and a few enum-like values. It holds no handles, DIDs,
post text, post URLs, avatars or tokens.

To refresh this file after bsky.app changes, run `node tools/walkthrough/recon.mjs` (Node 22,
`npx playwright install chromium` first). It writes the structure-only log to
`tools/walkthrough/.recon/recon-log.json` (git-ignored). Then update the sections below from
that log.

What the run did, in order. Each step is a "phase" in the tables:

| Phase                | What happened                                                                                                             |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `startup-logged-out` | `page.goto('https://bsky.app/')` in a fresh context. A welcome dialog covers the logged-out page.                         |
| `login`              | Dialog "Sign in", identifier and app password, Next. Everything bsky.app does until the home screen shows.                |
| `canary`             | One `POST https://bsky.social/xrpc/com.atproto.repo.createRecord` from the page, which was **blocked**.                   |
| `home-after-login`   | 8 s on the home screen.                                                                                                   |
| `startup-logged-in`  | `page.reload()`: bsky.app resumes the stored session. **This is the startup the fake must serve.**                        |
| `following-scroll`   | Following tab, 10 wheel scrolls (paging), back to top.                                                                    |
| `thread`             | Clicked a feed item's post link, then scrolled the thread.                                                                |
| `profile`            | Clicked an author link in the thread, scrolled, then the Replies and Media tabs.                                          |
| `notifications`      | The Notifications link, then scrolled.                                                                                    |
| `composer`           | "Compose new post", typed `Reading https://example.com/ ` (link card), then `@bsky` (typeahead), Escape, Cancel, Discard. |
| `userscript-api`     | Not bsky.app: recon's own read-only GETs from the page for methods the userscript calls that bsky.app didn't (see below). |
| `idle`               | 65 s idle on Home, to catch polling.                                                                                      |

## Hosts

bsky.app's page (`https://bsky.app/`) loads from these hosts. "Fake" means the walkthrough
answers it, "pass" means it may be loaded from the internet (static and harmless), and
"harmless" means it should be answered with an empty success or aborted without breaking
the UI.

| Host                               | What                                                                                                                                                                                                                                                                                                                               | Suggested handling                                                                                             |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `bsky.app`                         | The HTML document (`/`, and client-side routes such as `/profile/:actor/post/:rkey`), plus `/static/assets/…` images such as the welcome-dialog background                                                                                                                                                                         | pass                                                                                                           |
| `web-cdn.bsky.app`                 | JS bundles (`/static/_expo/static/js/web/*-<hash>.js`), CSS, the Inter font. Some bundles load lazily (`hls-…js` with the first video, `native-…js` with the composer).                                                                                                                                                            | pass                                                                                                           |
| `<pds>.<region>.host.bsky.network` | The account's PDS. **Every authenticated XRPC call goes here** (to `session.currentAccount.pdsUrl`), with `atproto-proxy` choosing the appview or chat service. The test account's PDS was in the `us-east` region.                                                                                                                | fake                                                                                                           |
| `bsky.social`                      | The entryway: `describeServer` and `createSession` when the login form's identifier doesn't resolve to a PDS. The userscript's `BlueskyAPI` defaults to it too (`src/api.js`).                                                                                                                                                     | fake                                                                                                           |
| `public.api.bsky.app`              | Unauthenticated appview reads, before login: `ageassurance.getConfig`, `unspecced.getConfig`, `labeler.getServices`, `unspecced.getTrends`, `identity.resolveHandle` (login form), `_health`                                                                                                                                       | fake                                                                                                           |
| `api.bsky.app`                     | Logged-out Discover feed (`app.bsky.feed.getFeed`); the userscript's searches without an app password (`app.bsky.feed.searchPostsV2`)                                                                                                                                                                                              | fake (only needed logged out)                                                                                  |
| `plc.directory`                    | `GET /:did`. Seen in an earlier run at login, after `resolveHandle` succeeded, to find the PDS from the DID document. In the final run `resolveHandle` answered 400 and login went to `bsky.social` instead.                                                                                                                       | fake or abort (the fake can make `resolveHandle` fail, or answer with a DID document pointing at the fake PDS) |
| `cdn.bsky.app`                     | Images: `/img/{avatar,avatar_thumbnail,banner,feed_thumbnail}/plain/:did/:cid…` (served as `image/webp`; some avatar thumbnails returned 404)                                                                                                                                                                                      | fake                                                                                                           |
| `video.bsky.app`                   | HLS for video embeds: `/watch/:did/:cid/playlist.m3u8`, `/{360p,720p}/video.m3u8`, segments `videoN.ts` (302 to `video.cdn.bsky.app`), `/subtitles/en.{m3u8,vtt}`, `/thumbnail.jpg` (302)                                                                                                                                          | fake or abort (no videos in fixtures)                                                                          |
| `video.cdn.bsky.app`               | Video segments and thumbnails behind the 302s                                                                                                                                                                                                                                                                                      | abort                                                                                                          |
| `k.gifs.bsky.app`                  | GIF embeds as `.webm` (`/ii/:id/…`). Seen in an earlier run on a profile.                                                                                                                                                                                                                                                          | abort                                                                                                          |
| `cardyb.bsky.app`                  | Link-card metadata: `GET /v1/extract?url=`. Thumbnail proxy `/v1/image?url=` appears in its responses (none fetched in this run because example.com has no image); the fake answers it with a PNG (a raster image, as the real proxy serves; the script's card builder decodes it with `createImageBitmap`, which can't read SVG). | fake                                                                                                           |
| `events.bsky.app`                  | Analytics and feature flags: `POST /t` (event pings, answered `202 {success}`), `GET /gb/api/features/sdk-<key>` (GrowthBook feature definitions; bsky.app also caches them in localStorage)                                                                                                                                       | harmless (`/t` → 202 `{"success":true}`; `/gb/…` → `{"features":{}}` or pass)                                  |
| `ip.bsky.app`                      | `GET /geolocation` → `{city, countryCode, ip, regionCode}`                                                                                                                                                                                                                                                                         | harmless (answer a fixed `{"countryCode":"US","regionCode":"NY", …}`)                                          |
| `app-config.workers.bsky.app`      | `GET /config` → `{liveNow:{allow, exceptions}}`                                                                                                                                                                                                                                                                                    | harmless                                                                                                       |
| `live-events.workers.bsky.app`     | `GET /config` → `{feeds: []}`                                                                                                                                                                                                                                                                                                      | harmless                                                                                                       |

Seen nowhere: WebSockets (none opened; chat is polled with `chat.bsky.convo.getLog`),
service workers (blocked by recon), and cookies (bsky.app sets none on its own origin).
Clicking a post's _text_ can follow an external link into a new tab. An earlier run did
this; recon now clicks the post's permalink.

## How bsky.app stores the logged-in session

Everything is in **`localStorage` on `https://bsky.app`**. There is nothing in cookies, and
the session is not in IndexedDB.

**`BSKY_STORAGE`** (JSON) is the persisted app state. Top-level fields: `colorMode`,
`darkTheme`, `disableAutoplay`, `disableHaptics`, `externalEmbeds`,
`hasCheckedForStarterPack`, `hiddenPosts`, `invites`, `kawaii`, `languagePrefs`,
`largeAltBadgeEnabled`, `mutedThreads`, `onboarding`, `pdsAddressHistory`, `reminders`,
`requireAltTextEnabled`, `session`, `subtitlesEnabled`, `trendingDisabled`,
`trendingVideoDisabled`. Full shape:

```
{
  colorMode: string
  darkTheme: string
  disableAutoplay: boolean
  disableHaptics: boolean
  externalEmbeds: {}
  hasCheckedForStarterPack: boolean
  hiddenPosts: [ empty ]
  invites: {
    copiedInvites: [ empty ]
  }
  kawaii: boolean
  languagePrefs: {
    appLanguage: string
    contentLanguages: [ string ]
    postLanguage: string
    postLanguageHistory: [ string ]
    primaryLanguage: string
  }
  largeAltBadgeEnabled: boolean
  mutedThreads: [ empty ]
  onboarding: {
    step: string
  }
  pdsAddressHistory: [ empty ]
  reminders: {}
  requireAltTextEnabled: boolean
  session: {
    accounts: [{
      accessJwt: string<jwt>
      active: boolean
      did: string<did>
      email: string
      emailAuthFactor: boolean
      emailConfirmed: boolean
      handle: string
      isSelfHosted: boolean
      pdsUrl: string<url>
      refreshJwt: string<jwt>
      service: string<url>
      signupQueued: boolean
    }]
    currentAccount: {
      accessJwt: string<jwt>
      active: boolean
      did: string<did>
      email: string
      emailAuthFactor: boolean
      emailConfirmed: boolean
      handle: string
      isSelfHosted: boolean
      pdsUrl: string<url>
      refreshJwt: string<jwt>
      service: string<url>
      signupQueued: boolean
    }
  }
  subtitlesEnabled: boolean
  trendingDisabled: boolean
  trendingVideoDisabled: boolean
}
```

The account object (`session.currentAccount`, also an element of `session.accounts`) has
these fields:

| Field                               | Type    | Notes                                                                             |
| ----------------------------------- | ------- | --------------------------------------------------------------------------------- |
| `service`                           | url     | Where the login went (the entryway, e.g. `https://bsky.social/`, or the PDS)      |
| `pdsUrl`                            | url     | **The host every authenticated call goes to.** For the fake: the fake PDS origin. |
| `did`                               | did     |                                                                                   |
| `handle`                            | string  |                                                                                   |
| `email`                             | string  |                                                                                   |
| `emailConfirmed`, `emailAuthFactor` | boolean |                                                                                   |
| `accessJwt`, `refreshJwt`           | JWT     | See claims below                                                                  |
| `active`                            | boolean |                                                                                   |
| `signupQueued`                      | boolean |                                                                                   |
| `isSelfHosted`                      | boolean |                                                                                   |

JWTs (header and payload claim names; the values here are only types or the literal value
seen):

| Token        | Header                          | Payload claims                                                                                                              |
| ------------ | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `accessJwt`  | `alg: "ES256K"`, `typ` (string) | `scope: "com.atproto.access"`, `sub` (did, the account), `aud` (did, the PDS's `did:web`), `iat`, `exp` (integers, seconds) |
| `refreshJwt` | `alg: "ES256K"`, `typ` (string) | `scope: "com.atproto.refresh"`, `sub`, `aud`, `iat`, `exp`, `jti` (string)                                                  |

The session came from logging in with `BSKY_APP_PASSWORD` (an app password), yet the
access token's `scope` was `com.atproto.access`. Recalled from bsky.app's source and
@atproto/api, not checked in this run: the client decodes the access token's `exp` to decide
when to refresh, and may read `scope` to tell app-password sessions apart. So a fake token needs `exp` well in the future, plus `scope`, `sub`, `aud`
and `iat`. The signature isn't verified client-side.

Other keys (all JSON, mostly `{ "data": … }` wrappers):

| Key                                                                       | Shape                                                                                                     | When                                          |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `bsky_device\deviceId`                                                    | `{data: string}`                                                                                          | always                                        |
| `bsky_device\analyticsSession`                                            | `{data: {id: string, lastEventAt: integer}}`                                                              | always                                        |
| `bsky_device\geolocationServiceResponse`                                  | `{data: {city, countryCode, ip, regionCode}}` (strings)                                                   | always                                        |
| `bsky_device\mergedGeolocation`                                           | `{data: {countryCode, regionCode, deviceGeolocation: {}, serviceGeolocation: {countryCode, regionCode}}}` | always                                        |
| `bsky_device\trendingBetaEnabled`                                         | `{data: boolean}`                                                                                         | always                                        |
| `bsky_device\threadgateNudged`, `bsky_device\activitySubscriptionsNudged` | `{data: boolean}`                                                                                         | after using the composer / visiting a profile |
| `bsky_features_cache\gbFeaturesCache`                                     | array of [url, {data: {dateUpdated, features: {…}}}] (GrowthBook cache, ~21 KB)                           | always                                        |
| `welcomeModalShown`                                                       | boolean                                                                                                   | after the logged-out welcome dialog           |
| `ALF_THEME`                                                               | string                                                                                                    | always                                        |
| `bsky_account\<did>:labelers`                                             | `{data: did[]}`                                                                                           | logged in                                     |
| `bsky_account\<did>:birthdateLastUpdatedAt`                               | `{data: datetime}`                                                                                        | logged in                                     |
| `bsky_account\<did>:lastSelectedHomeFeed`                                 | `{data: string}`                                                                                          | after picking a home feed tab                 |

`sessionStorage`: `lastSelectedHomeFeed` (string). IndexedDB: `react-query-cache-<did>`,
`react-query-cache-logged-out` and `react-query-cache-age-assurance` (one store each, named
like the database), plus `bsky-draft-media` (store `media`) once the composer has opened. These
are caches; a fresh context starts without them.

For the fake: an init script that writes `BSKY_STORAGE` with
`session: {accounts: [acct], currentAccount: acct}` (where `acct` has the fields above,
`pdsUrl`/`service` = the fake PDS, and fake JWTs) should be enough for bsky.app to resume
without a login. On reload, bsky.app resumed with `com.atproto.server.getSession` on `pdsUrl`
and did not call `refreshSession` (its token was fresh). Setting `welcomeModalShown: true`
avoids the logged-out dialog in case of any logged-out flash.

## Request headers that matter for routing

Header **names** bsky.app sends on XRPC calls (besides the browser's standard ones):

- `authorization` (`Bearer <accessJwt>`) on every PDS call.
- `atproto-proxy` on appview and chat calls. Values seen (public service ids, not account
  data): `did:web:api.bsky.app#bsky_appview` (all `app.bsky.*` reads except
  `getPreferences`) and `did:web:api.bsky.chat#bsky_chat` (`chat.bsky.*`). There is no proxy
  header on `com.atproto.server.*`, `com.atproto.repo.getRecord`, `app.bsky.actor.getPreferences`
  or `tools.ozone.inbox.getUnreadCount`. An earlier run also saw `com.atproto.identity.resolveHandle`
  sent to the PDS with the appview proxy.
  The fake can ignore it and route by NSID.
- `atproto-accept-labelers` on most appview calls.
- `x-atproto-device-id`, `x-atproto-session-id`, plus on the logged-out `getFeed`
  `x-atproto-bsky-geo-{city,country,ip,region}`, `x-atproto-bsky-platform`,
  `x-atproto-bsky-timezone`, and on `getTrends` `x-atproto-bsky-topics`. These are custom
  headers, so **every** XRPC call is CORS-preflighted. The fake must answer `OPTIONS` with
  `access-control-allow-origin: *` and `access-control-allow-headers` covering them (or `*`).
- `content-type: application/json` on POSTs.

Per-method header names:

- `GET _health`: (standard only)
- `GET app.bsky.actor.getPreferences`: authorization
- `GET app.bsky.actor.getProfile`: atproto-accept-labelers, atproto-proxy, authorization, x-atproto-device-id, x-atproto-session-id
- `GET app.bsky.actor.getProfiles`: atproto-accept-labelers, atproto-proxy, authorization, x-atproto-device-id, x-atproto-session-id
- `GET app.bsky.actor.searchActorsTypeahead`: atproto-accept-labelers, atproto-proxy, authorization, x-atproto-device-id, x-atproto-session-id
- `GET app.bsky.ageassurance.getConfig`: x-atproto-device-id, x-atproto-session-id
- `GET app.bsky.ageassurance.getState`: atproto-accept-labelers, atproto-proxy, authorization, x-atproto-device-id, x-atproto-session-id
- `GET app.bsky.draft.getDrafts`: atproto-accept-labelers, atproto-proxy, authorization, x-atproto-device-id, x-atproto-session-id
- `GET app.bsky.feed.getAuthorFeed`: atproto-accept-labelers, atproto-proxy, authorization, x-atproto-device-id, x-atproto-session-id
- `GET app.bsky.feed.getFeed`: atproto-accept-labelers, x-atproto-bsky-geo-city, x-atproto-bsky-geo-country, x-atproto-bsky-geo-ip, x-atproto-bsky-geo-region, x-atproto-bsky-platform, x-atproto-bsky-timezone, x-atproto-device-id, x-atproto-session-id
- `GET app.bsky.feed.getFeedGenerators`: atproto-accept-labelers, atproto-proxy, authorization, x-atproto-device-id, x-atproto-session-id
- `GET app.bsky.feed.getPostThread`: atproto-proxy, authorization
- `GET app.bsky.feed.getTimeline`: atproto-accept-labelers, atproto-proxy, authorization, x-atproto-device-id, x-atproto-session-id
- `GET app.bsky.graph.getFollows`: atproto-accept-labelers, atproto-proxy, authorization, x-atproto-device-id, x-atproto-session-id
- `GET app.bsky.graph.getList`: atproto-proxy, authorization
- `GET app.bsky.graph.getLists`: atproto-proxy, authorization
- `GET app.bsky.graph.getSuggestedFollowsByActor`: atproto-accept-labelers, atproto-proxy, authorization, x-atproto-device-id, x-atproto-session-id
- `GET app.bsky.labeler.getServices`: atproto-accept-labelers, x-atproto-device-id, x-atproto-session-id, atproto-proxy, authorization
- `GET app.bsky.notification.getGroupedNotifications`: atproto-accept-labelers, atproto-proxy, authorization, x-atproto-device-id, x-atproto-session-id
- `GET app.bsky.notification.listNotifications`: atproto-accept-labelers, atproto-proxy, authorization, x-atproto-device-id, x-atproto-session-id
- `POST app.bsky.notification.updateSeen`: atproto-accept-labelers, atproto-proxy, authorization, content-type, x-atproto-device-id, x-atproto-session-id
- `GET app.bsky.unspecced.getConfig`: atproto-accept-labelers, x-atproto-device-id, x-atproto-session-id, atproto-proxy, authorization
- `GET app.bsky.unspecced.getPostThreadV2`: atproto-accept-labelers, atproto-proxy, authorization, x-atproto-device-id, x-atproto-session-id
- `GET app.bsky.unspecced.getTrends`: atproto-accept-labelers, x-atproto-bsky-topics, x-atproto-device-id, x-atproto-session-id, atproto-proxy, authorization
- `GET chat.bsky.convo.getConvoAvailability`: atproto-accept-labelers, atproto-proxy, authorization, x-atproto-device-id, x-atproto-session-id
- `GET chat.bsky.convo.getLog`: atproto-accept-labelers, atproto-proxy, authorization, x-atproto-device-id, x-atproto-session-id
- `GET chat.bsky.convo.getUnreadCounts`: atproto-accept-labelers, atproto-proxy, authorization, x-atproto-device-id, x-atproto-session-id
- `GET com.atproto.identity.resolveHandle`: atproto-accept-labelers, x-atproto-device-id, x-atproto-session-id
- `POST com.atproto.repo.createRecord`: content-type
- `GET com.atproto.repo.getRecord`: authorization
- `POST com.atproto.server.createSession`: content-type
- `GET com.atproto.server.describeServer`: (standard only)
- `GET com.atproto.server.getSession`: authorization
- `GET tools.ozone.inbox.getUnreadCount`: atproto-accept-labelers, atproto-proxy, authorization, x-atproto-device-id, x-atproto-session-id

## XRPC methods seen (bsky.app)

`<pds>` is the account's PDS host (`*.us-east.host.bsky.network`). Query values are shown only
for non-identifying parameters. `aborted by recon` means a write that the safety route
blocked: the fake should accept it (see below).

| Method | NSID                                            | Host(s)                                              | Query params (example values)                                                                                            | atproto-proxy                     | Status           | Seen in                                                                              |
| ------ | ----------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------- | ---------------- | ------------------------------------------------------------------------------------ |
| GET    | `_health`                                       | public.api.bsky.app                                  | —                                                                                                                        | —                                 | 200              | notifications                                                                        |
| GET    | `app.bsky.actor.getPreferences`                 | <pds>.us-east.host.bsky.network                      | —                                                                                                                        | —                                 | 200              | login, startup-logged-in, following-scroll, thread, profile, notifications, composer |
| GET    | `app.bsky.actor.getProfile`                     | <pds>.us-east.host.bsky.network                      | actor                                                                                                                    | did:web:api.bsky.app#bsky_appview | 200              | login, startup-logged-in, following-scroll, thread, profile, notifications           |
| GET    | `app.bsky.actor.getProfiles`                    | <pds>.us-east.host.bsky.network                      | actors                                                                                                                   | did:web:api.bsky.app#bsky_appview | 200              | login, startup-logged-in                                                             |
| GET    | `app.bsky.actor.searchActorsTypeahead`          | <pds>.us-east.host.bsky.network                      | limit=8, q                                                                                                               | did:web:api.bsky.app#bsky_appview | 200              | composer                                                                             |
| GET    | `app.bsky.ageassurance.getConfig`               | public.api.bsky.app                                  | —                                                                                                                        | —                                 | 200              | startup-logged-out                                                                   |
| GET    | `app.bsky.ageassurance.getState`                | <pds>.us-east.host.bsky.network                      | countryCode, regionCode                                                                                                  | did:web:api.bsky.app#bsky_appview | 200              | login, startup-logged-in                                                             |
| GET    | `app.bsky.draft.getDrafts`                      | <pds>.us-east.host.bsky.network                      | limit=50                                                                                                                 | did:web:api.bsky.app#bsky_appview | 200              | composer                                                                             |
| GET    | `app.bsky.feed.getAuthorFeed`                   | <pds>.us-east.host.bsky.network                      | actor, cursor, filter=posts_and_author_threads/posts_and_replies_only/posts_with_media, includePins=true/false, limit=30 | did:web:api.bsky.app#bsky_appview | 200              | profile                                                                              |
| GET    | `app.bsky.feed.getFeed`                         | api.bsky.app                                         | cursor, feed, limit=30                                                                                                   | —                                 | 200              | startup-logged-out                                                                   |
| GET    | `app.bsky.feed.getFeedGenerators`               | <pds>.us-east.host.bsky.network                      | feeds                                                                                                                    | did:web:api.bsky.app#bsky_appview | 200              | login                                                                                |
| GET    | `app.bsky.feed.getPostThread`                   | <pds>.us-east.host.bsky.network                      | depth=6, parentHeight=80, uri                                                                                            | did:web:api.bsky.app#bsky_appview | 200              | userscript-api                                                                       |
| GET    | `app.bsky.feed.getTimeline`                     | <pds>.us-east.host.bsky.network                      | cursor, limit=30/1/100                                                                                                   | did:web:api.bsky.app#bsky_appview | 200              | login, startup-logged-in, following-scroll, notifications, userscript-api, idle      |
| GET    | `app.bsky.graph.getFollows`                     | <pds>.us-east.host.bsky.network                      | actor, limit=10                                                                                                          | did:web:api.bsky.app#bsky_appview | 200              | login, startup-logged-in                                                             |
| GET    | `app.bsky.graph.getList`                        | <pds>.us-east.host.bsky.network                      | limit=100, list                                                                                                          | did:web:api.bsky.app#bsky_appview | 200              | userscript-api                                                                       |
| GET    | `app.bsky.graph.getLists`                       | <pds>.us-east.host.bsky.network                      | actor, limit=100                                                                                                         | did:web:api.bsky.app#bsky_appview | 200              | userscript-api                                                                       |
| GET    | `app.bsky.graph.getSuggestedFollowsByActor`     | <pds>.us-east.host.bsky.network                      | actor                                                                                                                    | did:web:api.bsky.app#bsky_appview | 200              | profile                                                                              |
| GET    | `app.bsky.labeler.getServices`                  | public.api.bsky.app, <pds>.us-east.host.bsky.network | detailed, dids                                                                                                           | did:web:api.bsky.app#bsky_appview | 200              | startup-logged-out, login, notifications                                             |
| GET    | `app.bsky.notification.getGroupedNotifications` | <pds>.us-east.host.bsky.network                      | cursor, feed, limit=30                                                                                                   | did:web:api.bsky.app#bsky_appview | 200              | notifications                                                                        |
| GET    | `app.bsky.notification.listNotifications`       | <pds>.us-east.host.bsky.network                      | limit=40                                                                                                                 | did:web:api.bsky.app#bsky_appview | 200              | login, startup-logged-in, thread, notifications, composer, idle                      |
| POST   | `app.bsky.notification.updateSeen`              | <pds>.us-east.host.bsky.network                      | —                                                                                                                        | did:web:api.bsky.app#bsky_appview | aborted by recon | notifications                                                                        |
| GET    | `app.bsky.unspecced.getConfig`                  | public.api.bsky.app, <pds>.us-east.host.bsky.network | —                                                                                                                        | did:web:api.bsky.app#bsky_appview | 200              | startup-logged-out, login, startup-logged-in                                         |
| GET    | `app.bsky.unspecced.getPostThreadV2`            | <pds>.us-east.host.bsky.network                      | above=true, anchor, below=6, branchingFactor=10, sort=top                                                                | did:web:api.bsky.app#bsky_appview | 200              | thread, notifications                                                                |
| GET    | `app.bsky.unspecced.getTrends`                  | public.api.bsky.app, <pds>.us-east.host.bsky.network | limit=20                                                                                                                 | did:web:api.bsky.app#bsky_appview | 200              | startup-logged-out, login, startup-logged-in                                         |
| GET    | `chat.bsky.convo.getConvoAvailability`          | <pds>.us-east.host.bsky.network                      | members                                                                                                                  | did:web:api.bsky.chat#bsky_chat   | 200              | profile                                                                              |
| GET    | `chat.bsky.convo.getLog`                        | <pds>.us-east.host.bsky.network                      | cursor                                                                                                                   | did:web:api.bsky.chat#bsky_chat   | 200              | login, startup-logged-in, notifications, idle                                        |
| GET    | `chat.bsky.convo.getUnreadCounts`               | <pds>.us-east.host.bsky.network                      | includeGroupChats                                                                                                        | did:web:api.bsky.chat#bsky_chat   | 200              | login, startup-logged-in, notifications                                              |
| GET    | `com.atproto.identity.resolveHandle`            | public.api.bsky.app                                  | handle                                                                                                                   | —                                 | 400              | login                                                                                |
| POST   | `com.atproto.repo.createRecord`                 | bsky.social                                          | —                                                                                                                        | —                                 | aborted by recon | canary                                                                               |
| GET    | `com.atproto.repo.getRecord`                    | <pds>.us-east.host.bsky.network                      | collection, repo, rkey                                                                                                   | —                                 | 200              | login, startup-logged-in                                                             |
| POST   | `com.atproto.server.createSession`              | bsky.social                                          | —                                                                                                                        | —                                 | 200              | login                                                                                |
| GET    | `com.atproto.server.describeServer`             | bsky.social                                          | —                                                                                                                        | —                                 | 200              | login                                                                                |
| GET    | `com.atproto.server.getSession`                 | <pds>.us-east.host.bsky.network                      | —                                                                                                                        | —                                 | 200              | login, startup-logged-in, notifications                                              |
| GET    | `tools.ozone.inbox.getUnreadCount`              | <pds>.us-east.host.bsky.network                      | —                                                                                                                        | —                                 | 200              | login, startup-logged-in, notifications                                              |

Notes:

- **Startup (logged in)**, in the order bsky.app needs them: `com.atproto.server.getSession`,
  `app.bsky.actor.getPreferences`, `app.bsky.actor.getProfile` (self), `app.bsky.unspecced.getConfig`,
  `app.bsky.ageassurance.getState`, `com.atproto.repo.getRecord`
  (`collection=chat.bsky.actor.declaration`, self), `app.bsky.labeler.getServices`,
  `app.bsky.feed.getFeedGenerators` (saved feeds; seen at login), `app.bsky.feed.getTimeline`
  (`limit=30`), `app.bsky.notification.listNotifications` (`limit=40`, the unread badge),
  `chat.bsky.convo.getLog`, `chat.bsky.convo.getUnreadCounts`, `tools.ozone.inbox.getUnreadCount`,
  `app.bsky.actor.getProfiles`, `app.bsky.graph.getFollows` (`limit=10`), `app.bsky.unspecced.getTrends`.
  There was no `app.bsky.notification.getUnreadCount`: bsky.app now polls `listNotifications`
  and counts unread itself (`isRead`, `seenAt`).
- **Following feed paging**: `getTimeline` with `limit=30` and `cursor` (the cursor is an opaque
  string; it looked like a datetime). bsky.app also polls `getTimeline?limit=1` for the "new
  posts" pill.
- **Thread**: bsky.app uses **`app.bsky.unspecced.getPostThreadV2`** (`anchor`, `above=true`,
  `below=6`, `branchingFactor=10`, `sort=top`), not `app.bsky.feed.getPostThread`. The
  response is a flat list of `{depth, uri, value}` items, `value` being
  `app.bsky.unspecced.defs#threadItemPost` (see below). Other item `$type`s exist in the lexicon
  (`threadItemNoUnauthenticated`, `threadItemNotFound`, `threadItemBlocked`) but weren't seen.
- **Profile**: `getProfile`, `getAuthorFeed` (`filter=posts_and_author_threads` for Posts with
  `includePins=true`, `posts_and_replies_only` for Replies, `posts_with_media` for Media;
  `limit=30`, `cursor`), `graph.getSuggestedFollowsByActor`, `chat.bsky.convo.getConvoAvailability`.
- **Notifications**: `app.bsky.notification.getGroupedNotifications` (`limit=30`, `cursor`,
  and a `feed` param), then `POST app.bsky.notification.updateSeen` (a write; the fake
  answers `{}` 200). Opening the page also revisits a thread (`getPostThreadV2`).
- **Composer**: `app.bsky.draft.getDrafts` (`limit=50`) on open; `app.bsky.actor.searchActorsTypeahead`
  (`q`, `limit=8`) per keystroke after `@`; cardyb `GET /v1/extract?url=` once a typed link
  is followed by a space. Typing the URL key by key sometimes lost characters in headless
  Chromium; recon inserts it whole and retries until cardyb is seen.
- **Idle (65 s)**: `listNotifications` (`limit=40`, twice), `getTimeline` (`limit=1`, the
  new-posts check, and `limit=30`), `chat.bsky.convo.getLog` (once), image loads, and
  analytics pings to `events.bsky.app/t`. An earlier run also saw `getPreferences` and a
  third `listNotifications`. The fake should answer these repeatedly and keep the answers
  stable.
- **Login**: `com.atproto.server.describeServer` on `bsky.social`,
  `com.atproto.identity.resolveHandle` on `public.api.bsky.app` (400 `InvalidRequest` in the final run; 200 `{did}` in
  an earlier one, after which bsky.app fetched `plc.directory/:did` and logged in on
  the PDS directly), then `POST com.atproto.server.createSession`. Request body keys:
  `identifier`, `password`, `authFactorToken` (empty string), `allowTakendown` (boolean).
  The fake doesn't need login if the session is seeded in `BSKY_STORAGE`.
- **Writes bsky.app attempted**: only `app.bsky.notification.updateSeen`. Nothing else was
  attempted, since recon never likes, reposts or posts.

## XRPC methods the userscript calls (`src/api.js`)

`BlueskyAPI` uses its own `AtpAgent` on a configurable `service` (default
`https://bsky.social`), logging in with the app password from the script's settings. After
`createSession`, `@atproto/api` sends calls to the PDS from the returned `didDoc` (the
`AtprotoPersonalDataServer` service endpoint), or to `service` if there is none. So the fake
must either return a `didDoc` that points at itself, or omit `didDoc`.

| `BlueskyAPI` method                   | XRPC                                                                                    | Kind  | Shape recorded                                 |
| ------------------------------------- | --------------------------------------------------------------------------------------- | ----- | ---------------------------------------------- |
| `login`                               | `POST com.atproto.server.createSession`                                                 | login | yes (bsky.app's)                               |
| `getTimeline`, `getRepostTimestamps`  | `GET app.bsky.feed.getTimeline` (`limit=100`, `cursor`)                                 | read  | yes                                            |
| `getThread`, `unrollThread`           | `GET app.bsky.feed.getPostThread` (`uri`, optional `depth`, `parentHeight`)             | read  | yes (recon's own call)                         |
| `getAtprotoUri`, `resolveHandleToDid` | `GET com.atproto.identity.resolveHandle` (`handle`)                                     | read  | error shape only; success is `{did}` (lexicon) |
| `getProfile`, `getFollowStatus`       | `GET app.bsky.actor.getProfile` (`actor`)                                               | read  | yes                                            |
| `getLists`                            | `GET app.bsky.graph.getLists` (`actor`, `limit=100`, `cursor`)                          | read  | yes (recon's own call)                         |
| `getMyFollowDids`                     | `GET app.bsky.graph.getFollows` (`actor` self, `limit=100`, `cursor`)                   | read  | yes (bsky.app's, `limit=10`)                   |
| `getFollowersCounts`                  | `GET app.bsky.actor.getProfiles` (`actors`, up to 25)                                   | read  | yes                                            |
| `getProfiles`                         | `GET app.bsky.actor.getProfiles` (`actors`, up to 25)                                   | read  | yes                                            |
| `getPosts`                            | `GET app.bsky.feed.getPosts` (`uris`, up to 25)                                         | read  | no (bsky.app's own call)                       |
| `getRepostedBy`                       | `GET app.bsky.feed.getRepostedBy` (`uri`, `limit=100`, `cursor`)                        | read  | no (lexicon)                                   |
| `getQuotes`                           | `GET app.bsky.feed.getQuotes` (`uri`, `limit=100`, `cursor`)                            | read  | no (lexicon)                                   |
| `searchPosts`                         | `GET app.bsky.feed.searchPostsV2` (one filter, `sort=recent`, `limit=100`, `cursor`)    | read  | no (lexicon)                                   |
| `getListMembers`                      | `GET app.bsky.graph.getList` (`list`, `limit=100`, `cursor`)                            | read  | yes (recon's own call)                         |
| `getNotifications`                    | `GET app.bsky.notification.listNotifications`                                           | read  | yes                                            |
| `markNotificationsSeen`               | `POST app.bsky.notification.updateSeen` (`{seenAt}`)                                    | write | no (blocked)                                   |
| `createList`, `addToList`             | `POST com.atproto.repo.createRecord` (`app.bsky.graph.list`, `app.bsky.graph.listitem`) | write | no                                             |
| `createPost`                          | `POST com.atproto.repo.createRecord` (`app.bsky.feed.post`)                             | write | no                                             |
| `follow`                              | `POST com.atproto.repo.createRecord` (`app.bsky.graph.follow`, via `agent.follow`)      | write | no                                             |
| `removeFromList`, `unfollow`          | `POST com.atproto.repo.deleteRecord`                                                    | write | no                                             |
| `uploadBlob`                          | `POST com.atproto.repo.uploadBlob` (raw bytes)                                          | write | no                                             |

`getRepostedBy` and `getQuotes` are called only by the watched-thread poller, with **Also report
new reposts** / **Also report new quotes** on (both off by default), and only when a watched post's
`repostCount` / `quoteCount` from `getPostThread` grew. Their shapes come from the lexicons in
`@atproto/api` (not recorded): `getRepostedBy` → `{uri, cid?, cursor?, repostedBy:
ProfileView[]}` (profiles only, no repost times); `getQuotes` → `{uri, cid?, cursor?, posts:
PostView[]}` (`sort` defaults to `latest`, newest first). The fake lists reposts the world
recorded (`addRepost`, `addReposter`, demo.test's own reposts) newest first, and quotes as the
posts whose quote embed points at the post, newest first; both page with `cursor`.

`searchPosts` finds more posts in watched topics, with `atproto-proxy:
did:web:api.bsky.app#bsky_appview`; without an app password the script asks `api.bsky.app` itself.
The answer is `{posts: PostView[], cursor?, hitsTotal?}`. What Bluesky does is from the checks in
`docs/superpowers/specs/2026-12-24-topic-search-design.md` unless another source is given. The fake
knows three filters, each of which can be repeated except the last, and a post must match all that
are given: `embeddedAtUris` (quotes any of these posts), `urls` (links to any of these pages, in its
card or text; `www.`, a final slash and `utm_` parameters don't count, `http` and `https` differ)
and `threadRootUri` (is a reply in this thread, nested or not). It answers newest first and pages
with `cursor`; the default `limit` of 25 is an assumption. As on Bluesky, 400 `InvalidRequest` for
no filter, for a `urls` value without `http(s)` and for `since` with `urls` or `embeddedAtUris` (the
fake refuses any `since`, which the script must not send); without a login, 403 `Forbidden` for a
`cursor`, and for any search on `public.api.bsky.app`. Checked live on 2026-12-24, apart from the
design's list: how `urls` are matched, the refusal of one without `http(s)`, and the name
`Forbidden`. The refusal for no filter is from the API's description. Posts by muted and blocked
accounts are returned, and with a login their author's `viewer` says so (not yet checked on Bluesky;
it makes a test of the script's own filter possible); without one there is no `viewer`.

Write responses per the lexicons (not recorded): `createRecord` → `{uri, cid, commit?: {cid, rev},
validationStatus?}`, `deleteRecord` → `{commit?}`, `uploadBlob` → `{blob: {$type: "blob", ref:
{$link: cid}, mimeType, size}}`, `updateSeen` → empty body. bsky.app's own posting goes through
`POST com.atproto.repo.applyWrites` (and `uploadBlob` for thumbnails). The userscript's page
hook (`src/markdownLinks/pageHook.js`) intercepts exactly those two paths.

The userscript also fetches cardyb (`src/markdownLinks/card.js`: `GET
https://cardyb.bsky.app/v1/extract?url=`) and the card's `image` URL for a thumbnail.

It also fetches Skylens' public stats file (`skylens.redflag.ps`, not part of bsky.app; not seen
by recon, which doesn't run the script) when **Mark most-blocked accounts** is on (the default),
through `GM_xmlhttpRequest`, at most once an hour. The fake answers it (`fake/skylens.mjs`); any
other path on that host fails the run.

| Path              | Caller                                               | Answer the script reads                                       | Faked |
| ----------------- | ---------------------------------------------------- | ------------------------------------------------------------- | ----- |
| `GET /stats.json` | `StateManager.updateBlockList` (both lists, at once) | `teasers.alltime.blocked`, `top.blocked24h`: `[[did, count]]` | yes   |

The fake answers `{generated, top: {blocked24h}, teasers: {alltime: {blocked}}}`, built from
`world.skylens`. The real file has many more keys, which the script doesn't read; the shape of
the two lists was checked against a real stats.json on 2026-12-07. Handles are resolved to DIDs
through the API login (`ItemHandler.resolveHandleToDidForBlockList`), which the fake XRPC
answers.

When **Mark accounts blocked by many** (`blockCountEnabled`, off by default) is on, it also asks
Constellation (`constellation.microcosm.blue`, microcosm's public backlink index, not part of
bsky.app) how many accounts block each author it shows, one request per author DID, through
`GM_xmlhttpRequest` (`src/blockCounts.js`: cached a day, at most four at once). The fake answers
it (`fake/constellation.mjs`); any other path on that host, or a count of anything but blocks by
`.subject`, fails the run.

| Path                                                                           | Caller                                                | Answer the script reads | Faked |
| ------------------------------------------------------------------------------ | ----------------------------------------------------- | ----------------------- | ----- |
| `GET /links/count?target=<did>&collection=app.bsky.graph.block&path=.subject`  | `BlockCounts.lookup` (per author)                     | `total` (a number)      | yes   |
| `GET /links/count?target=<did>&collection=app.bsky.graph.follow&path=.subject` | `BlockCounts.lookupFollowers` (Block share mode only) | `total` (a number)      | yes   |

The fake answers `{total}` from `world.blockCounts` (DID -> count, filled by `withBlockCounts`)
or `world.followerCounts` (`withFollowerCounts`), 0 for an account not in it. The shape was
checked against the real service on 2026-12-08 (both collections).

Unless **Also mark accounts you follow** (`blockMarksApplyToFollowed`) is on, the script first
fetches the user's follow list through its API login (`BlueskyAPI.getMyFollowDids`, `GET
app.bsky.graph.getFollows`, all pages, `src/followedAccounts.js`) and neither marks nor looks up
followed accounts. The fake answers it from `world.follows` (`withUnfollowed` takes accounts out).
The list is stored in GM storage (`bluesky_navigator_follows`, keyed by the user's DID) and not
fetched again while under an hour old.

In Block share mode, a marked author's hover text also gives the share using Bluesky's own
follower count, fetched through the API login (`BlueskyAPI.getFollowersCounts`, `GET
app.bsky.actor.getProfiles`, up to 25 marked authors per request, `src/profileFollowerCounts.js`).
The fake answers `followersCount` from the world's accounts (`withProfileFollowerCounts` sets it).

Remote state sync (`stateSyncEnabled`, a SurrealDB server) is never turned on, and no sync host
is answered.

## Suggested harmless allowlist

These are answered with an empty or neutral success so the UI doesn't break; none of them
shows content in the scenes:

- `chat.bsky.convo.getLog` → `{"logs": [], "cursor": "…"}`
- `chat.bsky.convo.getUnreadCounts` → `{"unreadAcceptedConvos": 0, "unreadRequestConvos": 0}`
- `chat.bsky.convo.getConvoAvailability` → `{"canChat": false}`
- `tools.ozone.inbox.getUnreadCount` → `{"unreadCounts": {"accountStatus": 0, "reports": 0, "subjects": 0, "total": 0}}`
- `app.bsky.ageassurance.getState` → `{state: {status: "unknown", access: …}, metadata: {accountCreatedAt}}`, and `app.bsky.ageassurance.getConfig` → `{regions: []}`
- `app.bsky.unspecced.getConfig` → `{"checkEmailConfirmed": false, "liveNow": [], "topicsEnabled": false}`
- `app.bsky.unspecced.getTrends` → `{"trends": [], "recIdStr": "0"}`, unless the world has
  trending topics (`withTrends`): then `world.trends` in order (`limit` 10 by default; over 25 is
  400 `InvalidRequest`, as the real API answers), and `app.bsky.feed.getFeed` for
  `at://did:plc:qrz3lhbyuxbeilrc6nekdqme/app.bsky.feed.generator/<topic>` pages the topic's posts
  (`world.topicFeeds`), or answers 400 `UnknownFeed` for a topic with no feed there. As on the
  real service, posts by accounts the user has muted or blocked (`world.mutes`, `world.blocks`)
  are left out of a topic's feed, after paging, so nothing in it tells whose they were;
  `app.bsky.actor.getProfiles` does (`viewer.muted`, `viewer.blocking`). For a topic's
  own page, `getFeedGenerator` answers with the topic's name while it has a feed there
- `app.bsky.feed.getPosts` and `app.bsky.actor.getProfiles` → 400 `InvalidRequest` for more than 25
  posts or accounts; `getPosts` leaves out posts by blocked accounts (`world.blocks`)
- `app.bsky.bookmark.getBookmarks` → the posts in `world.bookmarks` (none by default), in that order
- `app.bsky.labeler.getServices` → `{"views": []}` (or the default moderation labeler with no labels)
- `app.bsky.graph.getSuggestedFollowsByActor` → `{"suggestions": [], "recIdStr": "0"}`
- `app.bsky.draft.getDrafts` → `{"drafts": [], "cursor": ""}`
- `app.bsky.feed.getFeedGenerators` → `{"feeds": []}`, and `app.bsky.feed.getFeed` → `{"feed": []}`,
  unless the world has a custom feed (`withCustomFeed`): then the generator's view (its
  `creator` a `profileView`: bsky.app rejects the whole answer otherwise), and the timeline's
  posts, in the builder's `order` (`getFeedGenerator` answers for it too)
- `com.atproto.repo.getRecord` for `chat.bsky.actor.declaration` → 400 `RecordNotFound` or `{uri, cid, value: {$type: "chat.bsky.actor.declaration", allowIncoming: "none"}}`
- `app.bsky.notification.updateSeen` → `{}`
- `_health` (`public.api.bsky.app`) → `{"version": "fake"}`
- Non-XRPC: `events.bsky.app/t` (202), `events.bsky.app/gb/…`, `ip.bsky.app/geolocation`,
  `app-config.workers.bsky.app/config`, `live-events.workers.bsky.app/config`

## Response shapes

Notation: `string<did|at-uri|url|datetime|cid|jwt|empty>` is a string of that form;
`"literal"` is a value seen verbatim (lexicon ids and enums only); `[T]` is an array of T,
`[ empty ]` an array that was always empty; `a | b` alternatives; `key?` a key present in
only some objects; `→ name` refers to a shared definition (next section). `<dynamic-key>`
marks a key that can't be shown (in `didDoc` it is `@context`). The shapes are unions over
everything seen in the run, so they can show optional keys that the lexicons require.

### `_health`

```
{
  version: string
}
```

### `app.bsky.actor.getPreferences`

```
{
  preferences: [ → app.bsky.actor.defs#contentLabelPref
  | → app.bsky.actor.defs#adultContentPref
  | → app.bsky.actor.defs#threadViewPref
  | → app.bsky.actor.defs#feedViewPref
  | → app.bsky.actor.defs#labelersPref
  | → app.bsky.actor.defs#personalDetailsPref
  | → app.bsky.actor.defs#savedFeedsPrefV2
  | → app.bsky.actor.defs#savedFeedsPref
  | → app.bsky.actor.defs#bskyAppStatePref
  | → app.bsky.actor.defs#declaredAgePref ]
}
```

### `app.bsky.actor.getProfile`

```
{
  associated: {
    activitySubscription: {
      allowSubscriptions: string
    }
    chat: {
      allowGroupInvites?: string
      allowIncoming: "all" | "following" | "none"
    }
    feedgens: integer
    labeler: boolean
    lists: integer
    starterPacks: integer
  }
  avatar: string<url>
  banner?: string<url>
  createdAt: string<datetime>
  description: string
  did: string<did>
  displayName: string
  followersCount: integer
  followsCount: integer
  handle: string
  indexedAt: string<datetime>
  labels: [ empty
  | {
    cid?: string<cid>
    cts: string<datetime>
    neg?: boolean
    src: string<did>
    uri: string<at-uri> | string<did>
    val: string
    ver?: integer
  }
  | {
    cid: string<cid>
    cts: string<datetime>
    src: string<did>
    uri: string<at-uri>
    val: string
  } ]
  links?: [{
    cid: string<cid>
    icon?: string<url>
    labels: [ empty ]
    title: string
    uri: string<at-uri>
    url: string<url>
  }]
  pinnedPost?: {
    cid: string<cid>
    uri: string<at-uri>
  }
  postsCount: integer
  pronouns?: string
  verification?: {
    trustedVerifierStatus: "none"
    verifications: [{
      createdAt: string<datetime>
      isValid: boolean
      issuer: string<did>
      issuerDisplayName: string
      issuerHandle: string
      uri: string<at-uri>
    }]
    verifiedStatus: "valid"
  }
  viewer: {
    blockedBy: boolean
    following?: string<at-uri>
    knownFollowers: {
      count: integer
      followers: [{
        associated: {
          activitySubscription: {
            allowSubscriptions: string
          }
          chat?: {
            allowGroupInvites?: string
            allowIncoming: "all" | "following" | "none"
          }
          germ?: {
            messageMeUrl: string<url>
            showButtonTo: string
          }
        }
        avatar: string<url>
        createdAt: string<datetime>
        did: string<did>
        displayName?: string
        handle: string
        labels: [{
          cid?: string<cid>
          cts: string<datetime>
          neg?: boolean
          src: string<did>
          uri: string<at-uri> | string<did>
          val: string
          ver?: integer
        }]
        pronouns?: string
        verification?: {
          trustedVerifierStatus: "none"
          verifications: [{
            createdAt: string<datetime>
            isValid: boolean
            issuer: string<did>
            issuerDisplayName: string
            issuerHandle: string
            uri: string<at-uri>
          }]
          verifiedStatus: "valid"
        }
        viewer: {
          blockedBy: boolean
          followedBy?: string<at-uri>
          following: string<at-uri>
          muted: boolean
          mutedOnlyQuoteposts: boolean
          mutedOnlyReposts: boolean
        }
      }]
    }
    muted: boolean
    mutedOnlyQuoteposts: boolean
    mutedOnlyReposts: boolean
  }
}
```

### `app.bsky.actor.getProfiles`

```
{
  profiles: [{
    associated: {
      activitySubscription: {
        allowSubscriptions: string
      }
      chat: {
        allowIncoming: "following"
      }
      feedgens: integer
      labeler: boolean
      lists: integer
      starterPacks: integer
    }
    avatar: string<url>
    banner: string<url>
    createdAt: string<datetime>
    description: string
    did: string<did>
    displayName: string
    followersCount: integer
    followsCount: integer
    handle: string
    indexedAt: string<datetime>
    labels: [ empty ]
    postsCount: integer
    viewer: {
      blockedBy: boolean
      knownFollowers: {
        count: integer
        followers: [{
          associated: {
            activitySubscription: {
              allowSubscriptions: string
            }
            chat?: {
              allowGroupInvites?: string
              allowIncoming: "all" | "following" | "none"
            }
          }
          avatar: string<url>
          createdAt: string<datetime>
          did: string<did>
          displayName?: string
          handle: string
          labels: [ empty
          | {
            cid: string<cid>
            cts: string<datetime>
            src: string<did>
            uri: string<at-uri>
            val: string
          } ]
          viewer: {
            blockedBy: boolean
            followedBy: string<at-uri>
            following: string<at-uri>
            muted: boolean
            mutedOnlyQuoteposts: boolean
            mutedOnlyReposts: boolean
          }
        }]
      }
      muted: boolean
      mutedOnlyQuoteposts: boolean
      mutedOnlyReposts: boolean
    }
  }]
}
```

### `app.bsky.actor.searchActorsTypeahead`

```
{
  actors: [{
    associated: {
      activitySubscription: {
        allowSubscriptions: string
      }
      chat?: {
        allowGroupInvites?: string
        allowIncoming: "all" | "following" | "none"
      }
      germ?: {
        messageMeUrl: string<url>
        showButtonTo: string
      }
    }
    avatar: string<url>
    createdAt: string<datetime>
    did: string<did>
    displayName: string
    handle: string
    labels: [{
      cts: string<datetime>
      src: string<did>
      uri: string<did>
      val: string
      ver: integer
    }]
    status?: {
      cid: string<cid>
      embed: → app.bsky.embed.external#view
      expiresAt: string<datetime>
      isActive: boolean
      labels: [ empty ]
      record: → app.bsky.actor.status
      status: "app.bsky.actor.status#live"
      uri: string<at-uri>
    }
    verification?: {
      trustedVerifierStatus: "none" | "valid"
      verifications: [{
        createdAt: string<datetime>
        isValid: boolean
        issuer: string<did>
        issuerDisplayName: string
        issuerHandle: string
        uri: string<at-uri>
      }]
      verifiedStatus: "none" | "valid"
    }
    viewer: {
      blockedBy: boolean
      following?: string<at-uri>
      muted: boolean
      mutedOnlyQuoteposts: boolean
      mutedOnlyReposts: boolean
    }
  }]
}
```

### `app.bsky.ageassurance.getConfig`

```
→ app.bsky.ageassurance.defs#config
```

### `app.bsky.ageassurance.getState`

```
{
  metadata: {
    accountCreatedAt: string<datetime>
  }
  state: {
    access: string
    status: "unknown"
  }
}
```

### `app.bsky.draft.getDrafts`

```
{
  cursor: string<empty>
  drafts: [ empty ]
}
```

### `app.bsky.feed.getAuthorFeed`

```
{
  cursor: string<datetime>
  feed: [{
    opThreadPostCount?: integer
    opThreadPostIndex?: integer
    post: {
      author: → ProfileViewBasic
      bookmarkCount: integer
      cid: string<cid>
      embed?: → app.bsky.embed.images#view
      | → app.bsky.embed.record#view
      | → app.bsky.embed.external#view
      | → app.bsky.embed.gallery#view
      | → app.bsky.embed.recordWithMedia#view
      indexedAt: string<datetime>
      labels: [{
        cid: string<cid>
        cts: string<datetime>
        src: string<did>
        uri: string<at-uri>
        val: string
        ver: integer
      }]
      likeCount: integer
      quoteCount: integer
      record: → app.bsky.feed.post
      replyCount: integer
      repostCount: integer
      threadgate?: {
        cid: string<cid>
        lists: [ empty ]
        record: → app.bsky.feed.threadgate
        uri: string<at-uri>
      }
      uri: string<at-uri>
      viewer: {
        bookmarked: boolean
        embeddingDisabled: boolean
        knownLikers?: {
          actors: [{
            associated: {
              activitySubscription: {
                allowSubscriptions: string
              }
              chat: {
                allowIncoming: "all" | "following"
              }
            }
            avatar: string<url>
            createdAt: string<datetime>
            did: string<did>
            displayName: string
            handle: string
            labels: [{
              cid: string<cid>
              cts: string<datetime>
              src: string<did>
              uri: string<at-uri>
              val: string
            }]
            pronouns?: string
            verification?: {
              trustedVerifierStatus: "none"
              verifications: [{
                createdAt: string<datetime>
                isValid: boolean
                issuer: string<did>
                issuerDisplayName: string
                issuerHandle: string
                uri: string<at-uri>
              }]
              verifiedStatus: "valid"
            }
            viewer: {
              blockedBy: boolean
              following: string<at-uri>
              muted: boolean
              mutedOnlyQuoteposts: boolean
              mutedOnlyReposts: boolean
            }
          }]
          count: integer
        }
        replyDisabled?: boolean
        threadMuted: boolean
      }
    }
    reason?: → app.bsky.feed.defs#reasonPin
    | → app.bsky.feed.defs#reasonRepost
    reply?: {
      grandparentAuthor?: {
        associated: {
          activitySubscription: {
            allowSubscriptions: string
          }
          chat: {
            allowGroupInvites?: string
            allowIncoming: "all" | "none"
          }
        }
        avatar: string<url>
        createdAt: string<datetime>
        did: string<did>
        displayName: string
        handle: string
        labels: [{
          cid: string<cid>
          cts: string<datetime>
          src: string<did>
          uri: string<at-uri>
          val: string
        }]
        viewer: {
          blockedBy: boolean
          muted: boolean
          mutedOnlyQuoteposts: boolean
          mutedOnlyReposts: boolean
        }
      }
      parent: → app.bsky.feed.defs#postView
      root: → app.bsky.feed.defs#postView
    }
  }]
}
```

### `app.bsky.feed.getFeed`

```
{
  cursor: string
  feed: [{
    feedContext: string
    opThreadPostCount?: integer
    opThreadPostIndex?: integer
    post: {
      author: → ProfileViewBasic
      bookmarkCount: integer
      cid: string<cid>
      embed?: → app.bsky.embed.images#view
      | → app.bsky.embed.external#view
      | → app.bsky.embed.record#view
      | → app.bsky.embed.video#view
      indexedAt: string<datetime>
      labels: [ empty ]
      likeCount: integer
      quoteCount: integer
      record: → app.bsky.feed.post
      replyCount: integer
      repostCount: integer
      threadgate?: {
        cid: string<cid>
        lists: [ empty ]
        record: → app.bsky.feed.threadgate
        uri: string<at-uri>
      }
      uri: string<at-uri>
    }
    reqId: string
  }]
}
```

### `app.bsky.feed.getFeedGenerators`

```
{
  feeds: [{
    acceptsInteractions?: boolean
    avatar?: string<url>
    cid: string<cid>
    creator: → ProfileView (creator)
    description: string
    did: string<did>
    displayName: string
    indexedAt: string<datetime>
    labels: [ empty ]
    likeCount: integer
    uri: string<at-uri>
    viewer: {}
  }]
}
```

### `app.bsky.feed.getPostThread`

```
{
  thread: → app.bsky.feed.defs#threadViewPost
}
```

### `app.bsky.feed.getTimeline`

```
{
  cursor: string<datetime>
  feed: [{
    opThreadPostCount?: integer
    opThreadPostIndex?: integer
    post: {
      author: → ProfileViewBasic
      bookmarkCount: integer
      cid: string<cid>
      embed?: → app.bsky.embed.external#view
      | → app.bsky.embed.record#view
      | → app.bsky.embed.images#view
      | → app.bsky.embed.video#view
      | → app.bsky.embed.recordWithMedia#view
      indexedAt: string<datetime>
      labels: [ empty ]
      likeCount: integer
      quoteCount: integer
      record: → app.bsky.feed.post
      replyCount: integer
      repostCount: integer
      threadgate?: {
        cid: string<cid>
        lists: [ empty ]
        record: → app.bsky.feed.threadgate
        uri: string<at-uri>
      }
      uri: string<at-uri>
      viewer: {
        bookmarked: boolean
        embeddingDisabled: boolean
        knownLikers?: {
          actors: [{
            associated: {
              activitySubscription: {
                allowSubscriptions: string
              }
              chat?: {
                allowGroupInvites?: string
                allowIncoming: "all" | "following" | "none"
              }
            }
            avatar: string<url>
            createdAt: string<datetime>
            did: string<did>
            displayName: string
            handle: string
            labels: [ empty
            | {
              cid: string<cid>
              cts: string<datetime>
              src: string<did>
              uri: string<at-uri>
              val: string
            } ]
            pronouns?: string
            status?: {
              cid: string<cid>
              embed: → app.bsky.embed.external#view
              expiresAt: string<datetime>
              isActive: boolean
              labels: [ empty ]
              record: → app.bsky.actor.status
              status: "app.bsky.actor.status#live"
              uri: string<at-uri>
            }
            verification?: {
              trustedVerifierStatus: "none"
              verifications: [{
                createdAt: string<datetime>
                isValid: boolean
                issuer: string<did>
                issuerDisplayName: string
                issuerHandle: string
                uri: string<at-uri>
              }]
              verifiedStatus: "valid"
            }
            viewer: {
              blockedBy: boolean
              followedBy?: string<at-uri>
              following: string<at-uri>
              muted: boolean
              mutedOnlyQuoteposts: boolean
              mutedOnlyReposts: boolean
            }
          }]
          count: integer
        }
        replyDisabled?: boolean
        threadMuted: boolean
      }
    }
    reason?: → app.bsky.feed.defs#reasonRepost
    reply?: {
      grandparentAuthor?: {
        associated: {
          activitySubscription: {
            allowSubscriptions: string
          }
          chat?: {
            allowGroupInvites?: string
            allowIncoming: "all" | "following" | "none"
          }
        }
        avatar: string<url>
        createdAt: string<datetime>
        did: string<did>
        displayName: string
        handle: string
        labels: [{
          cid?: string<cid>
          cts: string<datetime>
          neg?: boolean
          src: string<did>
          uri: string<at-uri> | string<did>
          val: string
          ver?: integer
        }]
        pronouns?: string
        verification?: {
          trustedVerifierStatus: "none"
          verifications: [{
            createdAt: string<datetime>
            isValid: boolean
            issuer: string<did>
            issuerDisplayName: string
            issuerHandle: string
            uri: string<at-uri>
          }]
          verifiedStatus: "valid"
        }
        viewer: {
          blockedBy: boolean
          followedBy?: string<at-uri>
          following?: string<at-uri>
          muted: boolean
          mutedOnlyQuoteposts: boolean
          mutedOnlyReposts: boolean
        }
      }
      parent: → app.bsky.feed.defs#postView
      root: → app.bsky.feed.defs#postView
    }
  }]
  startCursor: string<datetime>
}
```

### `app.bsky.graph.getFollows`

```
{
  cursor: string
  follows: [{
    associated: {
      activitySubscription: {
        allowSubscriptions: string
      }
      chat?: {
        allowGroupInvites?: string
        allowIncoming: "all" | "following" | "none"
      }
    }
    avatar: string<url>
    createdAt: string<datetime>
    description: string
    did: string<did>
    displayName: string
    handle: string
    indexedAt: string<datetime>
    labels: [ empty ]
    pronouns?: string
    verification?: {
      trustedVerifierStatus: "none"
      verifications: [{
        createdAt: string<datetime>
        isValid: boolean
        issuer: string<did>
        issuerDisplayName: string
        issuerHandle: string
        uri: string<at-uri>
      }]
      verifiedStatus: "valid"
    }
    viewer: {
      blockedBy: boolean
      following: string<at-uri>
      muted: boolean
      mutedOnlyQuoteposts: boolean
      mutedOnlyReposts: boolean
    }
  }]
  subject: {
    associated: {
      activitySubscription: {
        allowSubscriptions: string
      }
      chat: {
        allowIncoming: "following"
      }
    }
    avatar: string<url>
    createdAt: string<datetime>
    description: string
    did: string<did>
    displayName: string
    handle: string
    indexedAt: string<datetime>
    labels: [ empty ]
    viewer: {
      blockedBy: boolean
      muted: boolean
      mutedOnlyQuoteposts: boolean
      mutedOnlyReposts: boolean
    }
  }
}
```

### `app.bsky.graph.getList`

```
{
  items: [{
    subject: {
      associated: {
        activitySubscription: {
          allowSubscriptions: string
        }
        chat: {
          allowIncoming: "all"
        }
      }
      avatar: string<url>
      createdAt: string<datetime>
      description: string
      did: string<did>
      displayName: string
      handle: string
      indexedAt: string<datetime>
      labels: [ empty ]
      viewer: {
        blockedBy: boolean
        following: string<at-uri>
        muted: boolean
        mutedOnlyQuoteposts: boolean
        mutedOnlyReposts: boolean
      }
    }
    uri: string<at-uri>
  }]
  list: {
    cid: string<cid>
    creator: → ProfileView (creator)
    description: string<empty>
    indexedAt: string<datetime>
    labels: [ empty ]
    listItemCount: integer
    name: string
    purpose: "app.bsky.graph.defs#curatelist"
    uri: string<at-uri>
    viewer: {
      muted: boolean
    }
  }
}
```

### `app.bsky.graph.getLists`

```
{
  lists: [{
    cid: string<cid>
    creator: → ProfileView (creator)
    description: string<empty>
    indexedAt: string<datetime>
    labels: [ empty ]
    listItemCount: integer
    name: string
    purpose: "app.bsky.graph.defs#curatelist"
    uri: string<at-uri>
    viewer: {
      muted: boolean
    }
  }]
}
```

### `app.bsky.graph.getSuggestedFollowsByActor`

```
{
  recIdStr: string
  suggestions: [{
    associated: {
      activitySubscription: {
        allowSubscriptions: string
      }
      chat?: {
        allowGroupInvites?: string
        allowIncoming: "all" | "following" | "none"
      }
    }
    avatar: string<url>
    createdAt: string<datetime>
    description: string
    did: string<did>
    displayName: string
    handle: string
    indexedAt: string<datetime>
    labels: [{
      cid: string<cid>
      cts: string<datetime>
      src: string<did>
      uri: string<at-uri>
      val: string
    }]
    pronouns?: string
    viewer: {
      blockedBy: boolean
      muted: boolean
      mutedOnlyQuoteposts: boolean
      mutedOnlyReposts: boolean
    }
  }]
}
```

### `app.bsky.labeler.getServices`

```
{
  views: [ → app.bsky.labeler.defs#labelerViewDetailed ]
}
```

### `app.bsky.notification.getGroupedNotifications`

```
{
  cursor: string<datetime>
  groups: [ → app.bsky.notification.getGroupedNotifications#group ]
  relatedViews: [ → app.bsky.actor.defs#profileViewBasic
  | → app.bsky.feed.defs#postView ]
  seenAt: string<datetime>
}
```

### `app.bsky.notification.listNotifications`

```
{
  cursor: string<datetime>
  notifications: [{
    author: → ProfileViewBasic
    cid: string<cid>
    indexedAt: string<datetime>
    isRead: boolean
    labels: [ empty ]
    reason: "like" | "like-via-repost" | "reply" | "repost"
    reasonSubject: string<at-uri>
    record: → app.bsky.feed.like
    | → app.bsky.feed.repost
    | → app.bsky.feed.post
    uri: string<at-uri>
  }]
  seenAt: string<datetime>
}
```

### `app.bsky.notification.updateSeen`

Request body:

```
{
  seenAt: string<datetime>
}
```

### `app.bsky.unspecced.getConfig`

```
{
  checkEmailConfirmed: boolean
  liveNow: [{
    did: string<did>
    domains: [ string ]
  }]
  topicsEnabled: boolean
}
```

### `app.bsky.unspecced.getPostThreadV2`

```
{
  hasOtherReplies: boolean
  thread: [{
    depth: integer
    uri: string<at-uri>
    value: → app.bsky.unspecced.defs#threadItemPost
  }]
}
```

### `app.bsky.unspecced.getTrends`

```
{
  recIdStr: string
  trends: [{
    actors: [{
      associated: {
        activitySubscription: {
          allowSubscriptions: string
        }
        chat?: {
          allowGroupInvites?: string
          allowIncoming: "all" | "following" | "none"
        }
      }
      avatar: string<url>
      createdAt: string<datetime>
      did: string<did>
      displayName: string
      handle: string
      labels: [{
        cid?: string<cid>
        cts: string<datetime>
        neg?: boolean
        src: string<did>
        uri: string<at-uri> | string<did>
        val: string
        ver?: integer
      }]
      pronouns?: string | string<empty>
      status?: {
        cid: string<cid>
        embed: → app.bsky.embed.external#view
        expiresAt: string<datetime>
        isActive: boolean
        labels: [ empty ]
        record: → app.bsky.actor.status
        status: "app.bsky.actor.status#live"
        uri: string<at-uri>
      }
      verification?: {
        trustedVerifierStatus: "none" | "valid"
        verifications: [{
          createdAt: string<datetime>
          isValid: boolean
          issuer: string<did>
          issuerDisplayName: string
          issuerHandle: string
          uri: string<at-uri>
        }]
        verifiedStatus: "valid"
      }
      viewer?: {
        blockedBy: boolean
        following?: string<at-uri>
        muted: boolean
        mutedOnlyQuoteposts: boolean
        mutedOnlyReposts: boolean
      }
    }]
    category: string
    description: string
    displayName: string
    link: string
    postCount: integer
    startedAt: string<datetime>
    status: "cooling" | "saturating" | "stale" | "trending"
    topic: string
  }]
}
```

### `chat.bsky.convo.getConvoAvailability`

```
{
  canChat: boolean
}
```

### `chat.bsky.convo.getLog`

```
{
  cursor: string
  logs: [ empty ]
}
```

### `chat.bsky.convo.getUnreadCounts`

```
{
  unreadAcceptedConvos: integer
  unreadRequestConvos: integer
}
```

### `com.atproto.identity.resolveHandle`

```
{
  error: "InvalidRequest"
  message: string
}
```

### `com.atproto.repo.getRecord`

```
{
  cid: string<cid>
  uri: string<at-uri>
  value: → chat.bsky.actor.declaration
}
```

### `com.atproto.server.createSession`

Request body:

```
{
  allowTakendown: boolean
  authFactorToken: string<empty>
  identifier: string
  password: string
}
```

```
{
  accessJwt: string<jwt>
  active: boolean
  did: string<did>
  didDoc: {
    <dynamic-key>: [ string<url> ]
    alsoKnownAs: [ string<at-uri> ]
    id: string<did>
    service: [{
      id: string
      serviceEndpoint: string<url>
      type: "AtprotoPersonalDataServer"
    }]
    verificationMethod: [{
      controller: string<did>
      id: string<did>
      publicKeyMultibase: string
      type: "Multikey"
    }]
  }
  email: string
  emailAuthFactor: boolean
  emailConfirmed: boolean
  handle: string
  refreshJwt: string<jwt>
}
```

### `com.atproto.server.describeServer`

```
{
  availableUserDomains: [ string ]
  did: string<did>
  inviteCodeRequired: boolean
  links: {
    privacyPolicy: string<url>
    termsOfService: string<url>
  }
  phoneVerificationRequired: boolean
}
```

### `com.atproto.server.getSession`

```
{
  active: boolean
  did: string<did>
  didDoc: {
    <dynamic-key>: [ string<url> ]
    alsoKnownAs: [ string<at-uri> ]
    id: string<did>
    service: [{
      id: string
      serviceEndpoint: string<url>
      type: "AtprotoPersonalDataServer"
    }]
    verificationMethod: [{
      controller: string<did>
      id: string<did>
      publicKeyMultibase: string
      type: "Multikey"
    }]
  }
  email: string
  emailAuthFactor: boolean
  emailConfirmed: boolean
  handle: string
}
```

### `tools.ozone.inbox.getUnreadCount`

```
{
  unreadCounts: {
    accountStatus: integer
    reports: integer
    subjects: integer
    total: integer
  }
}
```

## Shared definitions

Objects with a `$type` (and `author`/`by`/`creator` profile objects) are merged across all
responses and shown once here.

#### ProfileView (creator)

```
{
  associated: {
    activitySubscription: {
      allowSubscriptions: string
    }
    chat?: {
      allowGroupInvites?: string
      allowIncoming: "all" | "following" | "none"
    }
    germ?: {
      messageMeUrl: string<url>
      showButtonTo: string
    }
    labeler?: boolean
  }
  avatar?: string<url>
  createdAt: string<datetime>
  description?: string
  did: string<did>
  displayName: string
  handle: string
  indexedAt: string<datetime>
  labels: [ {
    cts: string<datetime>
    neg?: boolean
    src: string<did>
    uri: string<did>
    val: string
    ver: integer
  }
  | empty
  | {
    cts: string<datetime>
    neg: boolean
    src: string<did>
    uri: string<did>
    val: string
    ver: integer
  } ]
  pronouns?: string
  status?: {
    cid: string<cid>
    embed: → app.bsky.embed.external#view
    expiresAt: string<datetime>
    isActive: boolean
    labels: [ empty ]
    record: → app.bsky.actor.status
    status: "app.bsky.actor.status#live"
    uri: string<at-uri>
  }
  verification?: {
    trustedVerifierStatus: "none" | "valid"
    verifications: [{
      createdAt: string<datetime>
      isValid: boolean
      issuer: string<did>
      issuerDisplayName: string
      issuerHandle: string
      uri: string<at-uri>
    }]
    verifiedStatus: "none" | "valid"
  }
  viewer?: {
    blockedBy: boolean
    following?: string<at-uri>
    muted: boolean
    mutedOnlyQuoteposts: boolean
    mutedOnlyReposts: boolean
  }
}
```

#### ProfileViewBasic

```
{
  associated: {
    activitySubscription: {
      allowSubscriptions: string
    }
    chat?: {
      allowGroupInvites?: string
      allowIncoming: "all" | "following" | "none"
    }
    germ?: {
      messageMeUrl: string<url>
      showButtonTo: string
    }
  }
  avatar: string<url>
  createdAt: string<datetime>
  description?: string
  did: string<did>
  displayName?: string | string<empty>
  handle: string
  indexedAt?: string<datetime>
  labels: [ {
    cid: string<cid>
    cts: string<datetime>
    src: string<did>
    uri: string<at-uri>
    val: string
  }
  | empty
  | {
    cid?: string<cid>
    cts: string<datetime>
    neg?: boolean
    src: string<did>
    uri: string<at-uri> | string<did>
    val: string
    ver?: integer
  }
  | {
    cts: string<datetime>
    src: string<did>
    uri: string<did>
    val: string
    ver: integer
  } ]
  pronouns?: string
  status?: {
    cid: string<cid>
    embed: → app.bsky.embed.external#view
    expiresAt: string<datetime>
    isActive: boolean
    labels: [ empty ]
    record: → app.bsky.actor.status
    status: "app.bsky.actor.status#live"
    uri: string<at-uri>
  }
  verification?: {
    trustedVerifierStatus: "none" | "valid"
    verifications: [{
      createdAt: string<datetime>
      isValid: boolean
      issuer: string<did>
      issuerDisplayName: string
      issuerHandle: string
      uri: string<at-uri>
    }]
    verifiedStatus: "valid"
  }
  viewer?: {
    blockedBy: boolean
    followedBy?: string<at-uri>
    following?: string<at-uri>
    muted: boolean
    mutedOnlyQuoteposts: boolean
    mutedOnlyReposts: boolean
  }
}
```

#### app.bsky.actor.defs#adultContentPref

```
{
  $type: "app.bsky.actor.defs#adultContentPref"
  enabled: boolean
}
```

#### app.bsky.actor.defs#bskyAppStatePref

```
{
  $type: "app.bsky.actor.defs#bskyAppStatePref"
  nuxs: [{
    completed: boolean
    id: string
  }]
}
```

#### app.bsky.actor.defs#contentLabelPref

```
{
  $type: "app.bsky.actor.defs#contentLabelPref"
  label: string
  labelerDid?: string<did>
  visibility: "ignore" | "warn"
}
```

#### app.bsky.actor.defs#declaredAgePref

```
{
  $type: "app.bsky.actor.defs#declaredAgePref"
  isOverAge13: boolean
  isOverAge16: boolean
  isOverAge18: boolean
}
```

#### app.bsky.actor.defs#feedViewPref

```
{
  $type: "app.bsky.actor.defs#feedViewPref"
  feed: string
  hideReplies: boolean
  hideRepliesByLikeCount: integer
  hideRepliesByUnfollowed: boolean
}
```

#### app.bsky.actor.defs#labelersPref

```
{
  $type: "app.bsky.actor.defs#labelersPref"
  labelers: [{
    did: string<did>
  }]
}
```

#### app.bsky.actor.defs#personalDetailsPref

```
{
  $type: "app.bsky.actor.defs#personalDetailsPref"
  birthDate: string<datetime>
}
```

#### app.bsky.actor.defs#profileViewBasic

```
{
  $type: "app.bsky.actor.defs#profileViewBasic"
  associated: {
    activitySubscription: {
      allowSubscriptions: string
    }
    chat?: {
      allowGroupInvites?: string
      allowIncoming: "all" | "following" | "none"
    }
    germ?: {
      messageMeUrl: string<url>
      showButtonTo: string
    }
  }
  avatar?: string<url>
  createdAt: string<datetime>
  did: string<did>
  displayName?: string | string<empty>
  handle: string
  labels: [{
    cid?: string<cid>
    cts: string<datetime>
    neg?: boolean
    src: string<did>
    uri: string<at-uri> | string<did>
    val: string
    ver?: integer
  }]
  pronouns?: string | string<empty>
  verification?: {
    trustedVerifierStatus: "none"
    verifications: [{
      createdAt: string<datetime>
      isValid: boolean
      issuer: string<did>
      issuerDisplayName: string
      issuerHandle: string
      uri: string<at-uri>
    }]
    verifiedStatus: "valid"
  }
  viewer: {
    blockedBy: boolean
    followedBy?: string<at-uri>
    following?: string<at-uri>
    knownFollowers?: {
      count: integer
      followers: [{
        associated: {
          activitySubscription: {
            allowSubscriptions: string
          }
          chat?: {
            allowGroupInvites?: string
            allowIncoming: "following" | "none"
          }
        }
        avatar: string<url>
        createdAt: string<datetime>
        did: string<did>
        displayName: string
        handle: string
        labels: [ empty ]
        verification?: {
          trustedVerifierStatus: "none"
          verifications: [{
            createdAt: string<datetime>
            isValid: boolean
            issuer: string<did>
            issuerDisplayName: string
            issuerHandle: string
            uri: string<at-uri>
          }]
          verifiedStatus: "valid"
        }
        viewer: {
          blockedBy: boolean
          followedBy?: string<at-uri>
          following: string<at-uri>
          muted: boolean
          mutedOnlyQuoteposts: boolean
          mutedOnlyReposts: boolean
        }
      }]
    }
    muted: boolean
    mutedOnlyQuoteposts: boolean
    mutedOnlyReposts: boolean
  }
}
```

#### app.bsky.actor.defs#savedFeedsPref

```
{
  $type: "app.bsky.actor.defs#savedFeedsPref"
  pinned: [ string<at-uri> ]
  saved: [ string<at-uri> ]
}
```

#### app.bsky.actor.defs#savedFeedsPrefV2

```
{
  $type: "app.bsky.actor.defs#savedFeedsPrefV2"
  items: [{
    id: string
    pinned: boolean
    type: "feed" | "timeline"
    value: string | string<at-uri>
  }]
}
```

#### app.bsky.actor.defs#threadViewPref

```
{
  $type: "app.bsky.actor.defs#threadViewPref"
  lab_treeViewEnabled: boolean
}
```

#### app.bsky.actor.status

```
{
  $type: "app.bsky.actor.status"
  createdAt: string<datetime>
  durationMinutes: integer
  embed: → app.bsky.embed.external
  status: "app.bsky.actor.status#live"
}
```

#### app.bsky.ageassurance.defs#config

```
{
  $type: "app.bsky.ageassurance.defs#config"
  regions: [{
    additionalVerificationMethods?: [ string ]
    countryCode: string
    minAccessAge: integer
    platforms?: [ string ]
    regionCode?: string
    rules: [ → app.bsky.ageassurance.defs#configRegionRuleIfAssuredOverAge
    | → app.bsky.ageassurance.defs#configRegionRuleIfDeclaredOverAge
    | → app.bsky.ageassurance.defs#configRegionRuleDefault
    | → app.bsky.ageassurance.defs#configRegionRuleIfAccountNewerThan ]
  }]
}
```

#### app.bsky.ageassurance.defs#configRegionRuleDefault

```
{
  $type: "app.bsky.ageassurance.defs#configRegionRuleDefault"
  access: string
}
```

#### app.bsky.ageassurance.defs#configRegionRuleIfAccountNewerThan

```
{
  $type: "app.bsky.ageassurance.defs#configRegionRuleIfAccountNewerThan"
  access: string
  date: string<datetime>
}
```

#### app.bsky.ageassurance.defs#configRegionRuleIfAssuredOverAge

```
{
  $type: "app.bsky.ageassurance.defs#configRegionRuleIfAssuredOverAge"
  access: string
  age: integer
}
```

#### app.bsky.ageassurance.defs#configRegionRuleIfDeclaredOverAge

```
{
  $type: "app.bsky.ageassurance.defs#configRegionRuleIfDeclaredOverAge"
  access: string
  age: integer
}
```

#### app.bsky.embed.external

```
{
  $type: "app.bsky.embed.external"
  captions?: [ empty ]
  external: → app.bsky.embed.external#external
  | {
    description: string
    thumb: {
      $type: string
      mimeType: string
      ref: {
        $link: string<cid>
      }
      size: integer
    }
    title: string
    uri: string<url>
  }
  | {
    associatedRefs?: [ → com.atproto.repo.strongRef ]
    description: string | string<empty>
    thumb?: {
      $type: string
      mimeType: string
      ref: {
        $link: string<cid>
      }
      size: integer
    }
    title: string | string<empty>
    uri: string<url>
  }
  | {
    associatedRefs?: [ → com.atproto.repo.strongRef ]
    description: string
    thumb?: {
      $type: string
      mimeType: string
      ref: {
        $link: string<cid>
      }
      size: integer
    }
    title: string
    uri: string<url>
  }
  | {
    description: string | string<empty>
    thumb?: {
      $type: string
      mimeType: string
      ref: {
        $link: string<cid>
      }
      size: integer
    }
    title: string | string<empty>
    uri: string<url>
  }
  | {
    description: string
    title: string
    uri: string<url>
  }
  images?: [ empty ]
  record?: null
  video?: null
}
```

#### app.bsky.embed.external#colorRGB

```
{
  $type: "app.bsky.embed.external#colorRGB"
  b: integer
  g: integer
  r: integer
}
```

#### app.bsky.embed.external#external

```
{
  $type: "app.bsky.embed.external#external"
  description: string
  thumb: {
    $type: string
    mimeType: string
    ref: {
      $link: string<cid>
    }
    size: integer
  }
  title: string
  uri: string<url>
}
```

#### app.bsky.embed.external#view

```
{
  $type: "app.bsky.embed.external#view"
  external: {
    associatedProfiles?: [{
      associated: {
        activitySubscription: {
          allowSubscriptions: string
        }
      }
      avatar: string<url>
      createdAt: string<datetime>
      did: string<did>
      displayName: string
      handle: string
      labels: [ empty ]
      verification: {
        trustedVerifierStatus: "none"
        verifications: [{
          createdAt: string<datetime>
          isValid: boolean
          issuer: string<did>
          issuerDisplayName: string
          issuerHandle: string
          uri: string<at-uri>
        }]
        verifiedStatus: "valid"
      }
      viewer: {
        blockedBy: boolean
        muted: boolean
        mutedOnlyQuoteposts: boolean
        mutedOnlyReposts: boolean
      }
    }]
    associatedRefs?: [ → com.atproto.repo.strongRef ]
    createdAt?: string<datetime>
    description: string | string<empty>
    readingTime?: integer
    source?: → app.bsky.embed.external#viewExternalSource
    thumb?: string<url>
    title: string | string<empty>
    updatedAt?: string<datetime>
    uri: string<url>
  }
}
```

#### app.bsky.embed.external#viewExternalSource

```
{
  $type: "app.bsky.embed.external#viewExternalSource"
  description: string<empty>
  icon: string<url>
  theme: {
    accentForegroundRGB: → app.bsky.embed.external#colorRGB
    accentRGB: → app.bsky.embed.external#colorRGB
    backgroundRGB: → app.bsky.embed.external#colorRGB
    foregroundRGB: → app.bsky.embed.external#colorRGB
  }
  title: string
  uri: string<url>
}
```

#### app.bsky.embed.gallery

```
{
  $type: "app.bsky.embed.gallery"
  items: [ → app.bsky.embed.gallery#image ]
}
```

#### app.bsky.embed.gallery#image

```
{
  $type: "app.bsky.embed.gallery#image"
  alt: string | string<empty>
  aspectRatio: {
    height: integer
    width: integer
  }
  image: {
    $type: string
    mimeType: string
    ref: {
      $link: string<cid>
    }
    size: integer
  }
}
```

#### app.bsky.embed.gallery#view

```
{
  $type: "app.bsky.embed.gallery#view"
  items: [ → app.bsky.embed.gallery#viewImage ]
}
```

#### app.bsky.embed.gallery#viewImage

```
{
  $type: "app.bsky.embed.gallery#viewImage"
  alt: string | string<empty>
  aspectRatio: {
    height: integer
    width: integer
  }
  fullsize: string<url>
  thumbnail: string<url>
}
```

#### app.bsky.embed.images

```
{
  $type: "app.bsky.embed.images"
  captions?: [ empty ]
  external?: null
  images: [{
    $type?: "app.bsky.embed.images#image"
    alt: string | string<empty>
    aspectRatio: {
      $type?: "app.bsky.embed.defs#aspectRatio"
      height: integer
      width: integer
    }
    image: {
      $type: string
      mimeType: string
      ref: {
        $link: string<cid>
      }
      size: integer
    }
  }]
  record?: null
  video?: null
}
```

#### app.bsky.embed.images#view

```
{
  $type: "app.bsky.embed.images#view"
  images: [{
    alt: string | string<empty>
    aspectRatio: {
      $type?: "app.bsky.embed.defs#aspectRatio"
      height: integer
      width: integer
    }
    fullsize: string<url>
    thumb: string<url>
  }]
}
```

#### app.bsky.embed.record

```
{
  $type: "app.bsky.embed.record"
  record: {
    cid: string<cid>
    uri: string<at-uri>
  }
}
```

#### app.bsky.embed.record#view

```
{
  $type: "app.bsky.embed.record#view"
  record: → app.bsky.embed.record#viewRecord
}
```

#### app.bsky.embed.record#viewRecord

```
{
  $type: "app.bsky.embed.record#viewRecord"
  author: → ProfileViewBasic
  cid: string<cid>
  embeds?: [ → app.bsky.embed.external#view | → app.bsky.embed.images#view | → app.bsky.embed.record#view | → app.bsky.embed.recordWithMedia#view | → app.bsky.embed.video#view
  | → app.bsky.embed.video#view ]
  indexedAt: string<datetime>
  labels: [ empty ]
  likeCount: integer
  opThreadPostCount?: integer
  opThreadPostIndex?: integer
  quoteCount: integer
  replyCount: integer
  repostCount: integer
  uri: string<at-uri>
  value: → app.bsky.feed.post
}
```

#### app.bsky.embed.recordWithMedia

```
{
  $type: "app.bsky.embed.recordWithMedia"
  media: → app.bsky.embed.external | → app.bsky.embed.images | → app.bsky.embed.video
  record: → app.bsky.embed.record
}
```

#### app.bsky.embed.recordWithMedia#view

```
{
  $type: "app.bsky.embed.recordWithMedia#view"
  media: → app.bsky.embed.external#view | → app.bsky.embed.images#view | → app.bsky.embed.video#view
  record: {
    record: → app.bsky.embed.record#viewRecord
  }
}
```

#### app.bsky.embed.video

```
{
  $type: "app.bsky.embed.video"
  alt?: string | string<empty>
  aspectRatio: {
    height: integer
    width: integer
  }
  captions?: [ → app.bsky.embed.video#caption ]
  presentation?: string
  video: {
    $type: string
    mimeType: string
    ref: {
      $link: string<cid>
    }
    size: integer
  }
}
```

#### app.bsky.embed.video#caption

```
{
  $type: "app.bsky.embed.video#caption"
  file: {
    $type: string
    mimeType: string
    ref: {
      $link: string<cid>
    }
    size: integer
  }
  lang: "en"
}
```

#### app.bsky.embed.video#view

```
{
  $type: "app.bsky.embed.video#view"
  alt?: string | string<empty>
  aspectRatio: {
    height: integer
    width: integer
  }
  cid: string<cid>
  playlist: string<url>
  presentation?: string
  thumbnail: string<url>
}
```

#### app.bsky.feed.defs#postView

```
{
  $type: "app.bsky.feed.defs#postView"
  author: → ProfileViewBasic
  bookmarkCount: integer
  cid: string<cid>
  embed?: → app.bsky.embed.external#view | → app.bsky.embed.images#view | → app.bsky.embed.record#view | → app.bsky.embed.recordWithMedia#view | → app.bsky.embed.video#view
  | → app.bsky.embed.images#view
  indexedAt: string<datetime>
  labels: [ empty ]
  likeCount: integer
  quoteCount: integer
  record: → app.bsky.feed.post
  replyCount: integer
  repostCount: integer
  threadgate?: {
    cid: string<cid>
    lists: [ empty ]
    record: → app.bsky.feed.threadgate
    uri: string<at-uri>
  }
  uri: string<at-uri>
  viewCount?: integer
  viewer: {
    bookmarked: boolean
    embeddingDisabled: boolean
    knownLikers?: {
      actors: [{
        associated: {
          activitySubscription: {
            allowSubscriptions: string
          }
          chat?: {
            allowGroupInvites?: string
            allowIncoming: "all" | "following" | "none"
          }
        }
        avatar: string<url>
        createdAt: string<datetime>
        did: string<did>
        displayName: string
        handle: string
        labels: [ empty
        | {
          cid: string<cid>
          cts: string<datetime>
          src: string<did>
          uri: string<at-uri>
          val: string
        } ]
        pronouns?: string
        verification?: {
          trustedVerifierStatus: "none"
          verifications: [{
            createdAt: string<datetime>
            isValid: boolean
            issuer: string<did>
            issuerDisplayName: string
            issuerHandle: string
            uri: string<at-uri>
          }]
          verifiedStatus: "valid"
        }
        viewer: {
          blockedBy: boolean
          followedBy?: string<at-uri>
          following: string<at-uri>
          muted: boolean
          mutedOnlyQuoteposts: boolean
          mutedOnlyReposts: boolean
        }
      }]
      count: integer
    }
    like?: string<at-uri>
    replyDisabled?: boolean
    repost?: string<at-uri>
    threadMuted: boolean
  }
}
```

#### app.bsky.feed.defs#reasonPin

```
{
  $type: "app.bsky.feed.defs#reasonPin"
}
```

#### app.bsky.feed.defs#reasonRepost

```
{
  $type: "app.bsky.feed.defs#reasonRepost"
  by: → ProfileViewBasic
  cid: string<cid>
  indexedAt: string<datetime>
  uri: string<at-uri>
}
```

#### app.bsky.feed.defs#threadViewPost

```
{
  $type: "app.bsky.feed.defs#threadViewPost"
  post: {
    author: → ProfileViewBasic
    bookmarkCount: integer
    cid: string<cid>
    embed?: → app.bsky.embed.images#view
    indexedAt: string<datetime>
    labels: [ empty ]
    likeCount: integer
    quoteCount: integer
    record: → app.bsky.feed.post
    replyCount: integer
    repostCount: integer
    uri: string<at-uri>
    viewer: {
      bookmarked: boolean
      embeddingDisabled: boolean
      threadMuted: boolean
    }
  }
  replies: [ empty | → app.bsky.feed.defs#threadViewPost ]
  threadContext: {}
}
```

#### app.bsky.feed.like

```
{
  $type: "app.bsky.feed.like"
  createdAt: string<datetime>
  subject: {
    cid: string<cid>
    uri: string<at-uri>
  }
  via?: {
    cid: string<cid>
    uri: string<at-uri>
  }
}
```

#### app.bsky.feed.post

```
{
  $type: "app.bsky.feed.post"
  allow?: [ empty ]
  createdAt: string<datetime>
  embed?: → app.bsky.embed.external | → app.bsky.embed.gallery | → app.bsky.embed.images | → app.bsky.embed.record | → app.bsky.embed.recordWithMedia | → app.bsky.embed.video
  | → app.bsky.embed.video
  facets?: [ empty | → app.bsky.richtext.facet
  | {
    features: [ → app.bsky.richtext.facet#link ]
    index: {
      byteEnd: integer
      byteStart: integer
    }
  }
  | {
    features: [ → app.bsky.richtext.facet#link
    | → app.bsky.richtext.facet#tag ]
    index: {
      byteEnd: integer
      byteStart: integer
    }
  }
  | {
    $type?: "app.bsky.richtext.facet"
    features: [ → app.bsky.richtext.facet#link
    | → app.bsky.richtext.facet#tag
    | → app.bsky.richtext.facet#mention ]
    index: {
      byteEnd: integer
      byteStart: integer
    }
  }
  | {
    $type?: "app.bsky.richtext.facet"
    features: [ → app.bsky.richtext.facet#mention
    | → app.bsky.richtext.facet#link ]
    index: {
      byteEnd: integer
      byteStart: integer
    }
  }
  | {
    features: [ → app.bsky.richtext.facet#tag
    | → app.bsky.richtext.facet#link ]
    index: {
      byteEnd: integer
      byteStart: integer
    }
  }
  | {
    $type?: "app.bsky.richtext.facet"
    features: [ → app.bsky.richtext.facet#link
    | → app.bsky.richtext.facet#mention ]
    index: {
      byteEnd: integer
      byteStart: integer
    }
  }
  | {
    $type?: "app.bsky.richtext.facet"
    features: [ → app.bsky.richtext.facet#link
    | → app.bsky.richtext.facet#mention
    | → app.bsky.richtext.facet#tag ]
    index: {
      byteEnd: integer
      byteStart: integer
    }
  } ]
  hiddenReplies?: [ empty ]
  langs?: [ string ]
  reply?: {
    parent: {
      cid: string<cid>
      uri: string<at-uri>
    }
    root: {
      cid: string<cid>
      uri: string<at-uri>
    }
  }
  tags?: [ empty ]
  text: string | string<empty>
}
```

#### app.bsky.feed.repost

```
{
  $type: "app.bsky.feed.repost"
  createdAt: string<datetime>
  subject: {
    cid: string<cid>
    uri: string<at-uri>
  }
}
```

#### app.bsky.feed.threadgate

```
{
  $type: "app.bsky.feed.threadgate"
  allow?: [ → app.bsky.feed.threadgate#followerRule | → app.bsky.feed.threadgate#followingRule | → app.bsky.feed.threadgate#mentionRule
  | → app.bsky.feed.threadgate#followingRule
  | → app.bsky.feed.threadgate#followerRule ]
  createdAt: string<datetime>
  hiddenReplies: [ empty | string<at-uri> ]
  post: string<at-uri>
}
```

#### app.bsky.feed.threadgate#followerRule

```
{
  $type: "app.bsky.feed.threadgate#followerRule"
}
```

#### app.bsky.feed.threadgate#followingRule

```
{
  $type: "app.bsky.feed.threadgate#followingRule"
}
```

#### app.bsky.feed.threadgate#mentionRule

```
{
  $type: "app.bsky.feed.threadgate#mentionRule"
}
```

#### app.bsky.labeler.defs#labelerViewDetailed

```
{
  $type: "app.bsky.labeler.defs#labelerViewDetailed"
  cid: string<cid>
  creator: → ProfileView (creator)
  indexedAt: string<datetime>
  labels: [ empty ]
  likeCount: integer
  policies: {
    labelValueDefinitions?: [{
      adultOnly: boolean
      blurs: string
      defaultSetting: string
      identifier: string
      locales: [{
        description: string
        lang: "en"
        name: string
      }]
      severity: string
    }]
    labelValues: [ string ]
  }
  reasonTypes?: [ "com.atproto.moderation.defs#reasonAppeal" | "com.atproto.moderation.defs#reasonMisleading" | "com.atproto.moderation.defs#reasonOther" | "com.atproto.moderation.defs#reasonRude" | "com.atproto.moderation.defs#reasonSexual" | "tools.ozone.report.defs#reasonAppeal" | "tools.ozone.report.defs#reasonChildSafetyCSAM" | "tools.ozone.report.defs#reasonChildSafetyEndangerment" | "tools.ozone.report.defs#reasonChildSafetyGroom" | "tools.ozone.report.defs#reasonChildSafetyHarassment" | "tools.ozone.report.defs#reasonChildSafetyMinorPrivacy" | "tools.ozone.report.defs#reasonChildSafetyOther" | "tools.ozone.report.defs#reasonChildSafetyPrivacy" | "tools.ozone.report.defs#reasonChildSafetyPromotion" | "tools.ozone.report.defs#reasonHarassmentDoxxing" | "tools.ozone.report.defs#reasonHarassmentHateSpeech" | "tools.ozone.report.defs#reasonHarassmentOther" | "tools.ozone.report.defs#reasonHarassmentTargeted" | "tools.ozone.report.defs#reasonHarassmentTroll" | "tools.ozone.report.defs#reasonMisleadingBot" | "tools.ozone.report.defs#reasonMisleadingElections" | "tools.ozone.report.defs#reasonMisleadingImpersonation" | "tools.ozone.report.defs#reasonMisleadingOther" | "tools.ozone.report.defs#reasonMisleadingScam" | "tools.ozone.report.defs#reasonMisleadingSpam" | "tools.ozone.report.defs#reasonOther" | "tools.ozone.report.defs#reasonRuleBanEvasion" | "tools.ozone.report.defs#reasonRuleOther" | "tools.ozone.report.defs#reasonRuleProhibitedSales" | "tools.ozone.report.defs#reasonRuleSiteSecurity" | "tools.ozone.report.defs#reasonSelfHarmContent" | "tools.ozone.report.defs#reasonSelfHarmED" | "tools.ozone.report.defs#reasonSelfHarmOther" | "tools.ozone.report.defs#reasonSelfHarmStunts" | "tools.ozone.report.defs#reasonSelfHarmSubstances" | "tools.ozone.report.defs#reasonSexualAbuseContent" | "tools.ozone.report.defs#reasonSexualAnimal" | "tools.ozone.report.defs#reasonSexualDeepfake" | "tools.ozone.report.defs#reasonSexualNCII" | "tools.ozone.report.defs#reasonSexualOther" | "tools.ozone.report.defs#reasonSexualUnlabeled" | "tools.ozone.report.defs#reasonViolenceAnimal" | "tools.ozone.report.defs#reasonViolenceExtremistContent" | "tools.ozone.report.defs#reasonViolenceGlorification" | "tools.ozone.report.defs#reasonViolenceGraphicContent" | "tools.ozone.report.defs#reasonViolenceOther" | "tools.ozone.report.defs#reasonViolenceThreats" | "tools.ozone.report.defs#reasonViolenceTrafficking" ]
  subjectCollections?: [ "app.bsky.actor.profile" | "app.bsky.feed.post" ]
  subjectTypes?: [ string ]
  uri: string<at-uri>
  viewer?: {
    like?: string<at-uri>
  }
}
```

#### app.bsky.notification.getGroupedNotifications#followBackNotification

```
{
  $type: "app.bsky.notification.getGroupedNotifications#followBackNotification"
  actor: string<did>
}
```

#### app.bsky.notification.getGroupedNotifications#followGroup

```
{
  $type: "app.bsky.notification.getGroupedNotifications#followGroup"
  items: [{
    actor: string<did>
  }]
}
```

#### app.bsky.notification.getGroupedNotifications#group

```
{
  $type: "app.bsky.notification.getGroupedNotifications#group"
  count: integer
  id: string
  indexedAt: string<datetime>
  isRead: boolean
  kind: → app.bsky.notification.getGroupedNotifications#likeGroup
  | → app.bsky.notification.getGroupedNotifications#likeViaRepostGroup
  | → app.bsky.notification.getGroupedNotifications#repostGroup
  | → app.bsky.notification.getGroupedNotifications#replyNotification
  | → app.bsky.notification.getGroupedNotifications#followGroup
  | → app.bsky.notification.getGroupedNotifications#repostViaRepostGroup
  | → app.bsky.notification.getGroupedNotifications#followBackNotification
}
```

#### app.bsky.notification.getGroupedNotifications#likeGroup

```
{
  $type: "app.bsky.notification.getGroupedNotifications#likeGroup"
  items: [{
    actor: string<did>
  }]
  post: string<at-uri>
}
```

#### app.bsky.notification.getGroupedNotifications#likeViaRepostGroup

```
{
  $type: "app.bsky.notification.getGroupedNotifications#likeViaRepostGroup"
  items: [{
    actor: string<did>
  }]
  post: string<at-uri>
  viaRepost: string<at-uri>
}
```

#### app.bsky.notification.getGroupedNotifications#replyNotification

```
{
  $type: "app.bsky.notification.getGroupedNotifications#replyNotification"
  parent: string<at-uri>
  post: string<at-uri>
}
```

#### app.bsky.notification.getGroupedNotifications#repostGroup

```
{
  $type: "app.bsky.notification.getGroupedNotifications#repostGroup"
  items: [{
    actor: string<did>
  }]
  post: string<at-uri>
}
```

#### app.bsky.notification.getGroupedNotifications#repostViaRepostGroup

```
{
  $type: "app.bsky.notification.getGroupedNotifications#repostViaRepostGroup"
  items: [{
    actor: string<did>
  }]
  post: string<at-uri>
  viaRepost: string<at-uri>
}
```

#### app.bsky.richtext.facet

```
{
  $type: "app.bsky.richtext.facet"
  features: [ → app.bsky.richtext.facet#mention
  | → app.bsky.richtext.facet#link ]
  index: {
    $type?: "app.bsky.richtext.facet#byteSlice"
    byteEnd: integer
    byteStart: integer
  }
}
```

#### app.bsky.richtext.facet#link

```
{
  $type: "app.bsky.richtext.facet#link"
  uri: string<url>
}
```

#### app.bsky.richtext.facet#mention

```
{
  $type: "app.bsky.richtext.facet#mention"
  did: string<did>
}
```

#### app.bsky.richtext.facet#tag

```
{
  $type: "app.bsky.richtext.facet#tag"
  tag: string
}
```

#### app.bsky.unspecced.defs#threadItemPost

```
{
  $type: "app.bsky.unspecced.defs#threadItemPost"
  hiddenByThreadgate: boolean
  moreParents: boolean
  moreReplies: integer
  mutedByViewer: boolean
  opThread: boolean
  post: {
    author: → ProfileViewBasic
    bookmarkCount: integer
    cid: string<cid>
    embed: → app.bsky.embed.images#view
    indexedAt: string<datetime>
    labels: [ empty ]
    likeCount: integer
    quoteCount: integer
    record: → app.bsky.feed.post
    replyCount: integer
    repostCount: integer
    uri: string<at-uri>
    viewer: {
      bookmarked: boolean
      embeddingDisabled: boolean
      knownLikers: {
        actors: [{
          associated: {
            activitySubscription: {
              allowSubscriptions: string
            }
            chat: {
              allowIncoming: "following"
            }
          }
          avatar: string<url>
          createdAt: string<datetime>
          did: string<did>
          displayName: string
          handle: string
          labels: [{
            cid: string<cid>
            cts: string<datetime>
            src: string<did>
            uri: string<at-uri>
            val: string
          }]
          pronouns: string
          viewer: {
            blockedBy: boolean
            following: string<at-uri>
            muted: boolean
            mutedOnlyQuoteposts: boolean
            mutedOnlyReposts: boolean
          }
        }]
        count: integer
      }
      threadMuted: boolean
    }
  }
}
```

#### chat.bsky.actor.declaration

```
{
  $type: "chat.bsky.actor.declaration"
  allowIncoming: "following"
}
```

#### com.atproto.repo.strongRef

```
{
  $type: "com.atproto.repo.strongRef"
  cid: string<cid>
  uri: string<at-uri>
}
```

## Non-XRPC requests

| Host                         | Type       | Method | Path template                                                  | Query params    | Status   | Content type                  | Seen in                                                                                                |
| ---------------------------- | ---------- | ------ | -------------------------------------------------------------- | --------------- | -------- | ----------------------------- | ------------------------------------------------------------------------------------------------------ |
| app-config.workers.bsky.app  | fetch      | GET    | `/config`                                                      | —               | 200      |                               | startup-logged-out, startup-logged-in                                                                  |
| bsky.app                     | document   | GET    | `/`                                                            | —               | 200      | text/html                     | startup-logged-out, startup-logged-in                                                                  |
| bsky.app                     | image      | GET    | `/static/assets/assets/images/welcome-modal-bg.<hash>.jpg`     | —               | 200      | image/jpeg                    | startup-logged-out                                                                                     |
| cardyb.bsky.app              | fetch      | GET    | `/v1/extract`                                                  | url             | 200      |                               | composer                                                                                               |
| cdn.bsky.app                 | image      | GET    | `/img/avatar_thumbnail/plain/:did/:cid`                        | —               | 200, 404 | image/webp                    | startup-logged-out, login, startup-logged-in, following-scroll, profile, notifications, composer, idle |
| cdn.bsky.app                 | image      | GET    | `/img/avatar/plain/:did/:cid`                                  | —               | 200      | image/webp                    | profile                                                                                                |
| cdn.bsky.app                 | image      | GET    | `/img/banner/plain/:did/:cid`                                  | —               | 200      | image/webp                    | profile                                                                                                |
| cdn.bsky.app                 | image      | GET    | `/img/feed_thumbnail/plain/:did/:cid`                          | —               | 200      | image/webp                    | startup-logged-out, login, startup-logged-in, following-scroll, profile, notifications, idle           |
| events.bsky.app              | fetch      | GET    | `/gb/api/features/sdk-7gkUkGy9wguUjyFe`                        | —               | 200      |                               | startup-logged-out, login, startup-logged-in                                                           |
| events.bsky.app              | ping       | POST   | `/t`                                                           | —               | 202      |                               | login, home-after-login, following-scroll, thread, profile, notifications, composer, idle              |
| ip.bsky.app                  | fetch      | GET    | `/geolocation`                                                 | —               | 200      |                               | startup-logged-out, startup-logged-in                                                                  |
| live-events.workers.bsky.app | fetch      | GET    | `/config`                                                      | —               | 200      |                               | startup-logged-out, startup-logged-in                                                                  |
| video.bsky.app               | xhr        | GET    | `/watch/:did/:cid/360p/video.m3u8`                             | session_id      | 200      | application/vnd.apple.mpegurl | startup-logged-in                                                                                      |
| video.bsky.app               | xhr        | GET    | `/watch/:did/:cid/360p/videoN.ts`                              | dur, session_id | 302      |                               | startup-logged-in                                                                                      |
| video.bsky.app               | xhr        | GET    | `/watch/:did/:cid/720p/video.m3u8`                             | session_id      | 200      | application/vnd.apple.mpegurl | startup-logged-in, following-scroll, profile, composer                                                 |
| video.bsky.app               | xhr        | GET    | `/watch/:did/:cid/720p/videoN.ts`                              | dur, session_id | 502, 302 | text/html                     | startup-logged-in, following-scroll, profile, composer                                                 |
| video.bsky.app               | xhr        | GET    | `/watch/:did/:cid/playlist.m3u8`                               | —               | 200      | application/vnd.apple.mpegurl | startup-logged-in, following-scroll, profile, composer                                                 |
| video.bsky.app               | xhr        | GET    | `/watch/:did/:cid/subtitles/en.m3u8`                           | —               | 200      | application/vnd.apple.mpegurl | following-scroll, profile                                                                              |
| video.bsky.app               | xhr        | GET    | `/watch/:did/:cid/subtitles/en.vtt`                            | —               | 200      | text/vtt                      | following-scroll, profile                                                                              |
| video.bsky.app               | image      | GET    | `/watch/:did/:cid/thumbnail.jpg`                               | —               | 302      |                               | startup-logged-out, login, startup-logged-in, following-scroll, profile, notifications                 |
| video.cdn.bsky.app           | xhr        | GET    | `/hls/:did/:cid/360p/videoN.ts`                                | —               | 200      | video/mp2t                    | startup-logged-in                                                                                      |
| video.cdn.bsky.app           | xhr        | GET    | `/hls/:did/:cid/720p/videoN.ts`                                | —               | 200      | video/mp2t                    | startup-logged-in, following-scroll, profile, composer                                                 |
| video.cdn.bsky.app           | image      | GET    | `/hls/:did/:cid/thumbnail.jpg`                                 | —               | 200      | image/jpeg                    | startup-logged-out, login, startup-logged-in, following-scroll, profile, notifications                 |
| web-cdn.bsky.app             | stylesheet | GET    | `/static/_expo/static/css/ReactCrop-<hash>.css`                | —               | 200      | text/css                      | startup-logged-out, startup-logged-in                                                                  |
| web-cdn.bsky.app             | stylesheet | GET    | `/static/_expo/static/css/style-<hash>.css`                    | —               | 200      | text/css                      | startup-logged-out, startup-logged-in                                                                  |
| web-cdn.bsky.app             | script     | GET    | `/static/_expo/static/js/web/__common-<hash>.js`               | —               | 200      | text/javascript               | startup-logged-out, startup-logged-in                                                                  |
| web-cdn.bsky.app             | script     | GET    | `/static/_expo/static/js/web/__expo-metro-runtime-<hash>.js`   | —               | 200      | text/javascript               | startup-logged-out, startup-logged-in                                                                  |
| web-cdn.bsky.app             | script     | GET    | `/static/_expo/static/js/web/hls-<hash>.js`                    | —               | 200      | text/javascript               | startup-logged-in                                                                                      |
| web-cdn.bsky.app             | script     | GET    | `/static/_expo/static/js/web/index-<hash>.js`                  | —               | 200      | text/javascript               | startup-logged-out, startup-logged-in                                                                  |
| web-cdn.bsky.app             | script     | GET    | `/static/_expo/static/js/web/messages-<hash>.js`               | —               | 200      | text/javascript               | startup-logged-out, startup-logged-in                                                                  |
| web-cdn.bsky.app             | script     | GET    | `/static/_expo/static/js/web/native-<hash>.js`                 | —               | 200      | text/javascript               | composer                                                                                               |
| web-cdn.bsky.app             | font       | GET    | `/static/assets/assets/fonts/inter/InterVariable.<hash>.woff2` | —               | 200      | font/woff2                    | startup-logged-out, startup-logged-in                                                                  |

JSON bodies (GrowthBook's feature definitions at `events.bsky.app/gb/…` are omitted; they're
large and only list feature-flag names):

#### GET app-config.workers.bsky.app/config

```
{
  liveNow: {
    allow: [ string ]
    exceptions: [{
      allow: [ string ]
      did: string<did>
    }]
  }
}
```

#### GET cardyb.bsky.app/v1/extract

```
{
  description: string<empty>
  error: string<empty>
  icon: string<url>
  image: string<empty>
  likely_type: "html"
  title: string
  url: string<empty>
}
```

#### POST events.bsky.app/t

```
{
  success: boolean
}
```

#### GET ip.bsky.app/geolocation

```
{
  city: string
  countryCode: string
  ip: string
  regionCode: string
}
```

#### GET live-events.workers.bsky.app/config

```
{
  feeds: [ empty ]
}
```

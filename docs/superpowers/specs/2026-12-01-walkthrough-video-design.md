# Walkthrough video — design

Date: 2026-12-01
Status: approved

## Intent

A video that shows anyone thinking about using Bluesky Navigator, or just starting with it,
what the script does on bsky.app. It is linked from or embedded in the README. Bluesky is
live content, so a recording of a real session can't be reproduced; the video must come out
the same every time it is rebuilt, so it can be refreshed whenever the script changes.

## Goals

- Short per-feature clips (about 15–40 s each), one per scene, to sit beside the matching
  README section, plus one overview video (about 3 minutes) made by joining the same
  scenes, with a chapter per scene.
- Reproducible: rebuilding with the same script build gives the same content, in the same
  order, with the same relative times and the same timestamp-age colors.
- Private: every account, avatar, post and image is invented. No real person's content
  appears.
- Silent, with on-screen captions that name what is happening and the key pressed
  ("j / k: next / previous post"), spotlights on the part being shown, and a visible
  cursor, in the style of the existing frontline-presence walkthroughs.
- One command rebuilds every clip and the overview.
- A new "Features" section in the README (owner's choice): one entry per scene, a sentence
  or two plus its clip. The existing shortcut tables stay as they are.

## Non-goals

- Narration, voiceover or music.
- Covering every setting or feature; the video sells and introduces, the README documents.
- Matching a real account or feed; bsky.app's look is whatever the live frontend is on the
  day of recording.
- Uploading the video files to GitHub (done by hand once they exist; the Features section is
  written with placeholders for the links; see "Left to the builder").

## Anti-goals

- Any real person's name, handle, avatar or post in the video.
- Any request reaching Bluesky's real servers with a credential, or any write to a real
  account. (Loading bsky.app's own page and static assets from the internet is fine.)
- A clip that silently shows something broken or empty (a blank feed, an error toast, a
  missing avatar) because the fake API didn't answer something; a rebuild should fail
  loudly instead.
- Captions that describe behavior the script doesn't actually have.

## Constraints

- US English in captions and docs.
- The video tooling must not change the script's own behavior or build; it lives beside it.
- Per the owner's rules: no commits or pushes without being asked; Playwright e2e runs only
  in CI, but this video harness is a separate tool the owner runs locally on request, not
  the e2e suite.

## Approaches considered

- **A. Record real feeds and replay them (HAR).** Quick, real response shapes, but shows
  real people's content, is brittle to exact request matching (cursors, polling, new
  endpoints), and the recording holds a session token. Not chosen.
- **B. Real bsky.app frontend, fake API with invented content. Chosen by the owner.** The
  real bsky.app loads in the browser; every API call it makes, and the script's own API
  calls, is answered from a file of invented accounts and posts. Reproducible, private,
  and current with the live bsky.app the script targets. Costs a fake API of roughly a
  dozen real endpoints plus a catch-all.
- **C. Self-hosted Bluesky (open-source app and server, pinned).** Most faithful and fully
  pinned, but heavy to run, and drifts from the live bsky.app the script is written for.
  Not chosen.
- **Clip structure:** one overview (A), per-feature clips (B), or both from the same scenes
  (C). Owner chose both.

## Design

### Pipeline (reused from frontline-presence)

The frontline-presence walkthrough
(`~/dev/_projects/frontline-presence/frontend/e2e/walkthrough.spec.ts`,
`walkthrough-helpers.ts`, `frontend/scripts/generate-walkthrough.mjs`, and
`presence-materials/work-sample-profiles/nyc/chapters.sh`) works like this, and this
design keeps it:

- Each scene is Playwright code (one test per scene), recorded with Playwright's video
  recording in a fresh browser context, giving one webm per scene.
- Overlays are injected into the page and filmed: a caption box (`showAnnotation`), a
  dimmed page with a cutout and ring around the element being shown (`highlight` /
  `spotlightWith`), a visible cursor dot, and stepped mouse moves before clicks
  (`hoverAndClick`). Pacing is scaled by a speed setting; captions hold for their reading
  time.
- Scenes are joined with ffmpeg into the overview; an H.264 mp4 is made, with chapters.

The helpers are copied into this repo (my call: the video belongs to this project, and the
two projects shouldn't depend on each other), under `tools/walkthrough/`.

### The fake Bluesky

- **One fixture file** (or a few) describes invented accounts (handle, display name,
  generated avatar, follower counts), posts (text, facets, images, quotes, replies,
  self-threads, likes/reposts/reply counts, times relative to the frozen clock), feeds,
  lists and notifications. Content is written per scene so each feature has something to
  show (e.g. a self-thread for unrolling, posts with varied engagement for the feed map's
  heat, posts matching a filter rule, a thread to watch with a reply that arrives).
- **A request handler** in Playwright answers every request bsky.app and the script make to
  Bluesky's servers (`*.bsky.app`/`bsky.social`/PDS/appview/chat XRPC, the link-card
  service, the image CDN) from the fixtures: at least login/session, preferences, the
  timeline and feeds, post threads, profiles, notifications and unread counts, lists, and
  the image and avatar CDN. Writes (like, repost, post) are answered with plausible success
  and update the in-memory state so the UI reacts (a like turns red), and nothing leaves
  the machine.
- **Unknown endpoints** fail the run with the endpoint name (anti-goal: no silent blank),
  unless listed as harmless (answered empty) in an allowlist.
- **Login:** bsky.app is given a session for an invented demo account without contacting a
  server. The script's own API client (used for unrolling, the reply sidecar, likes from
  sub-posts) is configured with a fake app password that the fake API accepts.
- **Response shapes** follow the real ones. They are checked once against a real,
  read-only session of the e2e test account from `tests/.env` (owner's choice), with every
  write blocked (abort every non-GET XRPC request except login/refresh). Nothing from that
  session is used as content or saved in the repo.
- **Frozen clock:** each scene starts with the page's clock paused at the same instant, so
  relative times and timestamp-age colors are identical every run. Time moves only when a
  scene advances it on purpose (my call), e.g. the watched-threads scene jumps it forward
  past the script's polling interval so the new reply arrives through the script's real
  polling, with a caption saying time has passed. Labels like "2m" therefore change only
  where a scene chooses.

### The script in the browser

The built userscript (`dist/bluesky-navigator.user.js`) runs on the page with a fixed set
of settings chosen for the video (e.g. the reply sidecar on, the feed map shown, timestamp
ages on). Each scene starts from the same settings and stored state, so scenes don't
depend on each other's order.

### Scenes (proposal, to be confirmed while scripting)

1. **Navigation and read tracking:** j/k with the selection ring, posts marked read,
   hiding read posts, the position indicator.
2. **Feed map:** the strip of the feed with heat by engagement, the zoom window, clicking a
   segment to jump.
3. **Threads:** an unrolled self-thread stepped through with j/k; the reply sidecar and
   drilling into a reply.
4. **Filters and rules:** the quick filter, rule-based highlighting and hiding.
5. **Composer:** `[text](url)` markdown links and choosing the link card with `!`.
6. **Timestamp ages and watched threads:** age colors; watching a thread and seeing a new
   reply arrive.
7. **Settings:** a brief tour of the settings window (closing scene).

The overview joins the scenes in this order, with an opening title card and a closing card
pointing to the install link.

### Output

- `<scene>.mp4` per scene and `overview.mp4` with chapters, H.264, at a size suited to the
  README (my call: 1280×800 viewport), written to a git-ignored output folder.

## Left to the builder

- Browser and how the script is loaded: injecting the built script with stand-ins for the
  script manager's functions (simplest, no extension UI), or Firefox with Tampermonkey as
  the e2e tests do (closer to real use). Pick whichever makes the script behave as for a
  real user; settings and storage must be preset either way.
- How bsky.app is given a session without a server (what it stores and checks), and which
  endpoints it calls on startup and per scene; build the allowlist from what it actually
  requests.
- Avatar and image generation (any local, deterministic method; no real photos of people).
- The exact fixture format and how scenes pick their content.
- Exact scene scripts, captions and timings.
- How the files get into the README's Features section (GitHub only plays video inline from its own
  attachment uploads, with a per-file size limit; check the current limit and rules before
  choosing between attachments, a release, or links).

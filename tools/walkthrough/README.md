# Walkthrough video

Records a reproducible walkthrough of the userscript: one clip per feature (`out/clips/NN-<id>.mp4`)
and `out/overview.mp4` with a chapter per scene. Everything on screen is invented: a fake Bluesky
service answers the page, with made-up accounts and posts. Nothing real is shown and nothing is
posted anywhere. `out/` is git-ignored.

## Requirements

- Node 22 and `npm install`
- Chromium for Playwright: `npx playwright install chromium`
- `ffmpeg` and `ffprobe` on the PATH (H.264 encoding)
- Internet access: bsky.app's own page and bundles load from bsky.app (everything else is faked)

## Commands

    npm run walkthrough            # build, record every scene, assemble (about 10 minutes)
    npm run walkthrough:build      # build the script into tools/walkthrough/out/script
    npm run walkthrough:record     # record the scenes into out/raw
    npm run walkthrough:assemble   # encode out/clips and out/overview.mp4
    npm run walkthrough:site       # build the web page into out/site (see "Publishing")

The build goes to `out/script`, not `dist/`, which is tracked. Check `git status --porcelain dist/`
is empty after a run.

Options (pass after `--`, e.g. `npm run walkthrough:record -- --scene feed-map --speed 3`):

- `--scene <id>`: record one scene (`record`)
- `--speed <n>`: play the scene faster than real time for quick checks (`record`); recordings meant
  for publishing use the default speed 1
- `--headed`: show the browser (`record`)
- `--script <path>`: inject this built userscript instead of `out/script/bluesky-navigator.user.js`
  (or, failing that, `dist/`) (`record`)
- `--include-smoke`: include the `smoke` scene in the assembled output (`assemble`)
- `--overview-max-mib <n>`: keep `overview.mp4` at or under n MiB (2^20 bytes; a plain decimal, at
  least 1) (`assemble`); see "Assembly" below. Without it the overview has no size limit

After a single-scene record, run `npm run walkthrough:assemble` to refresh the mp4 files.

## How it works

The fake Bluesky itself (the fake API, the invented world, the images, the request routing and the
userscript stand-ins) lives in `tools/fake-bluesky/` and is shared with other tools; see its
[README](../fake-bluesky/README.md) for how it works and for `ENDPOINTS.md`. This tool adds the
recording on top of it: the scenes, the overlay, the intro and title cards, and the assembly.

- **The script** is the built userscript, injected into the page with stand-ins for the script
  manager's functions (`fake-bluesky/browser/userscript.mjs`). Its settings are preset
  (`settings.mjs`, a wrapper over the shared `scriptSettings`): the script's defaults, plus
  what the harness needs (a fake login, no remote state sync, and Clearsky off except in the
  clearsky scene), plus two the owner asked
  for in every scene (the base settings): Smooth scrolling on (`enableSmoothScrolling`) and the feed
  map in the Top toolbar (`feedMapPosition`). The first scene's caption names Smooth scrolling and
  the feed-map scene's says the map is in the top toolbar; other captions name only the settings
  their scene turns on.
- **The fake API** (`fake-bluesky/fake/`) answers bsky.app's XRPC calls from an in-memory invented world
  (`fake-bluesky/world/`): about 30 posts in the Following feed from ten followed `*.test` accounts, four more
  accounts that only reply, about 150 replies under those posts (out of the feed; seen in reply
  panels and thread views), and a demo account (`demo.test`). `fake-bluesky/world/world.mjs` has the base feed,
  and `fake-bluesky/world/content.mjs` the conversations, the extra accounts and the quote, link, hashtag and
  self-thread posts. The feed is longer than bsky.app's first page of 30 items, so the oldest posts
  load only when scrolled to. Writes (likes, posts, follows) change the world. `fake-bluesky/ENDPOINTS.md` lists
  what bsky.app calls and what the fake answers.
- **Clearsky** (`fake-bluesky/fake/clearsky.mjs`): the script's requests to Clearsky's public API
  (`api.clearsky.services`) are answered from the world too: the all-time and recent most-blocked
  lists (`/api/v1/anon/lists/fun-facts` and `/funer-facts`) list the accounts in
  `world.clearsky` (empty unless a scene fills it). Any other path on that host fails the run, as
  an unknown XRPC method does. The script's `get-did` fallback is not faked: with the harness's
  login the script resolves handles through the fake XRPC instead. See `fake-bluesky/ENDPOINTS.md` for where
  the answer's shape comes from.
- **Images** (`fake-bluesky/assets/`): avatars, post images and link-card thumbnails are real photos, vendored in
  the repository: public domain or CC0 only, so the video needs no attribution, and no people,
  logos, brands or text in them. `fake-bluesky/assets/README.md` has the rule and the list, and
  `fake-bluesky/assets/manifest.json` records each file's source page, author, license, retrieval date and
  sha256. The fake answers every image URL (`cdn.bsky.app/img/...` and cardyb's thumbnail proxy)
  with the JPEG for its key (`fake-bluesky/world/images.mjs`); a key with no vendored file fails the run instead
  of showing a stand-in. Nothing is fetched at record time. Profiles have no banner (bsky.app draws
  a plain block; no scene opens a profile page).
- **A fixed clock**: the page's time starts at Monday 2026-06-01 12:00:30 in New York, so relative
  timestamps look the same on every run. Scenes can jump it with `clock.fastForward`.
- **Harness rules** (`record.mjs`, `fake-bluesky/browser/route.mjs`): a request to an XRPC method the fake
  doesn't know fails the run; so does a request to any host not on the allowlist (it is aborted and
  reported as blocked), and so does an error thrown in the page, an error answer (4xx/5xx) from the
  fake that isn't on `EXPECTED_ERRORS` in `fake-bluesky/browser/route.mjs`, and a crash inside the fake. A failed
  record also deletes `out/clips/` and `out/overview.mp4`, so old output can't pass for new. Each
  scene has a timeout of 120 s (divided by `--speed`) and a hung scene fails by name. The "New
  posts" pill is hidden in the video (see "Known script issues").
- **Overlay** (`overlay.mjs`): a visible cursor, captions, spotlights and key badges, drawn into the
  page so they appear in the recording. Captions are 24 px, key badges 32 px and spotlight labels 15
  px (CSS pixels), sized for reading at 1280x800. A caption is as wide as its text, up to 80% of the
  frame, and a key badge sits just above its caption, however many lines it wraps to. While the
  script's replies sidecar is open, a caption and its key badge are centered in the space left of it
  (`captionPlacement`), so they don't cover it.
- **Title cards** (`cards/card.html`, `card-route.mjs`): the title and outro scenes load
  `https://bsky.app/__walkthrough/card?...`. The shared router treats that URL like any other
  bsky.app page; `record.mjs` passes `cardRoute` as the router's `extraRoutes` hook, which answers
  it with `cards/card.html` before the shared routing sees it.
- **Intro cards** (`overlay.mjs`, `showIntro` and `withIntro`): every feature scene (all but
  title, outro and smoke) opens with a card over its page: the scene's title at 56 px, its `intro`
  line at 30 px under an orange bar, on a dark scrim, in the style of the title card. It fades in,
  holds for the line's reading time (2.5 to 3.5 s at speed 1, a second more with a note) and fades
  out. `record.mjs` hands each feature scene an `ov` whose first caption, spotlight, click or key
  press shows the card first, so it comes once the scene's page is ready; a scene that never shows
  it fails. A scene with `requiresAppPassword: true` gets a third line, "Needs an App Password (AT
  Protocol settings)". A feature scene without an `intro` stops the record before anything runs.
- **Capture** (`record.mjs`): Playwright's `recordVideo` at 1280x800 (`VIEWPORT`, device scale
  factor 1) and 60 fps (`VIDEO_FPS`; Playwright's default is 25). It takes Chromium's screencast,
  one frame per frame the page renders, with the time each frame was shown, and lets ffmpeg place
  them on a constant 60 fps grid, so durations match wall-clock time. While something moves (a
  smooth scroll on `j`), measured runs deliver about 56 distinct frames per second (01-navigation,
  14 scroll bursts: 53 to 60, mean 56; counted with ffmpeg's `mpdecimate`); a still page repeats its
  last frame. Needs no extra browser flags: headless Chromium already renders at 60 fps. The
  recording uses Playwright's own ffmpeg, which `npx playwright install chromium` installs; the PATH
  one is for assembly.
- **Why not 2x** (tried on 2026-12-02, Playwright 1.65.1): with `deviceScaleFactor: 2` and
  `recordVideo.size` 2560x1600, the page renders at 2x (`devicePixelRatio` 2), but Chromium's
  screencast still sends frames at the CSS size (1280x800, checked in both headless modes), and
  Playwright pads them into the 2560x1600 frame with gray. The 1280x800 corner of a 2x recording
  matched a 1x recording of the same moment at 49.6 dB PSNR: no added detail. A 2x video would need
  a capture other than the screencast. Motion was unchanged (56 distinct frames per second either
  way) and the scene passed.
- **Assembly** (`assemble.mjs`): H.264 at 1280x800 and 60 fps, crf 23 (x264's default preset,
  medium), no audio, for the clips and the overview alike. Sizes are printed in MiB (2^20 bytes) and
  bytes, with the average bitrate. Clips over 10 MB (10,000,000 bytes) print a warning, a sign a clip
  has grown (it is the inline limit for README attachments, which the clips used to be meant for). The overview strings the title card,
  each scene and the outro together, with a chapter for the title and each scene (14 chapters). It
  has no size limit by default. With `--overview-max-mib <n>`, an
  overview over n MiB after the crf encode is re-encoded two-pass at the bitrate that fits the
  measured duration, retried with a lower bitrate if x264 overshoots; if the third try is still
  over, the overview is deleted and assembly fails. (At 9 MiB, the limit the overview used to have,
  that is about 155 kbit/s for the current eight minutes; the pages are mostly still, so captions and
  post text stay legible.)

## Scenes

In order (`scenes/NN-<id>.mjs`); each chapter scene is also a clip:

| file            | chapter                                             |
| --------------- | --------------------------------------------------- |
| 00-title        | title card (overview only)                          |
| 01-navigation   | Navigation and read tracking                        |
| 02-unread-sort  | Unread filter and sort order                        |
| 03-feed-map     | Feed map                                            |
| 04-threads      | Threads                                             |
| 05-thread-view  | Thread view and reader mode                         |
| 06-filters      | Filters and rules                                   |
| 07-reply-repost | Replying and reposting                              |
| 08-composer     | Markdown links                                      |
| 09-ages-watch   | Timestamp ages and watched threads                  |
| 10-timeouts     | Author timeouts                                     |
| 11-clearsky     | Clearsky                                            |
| 12-shortcuts    | Keyboard shortcuts                                  |
| 13-settings     | Settings                                            |
| 99-outro        | outro (overview only, folded into the last chapter) |

`00-smoke` is a harness check, left out of the output unless `--include-smoke` is passed.

## Adding a scene

Add `scenes/NN-<id>.mjs`; scenes run in file name order. It default-exports:

```js
export default {
  id: 'my-feature', // the clip is out/clips/NN-my-feature.mp4
  title: 'My feature', // the chapter title in the overview, and the intro card's title
  intro: 'What the feature does for you, in one sentence', // the intro card's line (≤ 90 chars)
  requiresAppPassword: false, // optional: true if the feature needs the script's API login
  chapter: true,
  settings: { someSetting: true }, // optional: script settings for this scene only
  url: 'https://bsky.app/', // optional
  setup(world) {}, // add or replace accounts and posts (fake-bluesky/world/world.mjs; world.addReplies)
  async run({ page, world, fake, clock, ov }) {}, // the recording
};
```

- Each scene gets a fresh world (the base world, then `setup(world)`), a fresh fake, and a fresh
  browser context.
- Use the overlay `ov` (`wait`, `readTime`, `showAnnotation`, `hideAnnotation`, `highlight`,
  `spotlightWith`, `hoverAndClick`, `pressKey`) and wait on conditions in the page rather than on
  bare sleeps. Any loop that presses keys until something is true must be bounded and throw.
- The shared settings are the script's defaults plus harness necessities. A scene that shows a
  feature that is off by default turns it on through its own `settings` export, and its caption
  says what the viewer sees first and then names the setting by its label in the settings window,
  for example "A self-thread shows as one post (setting: Unroll threads)" or "(settings: Style
  Advanced, Heatmap mode)". Check the default in `src/components/ConfigModal.js`.
- A feature that only works with the script's own API login (an App Password in the AT Protocol
  settings; without it `this.api` is unset, `src/main.js` onStateInit) says so: as the scene's main
  feature, with `requiresAppPassword: true` (a line on the intro card); in passing, with "needs an
  App Password" in the caption, e.g. "(setting: Show replies sidecar; needs an App Password)".
  These need it: the replies sidecar, unrolled threads, the thread view's replies (`v`), reader
  mode (`V`) and the checks for new replies in watched threads.
- Every caption must be true of the script; check it against `src/`.
- Type into bsky.app's composer with `keyboard.insertText` (typing key by key can drop
  characters).
- Press `?` as `Shift+?` (`ov.pressKey(page, 'Shift+?', …)`; the badge shows `?`). Playwright's bare
  `?` sends the Slash key without Shift, which no keyboard does; bsky.app takes that as its `/`
  search shortcut and focuses its Search box, which switches the script out of the feed and removes
  its toolbar. With Shift held, as a real keyboard sends it, bsky.app leaves it alone.
- Try a scene with `npm run walkthrough:record -- --scene <id>`, look at frames extracted with
  `ffmpeg -i out/raw/NN-<id>.webm -vf fps=1/2 f%02d.png`, and record it twice to see it repeat.

## When bsky.app shows a new announcement dialog

A dialog over the feed means bsky.app added an announcement ("NUX") the fake's preferences don't
list as seen. The seen list is `SEEN_NUXS` in `fake-bluesky/fake/xrpc.mjs` (returned by `getPreferences` in the
`nuxs` list of the app state preference). Find the new id by recording with `--headed` and looking
at the dialog, or by searching bsky.app's bundle (loaded from `web-cdn.bsky.app`) for the `Nux`
enum, which holds every id; add the new one to `SEEN_NUXS`.

## Refreshing ENDPOINTS.md

`fake-bluesky/ENDPOINTS.md` records bsky.app's API surface. When bsky.app changes (a scene fails with an unknown
endpoint or a blocked request), refresh it:

    node tools/walkthrough/recon.mjs

It logs in to the real bsky.app with the e2e test account in `tests/.env`
(`BSKY_IDENTIFIER`, `BSKY_APP_PASSWORD`) and writes a structure-only log to `.recon/` (git-ignored).
Then update `fake-bluesky/ENDPOINTS.md`, the fake, and the allowlist from it. Recon's safety rules:

- read-only: every non-GET XRPC request other than `createSession` and `refreshSession` is aborted,
  and the run stops unless a canary `createRecord` POST is seen aborted right after login
- service workers are blocked so nothing bypasses that, and no storage state is written
- the log holds key names and value types only: no handles, DIDs, post text, URLs or tokens
- use the test account only, never a personal one

## Publishing

The videos are published on GitHub Pages, at https://tonycpsu.github.io/bluesky-navigator/, and
never committed. The root `README.md` shows the site's poster linked to the page, and a link under
each feature to its clip (`#<scene id>`, e.g. `#timeouts`).

**In CI**: the "Walkthrough video" workflow (`.github/workflows/walkthrough.yml`) runs when
the auto-merge workflow (`.github/workflows/automerge.yml`) merges a pull request: a merge made
with `GITHUB_TOKEN` starts no other workflows, so auto-merge dispatches this one on `main`. A push
to `main` made any other way runs "Playwright Tests" first, and this workflow follows when it
passes, on the commit that was tested. It installs Node 22, Chromium (`npx playwright install --with-deps chromium`), ffmpeg and
fonts, runs `npm run walkthrough` headless and `npm run walkthrough:site`, and deploys
`out/site/` to Pages. It needs no secrets. Run it by hand from the Actions tab (Walkthrough video,
Run workflow) or with:

    gh workflow run walkthrough.yml --ref main
    gh run watch    # pick the run

Only `main` can deploy: the `github-pages` environment allows no other branch. One deploy runs at
a time (concurrency group `pages`). If a run fails, the last deployed site stays up, and the run
has a `walkthrough-failure` artifact (14 days) with the log (`walkthrough.log`), each failed
scene's `raw/NN-<id>.failed.webm` and the recorded scenes' `.json`:

    gh run download <run id> -n walkthrough-failure

**Fonts on Linux**: the captions and cards ask for `system-ui` and `monospace`; with only
Playwright's fonts installed, Chromium resolves `system-ui` to WenQuanYi Zen Hei. The workflow
installs `fonts-inter`, `fonts-dejavu-core`, `fonts-noto-core` and `fonts-noto-color-emoji` and
copies `ci/fonts.conf` to `~/.config/fontconfig/fonts.conf`, which maps them to Inter, DejaVu Sans
Mono and Noto Color Emoji. bsky.app's own text uses the web font it loads itself.

**The site** (`site.mjs`, page in `site-page.mjs`): `npm run walkthrough:site`, after an assembly,
writes `out/site/`:

- `index.html`: the overview with a chapter list that seeks it, then a section per feature with
  its title, its `intro` line and its clip, anchored by scene id. The chapter times come from
  `out/chapters.json`, which `assemble.mjs` writes from the same chapter list it gives ffmpeg
  (`layChapters` in `chapters.mjs`); the intro lines come from the scene modules.
- `overview.mp4` and `clips/NN-<id>.mp4`, copied from `out/`
- `posters/NN-<id>.jpg`: each clip's middle frame; `poster.jpg` (the page's and the README's) is
  the threads clip's (`POSTER_CLIP_ID` in `site.mjs`)

To preview it, serve `out/site/` with a static server that answers range requests (video
seeking needs them). Vite's, already installed, does:

    npx vite preview --outDir tools/walkthrough/out/site --port 8799   # http://localhost:8799/

A failed record and every assembly delete `out/site/` and `out/chapters.json`, so the site can't
outlive the videos it was built from.

Sizes from a full run on 2026-12-02 (60 fps, crf 23, 24 px captions, intro cards, 13 scenes), in
MiB (2^20 bytes): 01-navigation 4.08, 02-unread-sort 1.52, 03-feed-map 2.37, 04-threads 1.82,
05-thread-view 2.22, 06-filters 2.73, 07-reply-repost 1.54, 08-composer 1.66, 09-ages-watch 0.96,
10-timeouts 1.12, 11-clearsky 1.04, 12-shortcuts 1.62, 13-settings 1.32; overview 23.31 MiB
(24,444,884 bytes, 8 min 3 s, about 405 kbit/s). The site is about 49 MB.

## Known script issues

Found while making the video. Not fixed here.

- The "New posts" pill shows whenever bsky.app's scroll-to-top button mounts, so it appears
  during ordinary scrolling. The harness hides it in the video (`ItemHandler.js`,
  `showNewPostsPill`).
- The list goes blank for two to three seconds after `"` or `Alt+N` when pressed far down the feed.
  The scenes toggle near the top of the feed to avoid it.
- Relative timestamp labels (such as "3m") don't refresh as time passes.
- Seen, not investigated: with "Show replies sidecar" on, the panel can show the replies of the
  post selected before. After a filter that moves the selection (Alt+Shift+2, or the return to
  the top after `+`, in 06-filters) it stays that way until the next move; after quick `j` presses
  it lags for about a second. 06-filters hides the panel with t before its `j` walk, while it
  still matches the selected post. 03-feed-map keeps it hidden (`fixedSidecarVisible: false`)
  until the end, because posts with no replies leave it empty.
- Unrolled threads can show a duplicate post. Fixed in PR #35, which is not on this branch.
- Unrolling a thread can make it vanish from the feed (confirmed): a reply thread by a followed
  user whose first post is shown under the post it answers disappears when unrolled, because
  `isRedundant` filters items with a thread offset other than 0 in the unrolled item's own slice,
  which includes the item itself (`src/handlers/ItemHandler.js:1851-1867`). Scene 05 works around
  it by having the thread's first post reach the timeline as a repost.
- Unconfirmed: bsky.app's thread page (the "View" link on the toast after posting a reply) renders
  blank with the script on. It may be a gap in the fake API rather than a script bug; not
  investigated.
- Clearsky marks only the handle, not the display name or the avatar (seen in 11-clearsky; cause
  read from the code, not confirmed by a fix): `applyBlockStatusWithDid` styles every
  `a[aria-label="View profile"]` and rings the avatar, but `applyRuleColorStyling` runs right
  after it on each pass (`src/handlers/ItemHandler.js:7563-7564`) and, with "Color-code rule
  matches" off (the default), clears the display name's background and the avatar's box-shadow
  (`ItemHandler.js:7853-7858`). The scene's caption says only the handle is marked.
- A timeout's remaining time is rounded down: right after a 6-hour timeout, Settings → Timeouts
  says "expires in 5 hours" (`formatTimeRemaining` floors whole hours, in `ConfigModal.js` and
  `ItemHandler.js`). Seen in 10-timeouts.
- Unverified: the Clearsky handle fallback (`resolveHandleToDidForClearsky`, used only without
  the API login) reads a top-level `did` from `/api/v1/anon/get-did/:handle`. Clearsky's answer
  was not checked (see `fake-bluesky/ENDPOINTS.md`); if the DID is nested, that fallback never marks anyone.
- Not a script issue for a real keyboard (confirmed): a `?` keydown without Shift (key `?`, code
  `Slash`, `shiftKey` false), which Playwright's `press('?')` sends but no keyboard does, is taken
  by bsky.app as its `/` shortcut and focuses its Search box. The script only calls
  `preventDefault` for `?` (`src/handlers/Handler.js:97-99`), unlike `/`, where it also stops
  propagation (`src/handlers/FeedItemHandler.js:3975-3980`). Focusing an input switches the script
  to its input context, which deactivates the feed handler and removes the toolbar
  (`src/main.js:1690-1695`, `src/handlers/FeedItemHandler.js:1018-1030`); after Esc the toolbar
  came back without the feed map and with an empty position indicator while Search kept focus. With
  Shift held, bsky.app ignores the key, the help opens with focus on its Close button, and Esc
  leaves the feed as it was. Scene 12 (shortcuts) presses `Shift+?`.

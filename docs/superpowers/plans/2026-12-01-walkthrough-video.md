# Walkthrough Video Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One command (`npm run walkthrough`) records reproducible, captioned walkthrough clips of Bluesky Navigator on the real bsky.app frontend against a fake Bluesky API with invented content, then builds per-scene mp4s and an overview mp4 with chapters; the README gets a Features section for them.

**Architecture:** A Node tool in `tools/walkthrough/`. Playwright (Chromium) loads the live bsky.app page; a context-wide request handler answers every Bluesky API, image and link-card request from an in-memory invented "world" and fails the run on anything unknown. The built userscript is injected at document start with stand-ins for the script manager's functions and preset settings. Each scene is a module recorded in its own browser context (one webm each); ffmpeg turns them into clips and the overview.

**Tech Stack:** Node 22 ESM (`.mjs`), Playwright library from `@playwright/test` (Chromium), ffmpeg/ffprobe, `node --test` for unit tests.

**Spec:** [docs/superpowers/specs/2026-12-01-walkthrough-video-design.md](../specs/2026-12-01-walkthrough-video-design.md)

## Global Constraints

- Every account, avatar, post and image is invented. No real person's content in the repo or the video. Handles end in `.test`; DIDs are `did:plc:` + 24 chars of `[a-z2-7]`, generated deterministically.
- No request reaches Bluesky's servers with a credential during recording, and nothing is written to a real account. Only bsky.app's own page/static assets (and the jQuery CDN if used) may load from the internet; every other request is answered by the fake or aborted.
- An endpoint the fake doesn't know fails the run, naming it, unless it is in the harmless allowlist (answered with an empty success).
- Rebuilding with the same script build gives the same content, order, relative times and timestamp-age colors.
- Clock (refines the spec's "paused" clock): `context.clock.install({time: WALKTHROUGH_NOW})` at the start of every scene, after which time flows normally, because a paused clock also stops bsky.app's and the script's timers. Relative times stay identical because every fixture time sits 30 s off a whole minute and no scene runs 30 s of page time before a label is read; scenes that need time to pass jump it with `clock.fastForward`.
- Viewport 1280×800. Output in `tools/walkthrough/out/` (git-ignored). Clips: `out/clips/NN-<id>.mp4`; overview: `out/overview.mp4` with one chapter per scene. H.264, no audio track.
- Silent; captions in US English name what is shown and the key pressed (format `j / k: next / previous post`). Captions describe only behavior the script really has.
- The tool must not change the script's source or build. It reads `dist/bluesky-navigator.user.js` (built with `npm run build`).
- Owner rules: no commits or pushes unless the owner asks (commit steps below are performed only with the owner's go-ahead; otherwise leave changes staged-free in the tree); never `git stash`; never commit `.claude/settings.local.json`; the e2e suite (`npm test`) is not run locally. This tool is run locally, on request.
- Unit tests: `node --test tools/walkthrough/test/*.test.mjs` (name the files; Node 22 does not take a directory).

## Review Focus

1. **bsky.app calls an endpoint at startup or mid-scene that the fake doesn't answer** → the run must fail with the NSID, not record a blank feed or an error toast (Task 4 smoke check: assert zero unknown requests; Task 3 test `unknown endpoint is reported`).
2. **A request with a credential slips out to a real host** (e.g. the script's API client defaulting to `https://bsky.social`, or `GM_xmlhttpRequest` to clearsky/surreal) → must be answered by the fake or aborted, never sent (Task 4 test: route classifier sends `bsky.social`, `*.bsky.network`, `api.bsky.app`, `public.api.bsky.app`, `api.bsky.chat`, `cardyb.bsky.app`, `cdn.bsky.app`, `video.bsky.app` to the fake and aborts unknown hosts).
3. **Relative times shift between runs** (fixture times computed from the wall clock, or labels near a minute boundary) → all fixture times derive from `WALKTHROUGH_NOW` and sit at whole minutes minus 30 s, so a scene shorter than 30 s of page time can't tick a label (Task 2 test).
4. **A like/repost/post in a scene doesn't change what the UI shows** (fake ignores writes) → writes update the world so the next read reflects them (Task 3 test `like then read shows viewer.like and likeCount+1`).
5. **Scenes depend on each other's order or leftover state** (read marks, settings) → each scene gets a fresh context, a freshly built world and the same preset storage (Task 4: `record.mjs --scene <id>` alone produces the same clip as in a full run).

---

### Task 1: Recon of bsky.app's traffic (read-only, test account)

**Files:**
- Create: `tools/walkthrough/ENDPOINTS.md`
- Create: `tools/walkthrough/recon.mjs`
- Modify: `.gitignore` (add `tools/walkthrough/out/`, `tools/walkthrough/.recon/`)

**Interfaces:**
- Produces: `ENDPOINTS.md`, the reference later tasks build from: hosts bsky.app contacts; every XRPC NSID seen (method, host, query params) during startup, scrolling the Following feed, opening a post thread, a profile, notifications, the composer with a link typed; for each, the response's field structure (keys and value types, never values); how bsky.app stores its session in the page (storage keys and the field names inside, values redacted, including the JWT payload claims it reads); which requests it sends to non-Bluesky hosts (analytics etc.) for the harmless allowlist.

- [ ] **Step 1: Write `recon.mjs`**: launches Chromium (headed allowed), installs a context route **before any page loads** that aborts every non-GET request to an `/xrpc/` path except `com.atproto.server.createSession` and `com.atproto.server.refreshSession`, logs in on bsky.app with `BSKY_IDENTIFIER`/`BSKY_APP_PASSWORD` from `tests/.env`, performs the actions above, and writes a structure-only log (no string values, no tokens, no handles) to `tools/walkthrough/.recon/`. Before the first write-capable action, it sends one canary POST to `/xrpc/com.atproto.repo.createRecord` and asserts it was aborted; abort the run otherwise.
- [ ] **Step 2: Run it once** — `node tools/walkthrough/recon.mjs`. Expected: canary reported `blocked`; log written; no storage-state file left behind (delete it if one was made).
- [ ] **Step 3: Write `ENDPOINTS.md`** from the log: the sections listed under Produces. No content from the account (no handles, text, DIDs, URLs of posts).
- [ ] **Step 4: Commit** (with the owner's go-ahead) `recon.mjs`, `ENDPOINTS.md`, `.gitignore`: `chore: Record bsky.app's API surface for the walkthrough fake`.

### Task 2: The invented world and view builders

**Files:**
- Create: `tools/walkthrough/world/ids.mjs`, `tools/walkthrough/world/world.mjs`, `tools/walkthrough/world/images.mjs`, `tools/walkthrough/fake/views.mjs`
- Test: `tools/walkthrough/test/world.test.mjs`, `tools/walkthrough/test/views.test.mjs`

**Interfaces:**
- Produces:
  - `WALKTHROUGH_NOW = '2026-06-01T16:00:30.000Z'` (exported from `world.mjs`).
  - `didFor(name: string) -> string` (`did:plc:` + 24 `[a-z2-7]`), `tidFor(seq: number, isoTime: string) -> string` (13-char TID), `cidFor(key: string) -> string` (`bafyrei` + 52 `[a-z2-7]`) in `ids.mjs`; all pure and deterministic.
  - `createWorld() -> World` in `world.mjs`. `World` = `{ me: did, accounts: Map<did, Account>, posts: Map<uri, Post>, timeline: uri[] (newest first, may include reposts as {repostOf, by, at}), follows: Set<did>, lists: Map<uri, List>, notifications: Notification[], addPost(spec) -> uri, addAccount(spec) -> did }`. `Account` = `{did, handle, displayName, description, avatarKey, followersCount, followsCount, postsCount}`. `Post` = `{uri, cid, authorDid, text, facets?, createdAt, reply?: {root, parent}, embed?, likeCount, repostCount, replyCount, quoteCount, viewer: {like?, repost?}}`. Post time specs are `minutesAgo` integers; `createdAt = NOW - minutesAgo*60s - 30s`.
  - Scenes add their content through `addAccount`/`addPost`; this task seeds only the demo account (`demo.test`, display name "Demo Reader") and a base feed of ~25 everyday posts from ~10 accounts, so a plain feed looks lived-in.
  - `avatarSvg(key: string) -> string`, `imageSvg(key: string, w: number, h: number) -> string` in `images.mjs`: deterministic SVG (initials or simple shapes on a color from a hash of the key; no photos).
  - In `views.mjs`, pure functions shaped per `ENDPOINTS.md`: `profileViewBasic(world, did)`, `profileViewDetailed(world, did)`, `postView(world, uri)`, `feedViewPost(world, entry)`, `threadView(world, uri, {depth=6, parentHeight=80})`. Image/avatar URLs point at `https://cdn.bsky.app/img/<kind>/plain/<did>/<key>@jpeg`.

- [ ] **Step 1: Write failing tests** — `world.test.mjs`: ids match their regexes and are stable across calls; two `createWorld()` calls deep-equal; every `createdAt` equals `NOW − k·60s − 30s` for an integer k; no handle lacks the `.test` suffix. `views.test.mjs`: `postView` has `uri, cid, author, record.text, record.createdAt, indexedAt, likeCount, viewer`; `threadView` of a self-thread root returns the author's replies nested under `replies` and `parent` for a reply; `feedViewPost` for a reply includes `reply.root` and `reply.parent`; avatar URL host is `cdn.bsky.app`; `avatarSvg('x') === avatarSvg('x')`.
- [ ] **Step 2: Run** `node --test tools/walkthrough/test/world.test.mjs tools/walkthrough/test/views.test.mjs` — Expected: FAIL (modules missing).
- [ ] **Step 3: Implement** the four modules.
- [ ] **Step 4: Run the same command** — Expected: PASS.
- [ ] **Step 5: Commit** (with go-ahead): `feat(walkthrough): Invented world and Bluesky view builders`.

### Task 3: The fake XRPC service

**Files:**
- Create: `tools/walkthrough/fake/xrpc.mjs`, `tools/walkthrough/fake/allowlist.mjs`
- Test: `tools/walkthrough/test/xrpc.test.mjs`

**Interfaces:**
- Consumes: Task 2 (`World`, view builders); `ENDPOINTS.md` for the NSID list and shapes.
- Produces: `createFakeBluesky(world) -> { handle({method, nsid, params, body, auth}) -> {status, json} , unknown: string[] }`. Covers every NSID in `ENDPOINTS.md` that bsky.app or the script needs for the scenes, including: `com.atproto.server.createSession`/`getSession`/`refreshSession` (accept the demo account with any password; return JWTs whose payload has the claims `ENDPOINTS.md` lists, `exp` far after `WALKTHROUGH_NOW`, signature segment `fake`), `com.atproto.identity.resolveHandle`, `app.bsky.actor.getPreferences`/`getProfile`/`getProfiles`, `app.bsky.feed.getTimeline` (cursor paging over `world.timeline`, 30 per page), `getPostThread`, `getPosts`, `getAuthorFeed`, `app.bsky.notification.listNotifications`/`getUnreadCount`, `app.bsky.graph.getLists`/`getList`, `com.atproto.repo.createRecord`/`deleteRecord`/`applyWrites`/`uploadBlob`. `allowlist.mjs` exports `HARMLESS: Set<string>` (NSIDs answered `{}` with 200, e.g. analytics-like or unread-chat counters, from `ENDPOINTS.md`). Unknown NSIDs return 501 and are pushed to `unknown`.

- [ ] **Step 1: Write failing tests** — `getTimeline` returns 30 items then a cursor that returns the rest and no cursor at the end; `createSession` for `demo.test` returns `did === world.me` and `accessJwt` with three dot-separated parts whose middle decodes to JSON with `exp`; `like then read shows viewer.like and likeCount+1` (createRecord `app.bsky.feed.like` then `getPosts`); deleteRecord of that like reverts both; `createRecord` of a post adds it to the author feed; `unknown endpoint is reported` (`app.bsky.unspecced.nope` → 501 and listed); a `HARMLESS` NSID → 200 `{}` and not listed.
- [ ] **Step 2: Run** `node --test tools/walkthrough/test/xrpc.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** (with go-ahead): `feat(walkthrough): Fake Bluesky XRPC service`.

### Task 4: Browser harness, script injection and a smoke scene

**Files:**
- Create: `tools/walkthrough/browser/route.mjs`, `tools/walkthrough/browser/session.mjs`, `tools/walkthrough/browser/userscript.mjs`, `tools/walkthrough/browser/settings.mjs`, `tools/walkthrough/record.mjs`, `tools/walkthrough/scenes/00-smoke.mjs`
- Test: `tools/walkthrough/test/route.test.mjs`, `tools/walkthrough/test/userscript.test.mjs`
- Modify: `package.json` (devDependencies `jquery@3.7.1`, `jquery-ui@1.14.2` if the npm builds match the CDN files; script `"walkthrough:record": "node tools/walkthrough/record.mjs"`)

**Interfaces:**
- Consumes: Tasks 2–3; `ENDPOINTS.md` (hosts, session storage).
- Produces:
  - `classifyRequest(url: string) -> 'page' | 'fake-xrpc' | 'fake-image' | 'fake-card' | 'harmless' | 'blocked'` (pure, in `route.mjs`), and `installRoutes(context, fake, {onBlocked(url)})` which fulfills fake responses with `access-control-allow-origin: *` (and answers CORS preflights), serves `avatarSvg`/`imageSvg` as `image/svg+xml` for CDN URLs, answers `cardyb.bsky.app/v1/extract` from `world` link cards, and aborts `blocked`.
  - `sessionInitScript(world) -> string` (`session.mjs`): seeds bsky.app's stored session for `demo.test` on the fake PDS `https://pds.walkthrough.test`, in the format `ENDPOINTS.md` recorded.
  - `userscriptInitScript({scriptSource, jquerySource, jqueryUiSource, gmValues}) -> string` (`userscript.mjs`): defines `GM_getValue`, `GM_setValue`, `GM_listValues`, `GM_addStyle`, `GM_xmlhttpRequest` (via `fetch`, so routes apply), `GM.getValue`/`GM.setValue`/`GM.xmlhttpRequest` (promise forms), `GM_info`, `unsafeWindow = window`, backed by an in-memory store seeded from `gmValues`; then jQuery, jQuery UI, then the script, at document start.
  - `walkthroughSettings() -> object` (`settings.mjs`): the GM values the script reads at start, using the script's own config keys (see `src/ConfigWrapper.js`, `src/components/ConfigModal.js`): AT Protocol service `https://pds.walkthrough.test`, handle `demo.test`, an app password string `walkthrough-not-a-password`; remote state sync off; the features the scenes need on (reply sidecar, unroll threads, feed map, timestamp ages, watched threads, markdown links). Same object for every scene.
  - Scene module contract (used by every later scene): `export default { id: string, title: string, chapter: boolean, setup(world) -> void, async run({page, world, fake, clock, ov}) }`. `chapter: false` for `00-smoke`, which is never part of the overview.
  - `record.mjs` CLI: `node tools/walkthrough/record.mjs [--scene <id>] [--speed <n>] [--headed]`. Fails if `dist/bluesky-navigator.user.js` is missing. Per scene: fresh `createWorld()` + `scene.setup(world)`, fresh `createFakeBluesky`, new context (viewport 1280×800, `recordVideo` 1280×800 into `out/raw/`), `context.clock.install({time: WALKTHROUGH_NOW})` (time then flows; scenes jump it with `clock.fastForward`), routes, init scripts, `page.goto('https://bsky.app/')`, `scene.run`, close, move the webm to `out/raw/NN-<id>.webm` and write `out/raw/NN-<id>.json` `{id, title, chapter, durationMs}`. After each scene it fails (non-zero exit, message naming them) if `fake.unknown` or blocked requests are non-empty, or a page error was thrown.

- [ ] **Step 1: Write failing tests** — `route.test.mjs`: `classifyRequest` maps `https://bsky.app/`→`page`; `https://pds.walkthrough.test/xrpc/x`, `https://bsky.social/xrpc/x`, `https://api.bsky.app/xrpc/x`, `https://public.api.bsky.app/xrpc/x`, `https://api.bsky.chat/xrpc/x`, `https://oyster.us-east.host.bsky.network/xrpc/x`→`fake-xrpc`; `https://cdn.bsky.app/img/avatar/plain/did/x@jpeg`→`fake-image`; `https://cardyb.bsky.app/v1/extract?url=x`→`fake-card`; `https://clearsky.services/x`, `https://surreal.cloud/x`, `https://example.org/`→`blocked`. `userscript.test.mjs`: evaluating the init script in a `vm` context with a stub `window`/`document` defines all listed GM functions, `GM_getValue(k)` returns the seeded value, `GM_setValue` then `GM_getValue` round-trips.
- [ ] **Step 2: Run** `node --test tools/walkthrough/test/route.test.mjs tools/walkthrough/test/userscript.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Implement** the modules, `record.mjs`, and `00-smoke.mjs` (setup adds nothing; run waits for the feed, presses `j` twice, waits 2 s).
- [ ] **Step 4: Run unit tests** — Expected: PASS.
- [ ] **Step 5: Smoke run** — `npm run build && node tools/walkthrough/record.mjs --scene smoke`. Expected: exit 0; no unknown/blocked requests reported. Extract a frame (`ffmpeg -ss 3 -i tools/walkthrough/out/raw/00-smoke.webm -frames:v 1 /tmp/…/smoke.png`, scratchpad path) and look at it: invented posts and avatars in the Following feed, the script's selection ring on the second post, no error toast, no login screen. Run it twice; frames at the same offset match visually.
- [ ] **Step 6: Commit** (with go-ahead): `feat(walkthrough): Record bsky.app against the fake API with the script injected`.

### Task 5: Overlays and title cards

**Files:**
- Create: `tools/walkthrough/overlay.mjs`, `tools/walkthrough/scenes/00-title.mjs`, `tools/walkthrough/scenes/99-outro.mjs`, `tools/walkthrough/cards/card.html`
- Test: `tools/walkthrough/test/overlay.test.mjs`

**Interfaces:**
- Consumes: scene contract (Task 4).
- Produces: `overlay.mjs`, ported to JS from `~/dev/_projects/frontline-presence/frontend/e2e/walkthrough-helpers.ts` (credit the source in a header comment): `SPEED` (env `WALKTHROUGH_SPEED`, default 1), `wait(ms)`, `readTime(text) -> ms` (250 wpm, 2500 ms floor), `installCursor(context)`, `showAnnotation(page, text, ms?)`, `hideAnnotation(page)`, `highlight(page, locator, label?)`, `clearHighlight(page)`, `spotlightWith(page, locator, text)`, `hoverAndClick(page, locator)`, `smoothScroll(page, dy)`, and new `pressKey(page, key, caption)` (shows the caption, presses the key with a visible key badge, holds for `readTime`). Drop the Signal/bot/mobile/theme helpers. Click jitter uses a seeded generator, not `Math.random`. The `ov` object passed to scenes is this module.
  - `00-title` (`chapter: true`, title "Bluesky Navigator") shows `card.html` with the name and one line ("Keyboard navigation, read tracking and more for bsky.app"); `99-outro` (`chapter: false`) shows the install line ("Install: github.com/tonycpsu/bluesky-navigator"). Cards are served by the route handler at `https://bsky.app/__walkthrough/card?…` (classified `page-card`; add to `classifyRequest` and its test).

- [ ] **Step 1: Write failing tests** — `readTime('one two') === 2500`; `readTime` of 500 words is 120000; the seeded jitter yields the same sequence on two runs.
- [ ] **Step 2: Run** `node --test tools/walkthrough/test/overlay.test.mjs tools/walkthrough/test/route.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run tests** — Expected: PASS. Then `node tools/walkthrough/record.mjs --scene title` and `--scene outro`; look at a frame of each.
- [ ] **Step 5: Commit** (with go-ahead): `feat(walkthrough): Captions, spotlights, cursor and title cards`.

### Task 6: Assembly

**Files:**
- Create: `tools/walkthrough/assemble.mjs`, `tools/walkthrough/chapters.mjs`
- Test: `tools/walkthrough/test/chapters.test.mjs`
- Modify: `package.json` (scripts `"walkthrough:assemble": "node tools/walkthrough/assemble.mjs"`, `"walkthrough": "npm run build && npm run walkthrough:record && npm run walkthrough:assemble"`)

**Interfaces:**
- Consumes: `out/raw/NN-<id>.webm` + `.json` (Task 4).
- Produces: `ffmetadata(chapters: {title, durationMs}[]) -> string` (`chapters.mjs`, pure: `;FFMETADATA1` header and one `[CHAPTER]` block per entry with `TIMEBASE=1/1000`, cumulative `START`/`END`, `title=`). `assemble.mjs`: each raw webm with `chapter: true` except `00-title` → `out/clips/NN-<id>.mp4` (H.264, `-crf 23`, `-pix_fmt yuv420p`, `-movflags +faststart`, `-an`); overview = all `chapter: true` scenes in NN order plus `99-outro`, concatenated, re-encoded the same way, with chapters from `ffmetadata` (durations measured with ffprobe, outro folded into the last chapter) → `out/overview.mp4`. Prints each output's size; warns if a clip exceeds 10 MB. Flag `--include-smoke` treats `00-smoke` as a chapter (for testing only).

- [ ] **Step 1: Write failing test** — `ffmetadata([{title:'A',durationMs:1000},{title:'B',durationMs:2500}])` equals the exact expected string with `START=0 END=1000` and `START=1000 END=3500`.
- [ ] **Step 2: Run** `node --test tools/walkthrough/test/chapters.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run test** — PASS. Then record `title`, `smoke` (temporarily treated as a chapter via `--include-smoke` flag on assemble) and `outro`, assemble, and check with `ffprobe -show_chapters tools/walkthrough/out/overview.mp4` that chapters exist and the stream has no audio.
- [ ] **Step 5: Commit** (with go-ahead): `feat(walkthrough): Build clips and the chaptered overview`.

### Tasks 7–13: Scenes

Each scene task: **Create** `tools/walkthrough/scenes/NN-<id>.mjs` (scene contract from Task 4, `chapter: true`); its `setup(world)` adds the invented accounts and posts the scene needs; `run` uses `ov` captions/spotlights and real keys. **Verify** with `node tools/walkthrough/record.mjs --scene <id>`: exit 0, then extract frames every 2 s into the scratchpad and look at them: the feature is visible and does what the caption says, nothing broken, empty or real. Run it twice; same frames. Clip length 15–40 s at speed 1. **Commit** (with go-ahead): `feat(walkthrough): <title> scene`. Captions follow the format in Global Constraints; check each claim against the script's behavior (README tables, `src/`).

- [ ] **Task 7: `01-navigation`, "Navigation and read tracking"** — Content: the base feed. Show: `j`/`k` moving the selection ring; posts marked read as you pass (the read styling); `"` toggling show all / only unread; the position indicator in the toolbar.
- [ ] **Task 8: `02-feed-map`, "Feed map"** — Content: ~20 posts with clearly varied like/repost/reply counts (a few very high, most low), a mix of posts, replies and reposts. Show: the feed map with heat by engagement, the zoom window around the selection, clicking a segment to jump.
- [ ] **Task 9: `03-threads`, "Threads"** — Content: a 4-post self-thread by one account whose root is in the feed; a post with ~6 replies from various accounts, one reply having its own replies. Show: the unrolled thread stepped through with `j`/`k` (post numbers 1/4…4/4); the reply sidecar beside a post; `→` into the replies and drilling into the reply that has replies; `←` back.
- [ ] **Task 10: `04-filters`, "Filters and rules"** — Content: posts from a few accounts and on a couple of topics that rules can match; preset rules in `settings.mjs` only if the scene needs them before typing (prefer showing them created on screen). Show: `/` and typing a quick filter; a rule highlighting/hiding posts; `Alt+0` clearing it.
- [ ] **Task 11: `05-composer`, "Markdown links"** — Content: link cards for two invented URLs under `https://example.com/…` served by the fake card endpoint, with generated thumbnails. Show: typing `[text](url)` in the composer and the preview strip; a second link and choosing it for the card by clicking it (the `!` appears); pressing Post: the fake `applyWrites`/`createRecord` accepts it and the new post shows in the feed with the link text and the chosen card.
- [ ] **Task 12: `06-ages-watch`, "Timestamp ages and watched threads"** — Content: posts spread from minutes to days old (so age colors vary); a thread the demo user watches. Show: the age colors; watching a thread (the bell); then `clock.fastForward` past the watch poll interval (`DEFAULT_INTERVAL_MS` in `src/watch/WatchPoller.js`) after the scene adds a reply to the world, with a caption like "A few minutes later…"; the new-reply indicator appears through the script's own polling.
- [ ] **Task 13: `07-settings`, "Settings"** — Show: opening the settings window, scrolling past a few sections (display, threads, feed map, filters), closing it. No real credentials visible (the AT Protocol section shows the fake service and `demo.test`; the password field is masked).

### Task 14: Full run and README Features section

**Files:**
- Modify: `README.md` (new `## Features` section before the shortcut tables)
- Create: `tools/walkthrough/README.md` (how to run, requirements: Node 22, `npx playwright install chromium`, ffmpeg; how to add a scene; that `ENDPOINTS.md` must be refreshed with `recon.mjs` when bsky.app changes)

- [ ] **Step 1: Full run** — `npm run walkthrough`. Expected: exit 0; `out/clips/` has 7 mp4s (01–07); `out/overview.mp4` has 8 chapters (title + 7); each clip ≤ 10 MB or a warning is printed.
- [ ] **Step 2: Reproducibility check** — run again; for each clip compare frames at 25/50/75 % of its length between runs (`ffmpeg … -frames:v 1`), visually the same.
- [ ] **Step 3: Write the Features section** — one `###` entry per scene (title, one or two sentences in US English, then a placeholder line `<!-- video: NN-<id>.mp4 -->` where the owner will paste the uploaded clip link), plus a link placeholder for the overview at the top of the section.
- [ ] **Step 4: Commit** (with go-ahead): `docs: Add a Features section for the walkthrough clips`.

---

## Round 2 (owner requests, 2026-12-01)

Owner asked: smooth scrolling in every scene; 60 fps video; feed map at the top; show unrolled replies and both thread view (`v`) and reader (`V`) modes; the keyboard shortcuts screen (`?`); replying and reposting with hotkeys; sort old to new (`:`) and the all/new filter (`"`).

Decisions (controller): `enableSmoothScrolling: true` and `feedMapPosition: 'Top toolbar'` go in the shared base settings (owner's explicit choice, overriding Ruling 20 for these two); a caption names each once (Smooth scrolling in 01, Position in the feed-map scene). "Unrolled replies" means unrolled threads in the replies sidecar (owner clarified): a reply in the sidecar that is itself a self-thread, shown unrolled there. Clip cap stays 15–40 s, so new behavior goes in new scenes. Final scene order and ids:

01-navigation · 02-unread-sort · 03-feed-map · 04-threads · 05-thread-view · 06-filters · 07-reply-repost · 08-composer · 09-ages-watch · 10-shortcuts · 11-settings

### Task 15: 60 fps capture
Replace Playwright's 25 fps `recordVideo` with a capture that yields 60 fps output: first try CDP `Page.startScreencast` (`everyNthFrame: 1`, PNG or high-quality JPEG) with per-frame timestamps, encoded to constant 60 fps by ffmpeg (duplicating frames between screencast frames); fall back to another headless-safe method if that can't reach smooth motion. Keep the raw-output contract (`out/raw/NN-<id>.webm|mp4` + `.json`), failure behavior and per-scene timeout. Assembly encodes at 60 fps. Verify: ffprobe shows 60 fps on clips and overview; with smooth scrolling on in a scratch run of 01, frames during a `j` press show intermediate scroll positions; file sizes noted (warn > 10 MB). Report achieved real frame cadence (unique frames per second).

### Task 16: Base settings, top feed map, renumbering
Base settings gain `enableSmoothScrolling: true`, `feedMapPosition: 'Top toolbar'`. Rename scene files/ids to the final order above (01, 03, 04, 06, 08, 09, 11 for the existing seven), keeping `title` strings. Move every top-of-frame caption so it doesn't cover the top feed map (and bottom captions so they don't cover the status bar content that matters). Add the two naming captions. Re-record all existing scenes; check frames.

### Task 17: `02-unread-sort`, "Unread filter and sort order"
Move the `"` part out of 01 into this scene; add `:` (forward/reverse order: oldest first). Show the position indicator changing meaningfully.

### Task 18: `05-thread-view`, "Thread view and reader mode"
Content: a post whose replies include a self-thread by one replier. Show the unrolled thread inside the replies sidecar (find how the script unrolls reply threads in the sidecar in src/ and which setting gates it), then `v` full-screen post view with sidecar, close; `V` reader mode (full thread), close. Name default-off settings used.

### Task 19: `07-reply-repost`, "Replying and reposting"
`r` reply to a post (composer opens as a reply, post it; the fake accepts; reply visible), `p` repost menu, `P` repost immediately (repost count/icon updates). Writes go to the fake only.

### Task 20: `10-shortcuts`, "Keyboard shortcuts"
`?` opens the shortcuts help; scroll a little through its sections; Esc closes.

### Task 21: Full run and docs
Full run twice at 60 fps; README Feature Tour updated to 11 entries in order; tools README updated (60 fps capture, new scenes, base settings). Clip sizes checked against the 10 MB GitHub limit.

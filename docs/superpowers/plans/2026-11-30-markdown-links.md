# Markdown Links in Posts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let `[text](url)` typed in bsky.app's composer post as a link with custom text, with
a live preview, blocking on broken markup, and three sending layers (page hook, backup posting
through the script's login, block).

**Architecture:** A tiny self-contained page hook, injected as an inline `<script>` at
document start, wraps `fetch` and hands every `applyWrites` body to the userscript over DOM
events; the userscript rewrites it with pure, unit-tested modules (parse, rewrite, CID) and
hands it back. A composer component tracks editors, renders the preview, blocks bad posts and
chooses between the hook, backup posting and blocking.

**Tech Stack:** Vanilla JS userscript (vite + vite-userscript-plugin), jQuery, `@atproto/api`
0.14 (`BskyAgent`, `RichText`), `multiformats` (already installed), `@ipld/dag-cbor` (new),
`node --test`, Playwright e2e (CI only).

**Spec:** `docs/superpowers/specs/2026-11-30-markdown-links-design.md` (approved). Live recon
facts are in its "What was found live" section.

## Global Constraints

- Owner rules: **never commit, never push, never run `npm test`/Playwright locally, never
  `git stash`.** Verify with `node --test tests/unit/`, `npx eslint <changed files>`,
  `npx prettier --check <new files>`, `npm run build`.
- Work happens on a new branch `feat/markdown-links` created from `main` (the controller
  creates it before Task 1; the untracked spec and plan move with it).
- Syntax: `[text](url)`, `url` must start with `http://` or `https://`; balanced parentheses
  inside the URL allowed; link text has no brackets. `[text]` not followed by `(` is plain text.
- Broken (blocks posting): no closing `)`; empty text `[](url)`; URL without `http(s)://`; URL
  containing whitespace; `[text] (http…)` with a space, only when an `http(s)://` URL follows.
- Link target is the URL **exactly as typed**, never bsky.app's facet URI.
- Facet offsets are UTF-8 byte offsets, start inclusive, end exclusive; facets never overlap.
- A post with markup is never sent unconverted. A request with no markup passes through
  byte-for-byte (same body string).
- Setting `markdownLinks`: checkbox, label "Markdown links in posts", default `true`, help
  "Write [text](https://…) in the composer to post a link with custom text"; Display section,
  after `timestampAgeOldColor`. Changes apply without a reload.
- Link card (`embed`) is left exactly as bsky.app sent it.
- Must work across browsers and script managers; Firefox + Tampermonkey is proved first.
- US English in all copy and comments. No inline imports.

## Review Focus

1. Emoji and other multi-byte characters before, inside and after a link: facets land on
   exactly the link text, and later mention/tag facets shift correctly (Task 2 test).
2. A Wikipedia-style URL `https://en.wikipedia.org/wiki/Foo_(bar)` whose bsky.app facet was
   trimmed: the posted link is the typed URL (Task 2 test).
3. The userscript never answers the hook (crashed, disabled mid-page): a body without markup
   is sent unchanged after the timeout; a body with markup is refused (Task 1 test).
4. Markup in the first post of a three-post thread: every later post's `reply.root` and
   `reply.parent` CIDs are updated (Task 3 test).
5. A request that is not a post write (e.g. `app.bsky.draft.createDraft`, or `applyWrites`
   with only likes/follows) is passed through untouched (Task 1 test).

---

### Task 1: Page hook, bridge and document-start

**Files:**
- Create: `src/markdownLinks/pageHook.js`, `src/markdownLinks/bridge.js`,
  `tests/unit/mdPageHook.test.mjs`
- Modify: `vite.config.js` (header `'run-at': 'document-start'`), `src/main.js`

**Interfaces:**
- Produces:
  - `installPageHook(win: Window, opts: {timeoutMs: number}): void` — fully self-contained
    (no imports, no outer references: it is injected via `.toString()`). Wraps
    `win.fetch`; for `POST` to a URL whose path ends in `/xrpc/com.atproto.repo.applyWrites`
    with a string body, dispatches `bsky-nav-md:request` on `win.document` with
    `detail = JSON.stringify({id, body})` and awaits `bsky-nav-md:response`
    (`detail = JSON.stringify({id, body?: string, error?: string})`). On `body`, calls the
    original fetch with that body (other init fields unchanged). On `error`, returns a
    rejected promise with that message (bsky.app keeps the composer open). On timeout:
    sends the original if `MARKUP_RE = /\[[^\]\n]+\]\(/` does not match the body, else
    rejects. Sets `win.document.documentElement.dataset.bskyNavMdHook` to `'pending'` at install
    and `'active'` once the wrapper sees an `/xrpc/` request carrying an `Authorization`
    header (Ruling 3: behavioral proof; readyState is not).
  - `injectPageHook(doc: Document): void` in `pageHook.js` — appends an inline `<script>`
    whose text is `(${installPageHook})(window, {timeoutMs: 3000})`, then removes the element.
  - `hookStatus(doc): 'active' | 'pending' | 'missing'`.
  - `startBridge(doc, handler: (body: string) => Promise<{body?: string, error?: string}>)` in
    `bridge.js` — listens for requests, answers with the handler's result. Until Task 2 the
    handler returns `{body}` unchanged.

- [ ] **Step 1: Failing tests** in `tests/unit/mdPageHook.test.mjs` with a fake window (fake
  `fetch` recording calls, a real `EventTarget` as `document`, `readyState`, `dataset`):
  - non-applyWrites `POST` (e.g. `…/app.bsky.draft.createDraft`) → original fetch called with
    the same arguments, no request event;
  - applyWrites with a bridge answering `{body: 'X'}` → original fetch called with body `'X'`
    and the original headers;
  - bridge answering `{error: 'nope'}` → promise rejects with `'nope'`, original fetch not
    called;
  - no bridge, `timeoutMs: 20`: body without markup → sent unchanged; body containing
    `[a](example.com/...)` → rejects;
  - install → `'pending'`; an authenticated `/xrpc/` request → `'active'`.
- [ ] **Step 2:** `node --test tests/unit/mdPageHook.test.mjs` → FAIL.
- [ ] **Step 3: Implement** `pageHook.js` and `bridge.js`.
- [ ] **Step 4: Start-up.** Add `'run-at': 'document-start'` to the vite header. In
  `src/main.js`, call `injectPageHook(document)` and `startBridge(...)` (pass-through handler)
  before anything else runs. Defer the rest of start-up so it runs as it did at
  document-idle: wrap the existing top-level start (the main IIFE at ~207 and anything at
  top level that assumes the DOM, the IntersectionObserver proxy excepted, which already
  wants to run early) in a function called on `DOMContentLoaded` (or immediately if
  `readyState !== 'loading'`). Check `GM_addStyle`, the loading indicator and
  `startThemeWatcher()` still work when `document.body`/`head` are missing.
- [ ] **Step 5: Verify** unit tests, eslint, prettier on new files, `npm run build`; confirm the
  built header contains `// @run-at document-start`.

**Controller gate after Task 1:** in Firefox with Tampermonkey (the repo's e2e profile
setup), load the built script, open the composer, type a post, press Post with every
`applyWrites` aborted, and confirm `bskyNavMdHook === 'active'` and the bridge saw the
request. Also confirm the feed, sidecar and settings still start normally. If the hook cannot
see the send, stop and bring it to the owner (spec).

### Task 2: Parser and record rewrite

**Files:**
- Create: `src/markdownLinks/parse.js`, `src/markdownLinks/rewrite.js`,
  `tests/unit/mdParse.test.mjs`, `tests/unit/mdRewrite.test.mjs`,
  `tests/unit/fixtures/applyWrites-thread.json` (copy the captured thread body from the
  recon scratchpad file `exp2-thread-init.json`, `.capturedAfterSend[0].body`)
- Modify: `src/main.js` (bridge handler)

**Interfaces:**
- Produces:
  - `parseMarkdownLinks(text: string): {links: {text: string, url: string, start: number,
    end: number}[], problems: {start: number, end: number, reason: string}[]}` — `start/end`
    are UTF-16 indexes into `text` (for the preview). Reasons, verbatim: `'missing ")"'`,
    `'empty link text'`, `'link must start with http:// or https://'`,
    `'link contains a space'`, `'remove the space between ] and ('`.
  - `utf8Length(s: string): number`.
  - `rewritePostRecord(record: object, typed: {text: string, url: string}[]): {record} |
    {error: string}` — works from bsky.app's link facets: for each `#link` facet whose span is
    preceded by `](` and followed by `)`, with a matching `[` before it, replace
    `[label](span)` by `label`, put a `#link` facet with the typed URL over `label`, shift all
    other facets. The n-th such link must match `typed[n].text`; count or text mismatch →
    error `'Could not match links in the post; nothing was sent.'`. A record whose text has no
    markup returns the same object.
  - `rewriteApplyWrites(body: string, typedPerPost: {text, url}[][]): {body: string} |
    {error: string}` — the k-th `app.bsky.feed.post` create pairs with `typedPerPost[k]`;
    returns the **identical string** when nothing changed.
- Consumes: `startBridge` (Task 1). The handler calls `rewriteApplyWrites` with the typed
  links the composer registered (Task 4 provides them; until then an empty array → no change).

- [ ] **Step 1: Failing tests.**
  - parse: `'see [the docs](https://example.com/a) now'` → one link `{text:'the docs',
    url:'https://example.com/a'}`; `'[x](https://en.wikipedia.org/wiki/Foo_(bar))'` → url
    ends `Foo_(bar)`; `'[sic] (see below)'` and `'[only brackets]'` → no links, no problems;
    each broken case from Global Constraints → its reason.
  - rewrite on the fixture's first post with typed `[{text:'the docs', url:'https://example.com/a/very/long/path/that/goes/on/and/on/for/a/while/0123456789/abcdefghij'}]`
    → text `'Read the docs now @tonyc.org #test'`, link facet `{byteStart:5, byteEnd:13}`,
    mention facet `{byteStart:18, byteEnd:28}`, tag facet `{byteStart:29, byteEnd:34}`,
    `embed`, `langs`, `createdAt` unchanged.
  - emoji: record text `'🎉 [é](x.com/...) 👍 @a.b'` with bsky-style facets → link over `é`
    at bytes 5..7, mention shifted by the removed byte count.
  - trimmed facet: typed URL `https://en.wikipedia.org/wiki/Foo_(bar)`, bsky facet URI
    without the `)` → output facet URI is the typed URL.
  - mismatch: typed `[]` but record has markup → error.
  - `rewriteApplyWrites` with no markup returns the same string (`===`); a body with only a
    `app.bsky.feed.like` create is unchanged.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** wire the bridge handler in `main.js` to `rewriteApplyWrites` (pass-through
  when `config.get('markdownLinks')` is false).
- [ ] **Step 5: Verify** unit tests, eslint, prettier, build.

### Task 3: Threads — recompute CIDs

**Files:**
- Create: `src/markdownLinks/cid.js`, `tests/unit/mdCid.test.mjs`
- Modify: `package.json` (add `@ipld/dag-cbor`, a version compatible with the installed
  `multiformats`), `src/markdownLinks/rewrite.js`

**Interfaces:**
- Produces: `recordCid(record: object): Promise<string>` (dag-cbor encode, sha256, CIDv1
  base32, matching what bsky.app computes). `rewriteApplyWrites` becomes async
  (`Promise<{body}|{error}>`); after rewriting write k, every later write whose
  `reply.root.uri` or `reply.parent.uri` equals `at://{repo}/app.bsky.feed.post/{rkey_k}` gets
  the new CID, recomputing in order so chains stay consistent.

- [ ] **Step 1: Failing tests.**
  - `recordCid(fixture.writes[0].value)` equals
    `'bafyreiadyn3aig54ejdt6odpbhecbp2yp655qgu6sdilgbxf3ny7p5uhpi'` (the CID bsky.app put in
    the second post). This proves the encoder.
  - three-post synthetic thread (built from the fixture), markup in post 1: posts 2 and 3
    have `root.cid` = new CID of post 1; post 3 `parent.cid` = new CID of post 2 (recomputed
    after its own refs changed).
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement.** If the first test cannot pass (encoder mismatch), stop and report
  BLOCKED: the controller then switches to the spec's fallback (markup only in a thread's last
  post; Task 4 shows it as a problem: `'links can only be in the last post of a thread'`).
- [ ] **Step 4:** update Task 2's bridge handler for the async API.
- [ ] **Step 5: Verify** unit tests, eslint, prettier, build (check the bundle still builds
  and note its size change in the report).

### Task 4: Composer preview, typed links and blocking

**Files:**
- Create: `src/markdownLinks/composer.js`, `tests/unit/mdEditorText.test.mjs`
- Modify: `src/main.js`, `src/components/ConfigModal.js` (schema), `src/assets/css/style.css`

**Interfaces:**
- Consumes: `parseMarkdownLinks`, `hookStatus`.
- Produces:
  - `editorText(editorEl: Element): string` — `<p>` children joined with `\n`, `<br>` → `\n`.
  - `startMarkdownComposer({config, getTypedLinks?, backup?})` returning
    `{typedLinksPerPost(): {text,url}[][]}` for the bridge handler.
  - Decision function (pure, in `composer.js`):
    `sendDecision({problems: number, hasMarkup: boolean, hook: 'active'|'pending'|'missing',
    backupAvailable: boolean}): 'send' | 'block-problems' | 'backup' | 'block-no-hook'`.

- [ ] **Step 1: Failing tests:** `editorText` on a fake `<div><p>a</p><p>b<br>c</p></div>` →
  `'a\nb\nc'`; `sendDecision` table: problems → block-problems; no markup → send regardless of
  hook; markup + active → send; markup + pending + backup → backup; markup + missing + no backup
  → block-no-hook.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement.** Watch for `[data-testid=composePostView]` (MutationObserver);
  for each `.ProseMirror` insert one preview strip after the editor's wrapper (3 levels up,
  per recon) and update it on `input`. Strip hidden when the editor has no markup; shows the
  final text with link text underlined and the target domain after it, and problems in place
  with their reason. Capture-phase `click` on `[data-testid=composerPublishBtn]` and
  capture-phase `keydown` Cmd/Ctrl+Enter inside the dialog run `sendDecision`; for anything
  but `send` (and `backup`, Task 5), `preventDefault` + `stopImmediatePropagation` and
  highlight the problem in the strip; `block-no-hook` shows "Links can't be converted on this
  page load. Reload the page, or set an app password in Settings to post them." Theme tokens
  only (Light, Dim, Dark). Setting off → strips removed, nothing blocked, bridge passes
  through; applies without reload.
- [ ] **Step 4:** add the `markdownLinks` schema entry (Global Constraints values).
- [ ] **Step 5: Verify** unit tests, eslint, prettier, build.

### Task 5: Backup posting

**Files:**
- Create: `src/markdownLinks/backupPost.js`, `tests/unit/mdBackupPost.test.mjs`
- Modify: `src/api.js` (`createPost(record): Promise<{uri, cid}>` via
  `com.atproto.repo.createRecord`, collection `app.bsky.feed.post`, repo from
  `requireSession()`), `src/markdownLinks/composer.js`, `src/main.js`

**Interfaces:**
- Produces:
  - `buildBackupRecord({text, links, langs, reply?, quote?, now}): object` — pure: stripped
    text, link facets over the link text, `reply: {root, parent}` strong refs, quote as
    `embed: {$type: 'app.bsky.embed.record', record: {uri, cid}}`, `createdAt: now`.
  - `mergeDetectedFacets(record, detected): object` — adds mention/tag facets from
    `RichText.detectFacets(agent)` that don't overlap the link facets; drops detected link
    facets that overlap.
  - Backup is available when: an app password is configured, exactly one editor, no media or
    GIF attached, and the reply/quote target (if any) is known.

- [ ] **Step 1: Failing tests:** `buildBackupRecord` for `'see [the docs](https://e.com/a)'`
  → text `'see the docs'`, one link facet bytes 4..12; with `reply` refs present; with quote
  → embed record; `mergeDetectedFacets` keeps a mention, drops an overlapping link.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement.** Target: record the post URI when a reply or quote is started
  (capture clicks on `[data-testid=replyBtn]` and the Quote menu item, and the script's own
  `r` path in `ItemHandler.openReplyDialog`), resolve CID and root via `agent.getPosts`.
  Languages: the composer's language button value if readable, else the browser's primary
  language. On `backup`: build, merge facets, `createPost`, close the composer (Cancel, then
  discard the draft prompt; verify live), show a toast "Posted with links (sent by Bluesky
  Navigator)". On failure: keep the composer open, toast the error.
- [ ] **Step 4: Verify** unit tests, eslint, prettier, build.

### Task 6: E2e and README

**Files:**
- Create: `tests/e2e/markdown-links.spec.ts`
- Modify: `README.md`

- [ ] **Step 1:** e2e (same conventions as `tests/e2e/timestamp-age.spec.ts`, `test.slow()`):
  route-abort every `com.atproto.repo.applyWrites`, `createRecord` and
  `app.bsky.draft.*` request first. Cases: typing `[the docs](https://example.com/a)` shows
  the preview with "the docs"; typing `[x](https://exa` shows `missing ")"` and pressing
  Cmd/Ctrl+Enter sends no applyWrites request; a valid post's aborted `applyWrites` body has
  text without markup and a link facet with the typed URL; `bskyNavMdHook` is `'active'`.
  Close the composer without saving a draft in `finally`.
- [ ] **Step 2:** `npx tsc --noEmit -p tests/tsconfig.json` passes; do not run Playwright.
- [ ] **Step 3:** README bullet for markdown links (syntax, preview, blocking, app-password
  backup).

The controller does the live check after Task 6 in Firefox + Tampermonkey: preview in Light,
Dim, Dark; blocking; a send captured and aborted with the correct body; nothing posted
(check the account's latest post before and after).

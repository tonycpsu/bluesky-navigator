# Choosing the Link Card Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `![text](url)` posts like `[text](url)` and makes the post's link card the card for
`url`, chosen from a clickable preview, built by the script at send time.

**Architecture:** The parser marks card links; the composer shows "Card: <domain>", flags card
problems and toggles the `!` through the editor. At send, the bridge handler builds each marked
post's card (cardyb metadata, thumbnail resized like bsky.app, uploaded **by the page hook with
the intercepted `applyWrites` request's own `Authorization`**, so the token never leaves the
page and it works in every script manager) and swaps it into the record before CIDs are
recomputed. The hook's 3 s wait stays for a silent userscript; a live one extends it.

**Tech Stack:** Vanilla JS userscript (vite + vite-userscript-plugin), `@atproto/api` 0.14,
`node --test`, Playwright e2e (CI only).

**Spec:** `docs/superpowers/specs/2026-11-30-link-card-choice-design.md` (approved, binding),
extending `docs/superpowers/specs/2026-11-30-markdown-links-design.md`. Precedent plan:
`docs/superpowers/plans/2026-11-30-markdown-links.md`.

## Global Constraints

- Owner rules: **implementers never commit, never push, never `git stash`, never run
  `npm test` or Playwright/e2e locally** (e2e spec files may be written; they run only in CI).
  Leave all changes uncommitted.
- Unit tests: `source ~/.nvm/nvm.sh && nvm use 22 && node --test tests/unit/*.test.mjs`
  (or one file). Also `npx eslint <changed files>`, `npx prettier --check <changed files>`,
  `npm run build` (refreshes `dist/`).
- Live checks must abort or fake `com.atproto.repo.uploadBlob` and `applyWrites` (and
  `createRecord`, `app.bsky.draft.*`). Nothing is ever posted.
- Syntax: `!` immediately before `[text](url)`; the `!` is markup and is removed. A `!`
  separated by a space is ordinary text. Only markdown links can carry the marker.
- Problems (block posting, verbatim): `only one link per post can have the card`;
  `a post with images or video can't have a link card`.
- Preview line: `Card: <domain>` only when a marker is present; nothing new otherwise.
- Posts without a `!` marker: no change at all (byte-for-byte pass-through still holds; the
  existing broken-card check `CARD_ERROR` still applies to them).
- Card = `app.bsky.embed.external` with `uri` = the typed URL exactly (never cardyb's `url`);
  quotes get `app.bsky.embed.recordWithMedia` with the quoted record kept and the card as
  `media`. bsky.app's card is discarded.
- Failures: link unreadable (error or empty result) → block, naming the domain; service
  unreachable / server error, or upload rejected for authorization → block; image fetch or
  any other upload failure → card without `thumb`; no title but description or image → URL as
  title. A Tenor GIF (`external.uri` host `media.tenor.com`) counts as attached media.
- Confirmed facts (2026-11-30, public GETs and bsky.app bundle `index-b99cb4c2…js`):
  - metadata: `GET https://cardyb.bsky.app/v1/extract?url=<encodeURIComponent(url)>`,
    `access-control-allow-origin: *`; 200 → `{error: "", likely_type, url, title,
    description, image, icon}` (`image` is a proxy URL `https://cardyb.bsky.app/v1/image?url=…`,
    also ACAO `*`); unreadable links answer **HTTP 400** with `{"error":"Unable to generate link
    preview",…}` or `{"Error":"invalid URL"}`. bsky.app aborts after 5000 ms and treats
    `error !== ''` as failure.
  - thumbnail: bsky.app downloads `image` (15000 ms), scales to fit 2000×2000, re-encodes as
    JPEG via canvas, binary-searching integer quality 1–100 for the largest whose
    `Math.round(3 * dataUri.length / 4) < 1000000`; then `uploadBlob` with encoding
    `image/jpeg`; uses the response `blob` as `external.thumb`.
- US English in all copy and comments. No inline imports.

## Review Focus

1. cardyb answers 429 or another non-client-fault status (5xx, 408): "try again" message
   (unreachable), not "preview couldn't be loaded" (Task 3 test).
2. A Wikipedia URL with `(…)` marked while bsky.app's own card is the broken `…)` copy: the post
   goes out with the typed-URL card, not `CARD_ERROR`, and the card `uri` is the typed URL even
   when cardyb returns a different `url` (Tasks 2 and 3 tests).
3. Card building takes longer than 3 s with a live userscript: the post still sends; with a
   silent userscript, markup is still refused at the 3 s timeout (Task 4 test).
4. Clicking a link in the preview of a multi-paragraph post with emoji before it: the `!` lands
   immediately before that link's `[` (Task 6 test).
5. First post of a thread carries a marker: the second post's reply refs get the CID of the
   final record (new text **and** new embed) (Task 5 test).

---

### Task 1: Live recon (controller)

Run by the controller in Firefox + Tampermonkey with the built script (current branch), every
write aborted. No code changes. Record findings in the scratchpad file
`card-choice-recon.md` (append a "Plan recon" section).

- [ ] **Step 1: uploadBlob shape.** Type a post with `https://github.com`, wait for bsky.app's
  card, press Post with `uploadBlob` aborted. Record method, URL (same PDS origin as
  `applyWrites`), headers (`Authorization: Bearer …` redacted, `Content-Type: image/jpeg`) and
  body type. Expected: as in Global Constraints. If the header names differ, Task 4 copies them.
- [ ] **Step 2: Editor edits.** In the composer, focus the editor, place a DOM selection
  before a `[` and run `document.execCommand('insertText', false, '!')`; then select that `!`
  and run `document.execCommand('delete')`. Expected: text changes in the editor **and**
  bsky.app's character counter changes. If not, try a synthetic `paste` `ClipboardEvent` with a
  `DataTransfer` holding `!`; report which works (Task 6 uses it).
- [ ] **Step 3: Per-post media.** Open a two-post thread, attach an image to post 2 only.
  Record the per-post container: the highest ancestor of each `.ProseMirror` that contains
  exactly one `.ProseMirror`, and whether post 2's image is inside it and post 1's is not.
  Also attach a GIF to a post and capture the aborted `applyWrites`: confirm the embed is
  `app.bsky.embed.external` with `external.uri` host `media.tenor.com`. If the per-post
  container does not hold its own media, Task 6 runs the composer media check only for
  single-editor composers (the send-side check covers threads, per spec).

**Gate:** if Step 1 shows `uploadBlob` cannot be repeated with the same headers (for example
a DPoP proof), stop and bring it to the owner.

### Task 2: Parse the marker; match it in the rewrite

**Files:**
- Modify: `src/markdownLinks/parse.js`, `src/markdownLinks/rewrite.js` (`linksMatch`,
  `rewritePostRecord`)
- Test: `tests/unit/mdParse.test.mjs`, `tests/unit/mdRewrite.test.mjs`

**Interfaces:**
- Produces:
  - `parseMarkdownLinks(text)` links gain `card: boolean`; for a card link `start` is the
    index of the `!` (so every consumer that strips `[start, end)` also strips the `!`).
    Problems unchanged (a problem still starts at `[`).
  - `REASONS.tooManyCards = 'only one link per post can have the card'`,
    `REASONS.cardWithMedia = "a post with images or video can't have a link card"`.
  - `cardProblems(links, {hasMedia: boolean}): string[]` — reasons, in that order:
    `tooManyCards` when more than one card link; `cardWithMedia` when any card link and
    `hasMedia`.
  - Typed links everywhere become `{text: string, url: string, card?: boolean}`;
    `linksMatch` also requires `Boolean(l.card) === Boolean(wanted[n].card)`.
  - `rewritePostRecord` skips the `brokenCard` check when any wanted link has `card: true`
    (that card is replaced in Task 5).

- [ ] **Step 1: Failing tests.**
  - `'see ![the docs](https://example.com/a) now'` → one link `{text: 'the docs', url:
    'https://example.com/a', card: true, start: 4, end: 38}`.
  - `'wow ! [x](https://a.com)'` → `card: false`, `start: 6`; `'[x](https://a.com)'` →
    `card: false`.
  - `'![a](https://a.com) ![b](https://b.com)'` → `cardProblems(links, {hasMedia: false})`
    deep-equals `['only one link per post can have the card']`; one card + `hasMedia: true` →
    `["a post with images or video can't have a link card"]`; no card + media → `[]`.
  - rewrite: `bskyRecord('see ![ex](https://example.com) now')` with typed
    `[{text: 'ex', url: 'https://example.com', card: true}]` → text `'see ex now'`, link facet
    bytes 4..6.
  - typed `card: false` for a record whose text has `![ex](…)` → `{error: MISMATCH}`.
  - `withCard(bskyRecord('!' + WIKI_RAW), `${WIKI_URL})`)` with typed
    `[{...WIKI_TYPED[0], card: true}]` → a `record` (no `CARD_ERROR`); without the `!` and
    `card` the existing test still gives `CARD_ERROR`.
- [ ] **Step 2:** `node --test tests/unit/mdParse.test.mjs tests/unit/mdRewrite.test.mjs` →
  new tests FAIL.
- [ ] **Step 3: Implement.** In `parseMarkdownLinks`, a link whose `[` is at `open > 0` with
  `text[open - 1] === '!'` gets `card: true` and `start: open - 1`.
- [ ] **Step 4:** run all unit tests → PASS (existing `[…]` tests untouched). Leave uncommitted.

### Task 3: Card builder

**Files:**
- Create: `src/markdownLinks/card.js`, `src/markdownLinks/thumb.js`,
  `tests/unit/mdCard.test.mjs`
- Modify: `src/markdownLinks/composer.js` (import `linkDomain` from `card.js` instead of its
  private copy)

**Interfaces:**
- Produces (`card.js`, pure apart from injected deps):
  - `CARDYB_EXTRACT = 'https://cardyb.bsky.app/v1/extract?url='`, `META_TIMEOUT_MS = 5000`,
    `IMAGE_TIMEOUT_MS = 15000`, `UPLOAD_TIMEOUT_MS = 15000`, `CARD_WAIT_MS = 40000`.
  - `linkDomain(url: string): string` — hostname without `www.`, or `url` if unparsable.
  - `CARD_MESSAGES` (exact copy):
    - `unreadable(domain)` → ``Couldn't load a preview for ${domain}. Remove the ! before the link to post without choosing its card.``
    - `failed(domain)` → ``Couldn't build the link card for ${domain}. Try again, or remove the ! before the link to post without choosing its card.``
    - `media` → `"A post with images, video or a GIF can't have a link card. Remove the ! before the link, or the attachment."`
  - `fetchLinkMeta(url, {fetch, timeoutMs?}): Promise<{status: 'ok', title: string,
    description: string, image: string} | {status: 'unreadable'} | {status: 'unreachable'}>`.
    Classification: network error/abort → unreachable; HTTP 408, 429 or ≥ 500 → unreachable;
    other 4xx → unreadable; 200 with unparsable JSON → unreachable; 200 with `error` a
    non-empty string, or title, description and image all empty → unreadable.
  - `cardExternal(url, meta, thumb?): {uri, title, description, thumb?}` — `uri: url`,
    `title: meta.title || url`, `description: meta.description || ''`, `thumb` only if given.
  - `embedHasMedia(embed): boolean` — `app.bsky.embed.images` / `app.bsky.embed.video`, either
    as `media` of a `recordWithMedia`, or an `app.bsky.embed.external` whose `uri` hostname
    is `media.tenor.com`.
  - `withCardEmbed(embed, external): object` — `app.bsky.embed.record` →
    `{$type: 'app.bsky.embed.recordWithMedia', record: embed, media: {$type:
    'app.bsky.embed.external', external}}`; `recordWithMedia` → same `record`, new `media`;
    anything else (none, external) → `{$type: 'app.bsky.embed.external', external}`.
  - `buildCard(url, {fetch, prepareThumb, uploadBlob}): Promise<{external} | {error}>`, where
    `prepareThumb(blob: Blob): Promise<{dataUri: string, mime: string} | null>` and
    `uploadBlob(dataUri, mime): Promise<{blob: object} | {error: string, status: number}>`.
    Unreadable → `{error: CARD_MESSAGES.unreadable(domain)}`; unreachable →
    `{error: CARD_MESSAGES.failed(domain)}`; image fetch (`IMAGE_TIMEOUT_MS`) failing or
    non-2xx, `prepareThumb` null/throwing, or upload error other than status 401/403 → card
    without thumb; upload status 401/403 → `{error: CARD_MESSAGES.failed(domain)}`.
- Produces (`thumb.js`):
  - `THUMB_LIMITS = {maxDimension: 2000, maxSize: 1000000}`.
  - `fitWithin({width, height}, maxDimension): {width, height}` — unchanged if both ≤ max,
    else scaled by `min(max/w, max/h)`, rounded.
  - `dataUriSize(dataUri): number` = `Math.round(3 * dataUri.length / 4)`.
  - `searchQuality(encode: (quality: number) => Promise<string>, maxSize): Promise<string|null>`
    — bsky.app's search: `lo = 0, hi = 101`; while `hi - lo > 1`, `q = Math.round((hi + lo)/2)`,
    `encode(q / 100)`; `dataUriSize` under `maxSize` → keep it, `lo = q`; else `hi = q`;
    null if nothing was kept.
  - `prepareThumb(blob, limits = THUMB_LIMITS): Promise<{dataUri, mime: 'image/jpeg'} | null>`
    — DOM only (`createImageBitmap`, canvas, `toDataURL('image/jpeg', q)`); null on any
    failure. Not unit-tested (live check).
  - `dataUriToBytes(dataUri): Uint8Array`.

- [ ] **Step 1: Failing tests** in `tests/unit/mdCard.test.mjs` with a fake `fetch` mapping
  URLs to `{status, body}`:
  - request URL is `CARDYB_EXTRACT + encodeURIComponent('https://en.wikipedia.org/wiki/Foo_(bar)')`.
  - 200 `{error:'', title:'GitHub', description:'d', image:'https://cardyb.bsky.app/v1/image?url=x', url:'https://github.com/'}`
    → `buildCard('https://github.com', …)` external deep-equals `{uri: 'https://github.com',
    title: 'GitHub', description: 'd', thumb: BLOB}` and `uploadBlob` got the fake
    `prepareThumb`'s `dataUri` and `'image/jpeg'`.
  - 400 `{"error":"Unable to generate link preview"}` → `{error: "Couldn't load a preview for
    example.com. Remove the ! before the link to post without choosing its card."}`.
  - 200 with title/description/image all `''` → the same unreadable error.
  - 200 `{error:'', title:'', description:'d', image:''}` → title `'https://example.com'`, no
    `thumb`, `uploadBlob` not called.
  - 500, 429, a rejecting fetch → `CARD_MESSAGES.failed('example.com')`.
  - image 404, `prepareThumb` → null, upload `{error:'x', status: 400}`, upload
    `{error:'x', status: 0}` → each a card without `thumb`; upload status 401 and 403 →
    `failed` error.
  - `embedHasMedia`: images → true; recordWithMedia with video → true; external
    `https://media.tenor.com/abc.gif` → true; external `https://example.com` → false; record →
    false; undefined → false.
  - `withCardEmbed` on `undefined`, on an external, on `{$type:'app.bsky.embed.record',
    record:{uri:'at://x', cid:'y'}}` (record kept `===`), on a recordWithMedia.
  - `fitWithin({width: 4000, height: 1000}, 2000)` → `{width: 2000, height: 500}`;
    `{width: 1200, height: 630}` unchanged; `searchQuality` with
    `encode = (quality) => 'x'.repeat(Math.round(quality * 1000))` and maxSize 60 → returns
    `'x'.repeat(70)` (quality 0.07 is the largest whose `dataUriSize` is under 60).
- [ ] **Step 2:** `node --test tests/unit/mdCard.test.mjs` → FAIL (module missing).
- [ ] **Step 3: Implement** `card.js` and `thumb.js`. `fetchLinkMeta` uses an
  `AbortController` with `timeoutMs`.
- [ ] **Step 4:** all unit tests → PASS; eslint/prettier on new files. Leave uncommitted.

### Task 4: Hook — extend the wait and upload with bsky.app's authorization

**Files:**
- Modify: `src/markdownLinks/pageHook.js`, `src/markdownLinks/bridge.js`
- Test: `tests/unit/mdPageHook.test.mjs`

**Interfaces:**
- Produces:
  - `HOOK_UPLOAD_EVENT = 'bsky-nav-md:upload'`, `HOOK_UPLOAD_RESULT_EVENT =
    'bsky-nav-md:upload-result'`, `HOOK_MAX_EXTEND_MS = 60000` (repeated as literals inside
    `installPageHook`, which must stay self-contained). `HOOK_TIMEOUT_MS` stays 3000.
  - Response `{id, extendMs: number}` (no `body`/`error`) restarts that request's timer with
    `Math.min(extendMs, 60000)` and does not settle it.
  - For each intercepted request the hook keeps, while it awaits the bridge, the
    `Authorization` value (from `init.headers` or the `Request`'s headers) and the XRPC base
    (request URL up to `/xrpc/`). Upload event detail `{id, uploadId, dataUri, mime}`: for an
    `id` still pending, decode the data URI (`atob`) to a `Blob` of type `mime` and call the
    **original** fetch `POST <base>/xrpc/com.atproto.repo.uploadBlob` with headers
    `{Authorization, 'Content-Type': mime}`; answer `{uploadId, blob}` (the response JSON's
    `blob`) on 2xx, else `{uploadId, error, status}` (`status: 0` on a network error; unknown
    `id` or no Authorization → `{uploadId, error: 'no authorization', status: 401}` without
    fetching).
  - `startBridge(doc, handler, onError)`: handler is now `(body, ctx) => Promise<…>` with
    `ctx = {extend(ms: number): void, uploadBlob(dataUri, mime): Promise<{blob} |
    {error, status}>}`; `uploadBlob` resolves `{error: 'timeout', status: 0}` after
    `UPLOAD_TIMEOUT_MS` (from `card.js`).

- [ ] **Step 1: Failing tests** (existing `makeWindow`; add `atob`, `Blob` to `win` if the hook
  reads them from `win`):
  - `timeoutMs: 20`, bridge handler calls `ctx.extend(500)` then answers `{body: 'X'}` after
    100 ms → original fetch called with body `'X'`.
  - same body with markup, handler never answers and never extends → still rejects (the
    existing timeout test keeps passing).
  - handler calls `ctx.uploadBlob('data:image/jpeg;base64,/9j/', 'image/jpeg')` while pending:
    the fake fetch records a call to `https://pds.example.com/xrpc/com.atproto.repo.uploadBlob`
    with `method: 'POST'`, `Authorization: 'Bearer t'`, `Content-Type: 'image/jpeg'` and a
    `Blob` body of 3 bytes; fake answers `{ok: true, status: 200, json: () => ({blob: B})}` →
    `uploadBlob` resolves `{blob: B}`.
  - fake answers status 401 → `{error: …, status: 401}`.
  - an upload event with an unknown `id` → `{status: 401}` and no fetch call.
  - `injectPageHook` test still runs the serialized hook (self-contained).
- [ ] **Step 2:** `node --test tests/unit/mdPageHook.test.mjs` → new tests FAIL.
- [ ] **Step 3: Implement.** `pending[id]` becomes `{settle, restart, auth, base}`.
- [ ] **Step 4:** all unit tests → PASS; eslint/prettier. Leave uncommitted.

### Task 5: Build the card at send

**Files:**
- Modify: `src/markdownLinks/rewrite.js`, `src/main.js` (bridge handler at ~71)
- Test: `tests/unit/mdRewrite.test.mjs` (fixture `applyWrites-thumb-thread.json`)

**Interfaces:**
- Consumes: `buildCard`, `embedHasMedia`, `withCardEmbed`, `CARD_MESSAGES`, `linkDomain`,
  `CARD_WAIT_MS` (Task 3); `ctx` (Task 4); `prepareThumb` (Task 3).
- Produces: `rewriteApplyWrites(body, typedPerPost, {buildCard}?: {buildCard?: (url: string)
  => Promise<{external} | {error}>})`. First pass over post creates: for each post `k` whose
  `typedPerPost[k]` has a `card` link, `embedHasMedia(write.value.embed)` →
  `{error: CARD_MESSAGES.media}` before anything is fetched; then all `buildCard(url)` calls
  start in parallel. Main loop as today; after `rewritePostRecord`, a card post's record gets
  `embed: withCardEmbed(record.embed, external)` (or returns its `{error}`) **before** its CID
  is computed. A card post with no `buildCard` option → `{error:
  CARD_MESSAGES.failed(domain)}`.
- `main.js` handler: `async (body, ctx) => rewriteApplyWrites(body, typedLinksPerPost(),
  {buildCard: (url) => { ctx.extend(CARD_WAIT_MS); return buildCard(url, {fetch: (...a) =>
  window.fetch(...a), prepareThumb, uploadBlob: ctx.uploadBlob}); }})`.

- [ ] **Step 1: Failing tests** with a fake `buildCard` returning
  `{external: {uri: U, title: 'T', description: 'D', thumb: BLOB}}`:
  - thumb fixture, post 1 text changed to `'![docs](github.com/bluesky-soci...) thumb thread
    test'` (facet shifted by one byte; post 2's `reply.root.cid`/`parent.cid` set to
    `await recordCid(` that modified post 1 `)` so the existing ref check passes), typed `[[{text:'docs', url:
    'https://github.com/bluesky-social/atproto', card: true}], []]` → post 1 `embed` deep-equals
    `{$type: 'app.bsky.embed.external', external: {uri: …, title: 'T', description: 'D',
    thumb: BLOB}}`, text `'docs thumb thread test'`, and post 2 `reply.root.cid` and
    `reply.parent.cid` equal `await recordCid(out.writes[0].value)`.
  - a quote: embed `app.bsky.embed.record` → output `recordWithMedia` keeping the record.
  - a post with `app.bsky.embed.images` and a card link → `{error: CARD_MESSAGES.media}` and
    `buildCard` never called; same for a Tenor external.
  - fake `buildCard` returns `{error: 'E'}` → `{error: 'E'}`.
  - same URL marked in posts 1 and 2 of a thread → both get the card.
  - a body with no marker → identical string and `buildCard` never called.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement**, then wire `main.js`.
- [ ] **Step 4:** all unit tests → PASS; eslint/prettier; `npm run build`. Leave uncommitted.

### Task 6: Composer — card line, card problems, click to choose

**Files:**
- Modify: `src/markdownLinks/composer.js`, `src/markdownLinks/backupPost.js` (export
  `editorHasMedia`), `src/main.js` (pass `hasMedia`), `src/assets/css/style.css`
- Test: `tests/unit/mdEditorText.test.mjs`, `tests/unit/mdBackupPost.test.mjs`

**Interfaces:**
- Consumes: `cardProblems`, `REASONS` (Task 2); `linkDomain` (Task 3).
- Produces:
  - `startMarkdownComposer({config, getTypedLinks, backup, hasMedia})`,
    `hasMedia?: (editor: Element) => boolean` (passed from `main.js` to avoid an import
    cycle); `typedLinksPerPost()` now includes `card`.
  - `editorHasMedia(editor: Element): boolean` in `backupPost.js` — `hasMediaFrom` over the
    post container (highest ancestor of `editor` holding exactly one `.ProseMirror`, per Task 1
    Step 3), ignoring elements inside `[aria-label^='Post by']`.
  - `cardToggleEdits(links, n): {index: number, remove: boolean}[]` (pure) — link `n` is a
    card → remove its `!`; else insert `!` at its `[` and remove every other card link's `!`;
    sorted by `index` descending so earlier indexes stay valid.
  - `textPosition(editorEl, index): {node, offset} | null` (pure, same node fields as
    `editorText`) — the text node and offset for UTF-16 `index` of `editorText(editorEl)`.
- Behavior: the strip gets a `.bsky-nav-md-card` line `Card: <linkDomain(url)>` when exactly
  one card link; card problems (from `cardProblems(links, {hasMedia: hasMedia?.(editor)})`)
  replace it, styled like `.bsky-nav-md-reason`, and count as problems in `blockSend`
  (`MESSAGES.problems`). `update` re-renders when text **or** media state changed. Each
  `.bsky-nav-md-link` is `role=button`, `tabindex=0`, `title` `Use this link for the card`
  (or `Stop using this link for the card` on the card link; the URL stays in the `title`
  after a newline); click or Enter/Space applies `cardToggleEdits` through the editor with the
  method Task 1 Step 2 proved (`execCommand('insertText'/'delete')` on a DOM selection from
  `textPosition`), then refocuses nothing else. The card link's text gets class
  `bsky-nav-md-card-link`. Theme tokens only.

- [ ] **Step 1: Failing tests:**
  - `cardToggleEdits` on links of `'[a](https://a.com) ![b](https://b.com)'`: `n = 0` →
    `[{index: 19, remove: true}, {index: 0, remove: false}]`; `n = 1` → `[{index: 19,
    remove: true}]`.
  - `textPosition` on `el('div', [el('p', [text('🎉 hi')]), el('p', [text('x '), el('span',
    [text('[a](https://a.com)')])])])` at the index of `[` (`'🎉 hi\nx '.length`) → the span's
    text node, offset 0; at index 2 (just after the emoji) → the first text node, offset 2;
    past the end → null.
  - `editorHasMedia` with a fake post container holding `img[src^=blob:]` → true; the same
    image inside a `[aria-label^='Post by']` element → false (use the fake-element helpers
    already in `mdBackupPost.test.mjs`).
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement** and add CSS for `.bsky-nav-md-card`, `.bsky-nav-md-card-link`,
  focus ring on `.bsky-nav-md-link`.
- [ ] **Step 4:** all unit tests → PASS; eslint/prettier; `npm run build`. Leave uncommitted.

### Task 7: Backup path cards

**Files:**
- Modify: `src/api.js`, `src/markdownLinks/backupPost.js` (`post`)
- Test: `tests/unit/mdBackupPost.test.mjs`

**Interfaces:**
- Consumes: `buildCard`, `withCardEmbed` (Task 3), `prepareThumb`, `dataUriToBytes` (Task 3).
- Produces: `BlueskyAPI.uploadBlob(bytes: Uint8Array, mime: string): Promise<object>` —
  `checkRateLimit()`, `this.agent.uploadBlob(bytes, {encoding: mime})`, returns `data.blob`,
  errors through `handleApiError`. In `post()`, when the parsed links include a card link:
  `buildCard(url, {fetch: (...a) => window.fetch(...a), prepareThumb, uploadBlob: (d, m) =>
  api.uploadBlob(dataUriToBytes(d), m).then((blob) => ({blob}), (e) => ({error: String(e?.message
  || e), status: Number(e?.status) || 0}))})`; `{error}` → `notify(error, {error: true})`,
  return false before `createPost`; else `record.embed = withCardEmbed(record.embed,
  external)` before facet merging.

- [ ] **Step 1: Failing tests:** `buildBackupRecord` for `'see ![the docs](https://e.com/a)'`
  with parser links → text `'see the docs'`, link facet bytes 4..12, no `embed`;
  `withCardEmbed(buildBackupRecord({…quote}).embed, EXT)` → `recordWithMedia` with the quote
  record.
- [ ] **Step 2:** run → FAIL (if they already pass from Task 2, note it and continue).
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** all unit tests → PASS; eslint/prettier; `npm run build`. Leave uncommitted.

### Task 8: E2e and README

**Files:**
- Modify: `tests/e2e/markdown-links.spec.ts`, `README.md` (markdown links bullet ~63)

- [ ] **Step 1:** add a test to `markdown-links.spec.ts`; extend `WRITE_PATTERN` to
  `/com\.atproto\.repo\.(applyWrites|createRecord|uploadBlob)|app\.bsky\.draft\./` (aborts
  before typing). Type `[a](https://example.com) [b](https://example.org)`; click `b` in the
  preview → editor text contains `![b](https://example.org)` and the strip shows
  `Card: example.org`; click `a` → editor has `![a]` and not `![b]`; click `a` again → no `!`;
  click `a` once more, press Post → the captured aborted `applyWrites` body's post has text
  `'a b'` and `embed.external.uri === 'https://example.com'`. Close the composer in `finally`.
- [ ] **Step 2:** `npx tsc --noEmit -p tests/tsconfig.json` passes. Do not run Playwright.
- [ ] **Step 3:** README: add to the bullet that `![text](url)` (or clicking a link in the
  preview) picks which link gets the card.

**Controller live check after Task 8** (Firefox + Tampermonkey, `uploadBlob` and
`applyWrites` aborted, inspected): a GitHub marker yields an `uploadBlob` request with a JPEG
≤ 1,000,000 bytes and the right headers; with `uploadBlob` faked to answer a blob, the
`applyWrites` card uses it; a PDF link shows the unreadable message; a quote gets
`recordWithMedia`; a 2-post thread with a marker in post 1 has consistent CIDs; preview in
Light, Dim, Dark; the account's latest post is unchanged before and after.

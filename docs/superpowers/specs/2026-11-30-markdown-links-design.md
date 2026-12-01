# Markdown links in posts — design

Date: 2026-11-30
Status: approved

## Intent

The owner wants links with custom text in their posts ("see [the docs](https://…)" showing
"the docs" as the link). Bluesky supports this through link facets, but bsky.app's composer
cannot create them. The script should let the owner write `[text](url)` in bsky.app's own
composer, show a live preview, catch broken markup before posting, and turn the markup into a
real link when the post is sent.

## Goals

- `[text](url)` in the native composer is posted as `text`, with a link facet to `url` over
  exactly that text. The markup characters are not posted.
- A live preview under the composer shows the post as it will look, links marked.
- Broken markup is flagged in the preview, and posting is **blocked** until it is fixed
  (owner's choice).
- Works for new posts, replies, quotes and multi-post threads.

## Non-goals

- Other markdown (bold, italics, headings, lists, images).
- A separate composer (approach B, not chosen).
- Changing how links are displayed when reading posts.

## Anti-goals

- A post going out half-converted, or with facets on the wrong characters (byte offsets
  wrong). A post cannot be edited after it is sent, so a wrong rewrite is worse than none.
- Breaking any existing behavior of the script, or bsky.app's composer for posts that have
  no markup.
- Silently swallowing a post: if the script cannot rewrite a post that has markup, the owner
  must see why and the post must not be sent.

## Approaches considered

- **A. Markup in bsky.app's composer, rewritten when sent.** Keeps images, mentions,
  replies, quotes, threads and drafts. Risk: depends on catching bsky.app's send request.
  **Chosen**, with a live preview and broken-markup blocking added by the owner, and with
  two fallback layers for setups where catching the send does not work.
- **Post raw markup, then fix the post afterward.** Rejected: an edited record may not
  update for people who already loaded it, likes and replies point at the old version, and
  raw markup would go out first.
- **B. The script's own composer posting through the app-password login.** Robust and exact,
  but loses images, mention autocomplete and easy replies/quotes unless rebuilt. Not chosen.
- **Inserting facets inside bsky.app's editor.** Rejected: bsky.app rebuilds facets from the
  plain text when sending, so anything inserted there is discarded.

## What was found live (2026-11-30, bsky.app, not posted)

- Every new post, reply and thread is one `POST` to `com.atproto.repo.applyWrites` on the
  user's PDS, sent with `fetch` (first argument a `URL` object, body a JSON string). A thread
  is one call with several creates; record keys are generated in the browser. No service
  worker; no automatic retry. On failure the composer stays open with its text.
- bsky.app keeps its own reference to `fetch` from early load. Wrapping `window.fetch` after
  load misses the send; wrapping it before bsky.app's code runs sees it. The built userscript
  has no `@run-at`, so it currently runs too late for this.
- By the time it is sent, the text has been changed: the URL inside the markup is replaced by
  bsky.app's shortened display form (for example `example.com/a/very/...`, and the scheme is
  dropped even for short URLs), and bsky.app adds its own `#link` facet holding the full URL
  over that shortened text.
- bsky.app automatically attaches a link card (`embed: app.bsky.embed.external`) for the URL.
  It appears in the composer and can be removed there.
- The character counter counts URLs in shortened form, so long markup URLs do not hit the
  300-character limit.
- Composer DOM: dialog `[role=dialog]` containing `[data-testid=composePostView]`; editor
  `.ProseMirror` (one per post in a thread); post button `[data-testid=composerPublishBtn]`;
  Cmd/Ctrl+Enter also submits. `innerText` keeps line breaks; `textContent` loses them.
- In a thread, each later post's `reply` refers to the earlier post's CID, which the browser
  computes from the record. Changing an earlier record's text changes its CID.
- "Save draft" stores the raw markup text via `app.bsky.draft.createDraft` (fine: the owner
  can reopen and keep editing).

Full notes: the recon file from this session (not committed); the facts above are the ones
that bind the design.

## Design

- **Syntax:** `[text](url)` where `url` starts with `http://` or `https://`. Balanced
  parentheses inside the URL are allowed (Wikipedia style). Link text is plain (no nested
  brackets). A `[text]` not followed by `(` is ordinary text and left alone.
- **Broken markup** (blocks posting): `[text](` with no closing `)`; empty link text
  `[](url)`; a URL without `http(s)://`; a URL with spaces; `[text] (http…)` with a space
  before the parenthesis, flagged only when an `http(s)://` URL follows inside the
  parentheses, so ordinary writing like "[sic] (see below)" still posts. My call on the exact
  list beyond the owner's examples; the rule is "anything that looks like an attempt at a
  link but would not convert". Plain brackets not followed by `(` are never flagged.
- **Live preview:** a strip inserted below each editor whose text contains markup (hidden
  otherwise). It shows the text as it will be posted, link text underlined with the target
  domain shown next to or on hover, and any problem flagged in place with a short reason
  (for example `missing ")"`). Updates as the owner types. Styled with the script's theme
  tokens, so it fits Light, Dim and Dark.
- **Blocking:** while any editor in the composer has broken markup, clicking Post or pressing
  Cmd/Ctrl+Enter does nothing except draw attention to the problem in the preview (my call:
  intercept the click and key in capture phase rather than disabling bsky.app's button, so
  bsky.app's own disabled state is left alone).
- **Rewrite on send:** a small hook installed at page start wraps `fetch`. For
  `com.atproto.repo.applyWrites` requests whose creates are `app.bsky.feed.post` records
  containing markup, it rewrites each record: finds each `[text](…)` whose parenthesized
  part is covered by one of bsky.app's link facets, removes the markup, and puts a link facet
  over `text`. **The link target is the URL exactly as typed in the markup** (my call),
  taken from the composer's editors, not bsky.app's facet: bsky.app's own link detector can
  trim a trailing `)` or punctuation, and the owner's typed URL is the truth. The record's
  links are matched to the editor's links in order, per post; if the counts or link text do
  not line up, the post is not sent (see Failure). All other facets (mentions, tags, other links) have their
  byte offsets shifted to match. All other fields pass through untouched. Requests with no
  markup pass through byte-for-byte.
- **Threads:** after rewriting a post, recompute its CID and update the `reply.parent` (and
  `reply.root` when it is the root) of the posts that point at it. If recomputing CIDs is not
  practical in the userscript, the fallback (my call) is: markup is only allowed in the last
  post of a thread, and markup in earlier posts is shown as a blocking problem with a message
  saying why.
- **Failure:** if the hook (or the backup) finds markup it cannot handle safely, it does not
  send the post; the hook returns an error to bsky.app (which keeps the composer open with the text) and shows a
  toast explaining what went wrong. Never send the raw markup by accident.
- **Setting:** "Markdown links in posts" checkbox, default **on** (my call: it does nothing
  unless markup is typed). Turning it off removes the preview, blocking and rewriting without
  a reload. The page-start hook may stay installed but passes everything through when off.
- **Sending, in three layers** (owner's choice: all three, so it works for other users'
  browsers and script managers, not only the owner's):
  1. **Page hook (main path).** At page start (`@run-at document-start`) the script adds a
     small inline `<script>` element to the page; that code wraps `fetch` in the page's own
     context, so it behaves the same in every browser and does not depend on the manager's
     sandbox (`unsafeWindow`, `exportFunction`). bsky.app sends no Content-Security-Policy
     (checked 2026-11-30), so inline scripts are allowed. The hook reports to the userscript
     that it is installed and whether it ran before bsky.app's code. The exact typed URLs
     reach the hook from the userscript through the page (event or DOM attribute; builder's
     choice).
  2. **Backup: the script posts it itself.** Used when the hook is missing or ran too late on
     this page load, the post has markup, and an app password is set in Settings. On Post,
     the script builds the record (text, link facets, plus mention and tag facets via the
     `@atproto/api` rich-text detection it already bundles, reply refs for replies, the
     quote embed for quotes, language) from the composer and the post it was opened from,
     creates it through the existing app-password login (`src/api.js`), closes the composer
     and shows a toast. Text posts, replies and quotes only.
  3. **Last resort: block.** When neither of the above can be used (no app password; images,
     video, GIFs or a thread when the hook is not working), posting is blocked with a
     message saying why and suggesting a reload (or setting an app password). Posts without
     markup are never affected.
- **Start-up:** only the page hook runs at page start. The rest of the script keeps starting
  as it does today (my call: defer the existing start-up until the page is ready, so nothing
  else changes behavior).
- **Link card:** left to bsky.app (my call). It will usually attach a card for the URL; the
  owner removes it in the composer if unwanted.

## Constraints

- **Must work across browsers and script managers** (owner's requirement for other users).
  The owner uses Firefox with Tampermonkey, as does the repo's e2e setup, so that is the
  first setup proved; layers 2 and 3 cover setups where the page hook cannot run early
  enough (likely Safari's Userscripts app and Greasemonkey 4; not verified). The "wrap fetch
  early" finding was made in a plain browser, so the first build step proves the page hook
  sees bsky.app's send under Tampermonkey in Firefox. If bsky.app later adds a CSP that
  blocks inline scripts, layer 1 must detect that it did not install, and layers 2 and 3
  take over.
- Facet offsets are UTF-8 byte offsets, start inclusive, end exclusive. Facets must not
  overlap.
- US English in all copy.
- Owner rules: no commits or pushes without being asked; Playwright e2e runs only in CI.

## Left to the builder

- The parser as a pure, unit-tested module: markup detection, broken-markup reasons, and the
  record rewrite (text plus facets, with byte offsets), including emoji and other multi-byte
  text before, inside and after links, multiple links, links next to mentions and tags, and
  URLs with parentheses.
- Matching bsky.app's shortened URL text back to the markup in the sent record (via its link
  facets).
- Whether CID recomputation is feasible in the userscript, and choosing the thread fallback
  if not.
- How to get the hook to run at page start without changing the rest of the script's timing,
  and how it detects that it ran too late.
- For the backup: how to find the reply or quote target from the composer (the composer
  shows the post being replied to or quoted) and how to close the composer afterward.
- Unit tests for building the backup's record; e2e only for preview, blocking and the hook,
  with every write request aborted.
- How the preview finds and follows each editor in the composer (including threads with
  several editors, and the composer opening and closing).
- E2e coverage for at least preview and blocking (sending must never post from tests; abort
  the write request).

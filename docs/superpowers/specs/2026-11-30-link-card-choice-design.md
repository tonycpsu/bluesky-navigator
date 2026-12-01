# Choosing the link card — design

Date: 2026-11-30
Status: approved
Extends: [Markdown links in posts](2026-11-30-markdown-links-design.md)

## Intent

When a post has several links, the owner usually wants the preview card for a link other
than the first one. bsky.app gives the card to the first link it notices and has no way to
pick another. The owner wants to mark which `[text](url)` link gets the card.

## Goals

- `![text](url)` posts exactly like `[text](url)` (link text `text`, link to `url`, no
  markup posted, the `!` removed too), and the post's card is built for `url`.
- The preview strip says which card will go out ("Card: example.com").
- Clicking a link in the preview strip makes it the card link (inserts the `!` before it in
  the composer text, and removes any other `!` marker in that post).
- Works for each post of a thread independently, for replies, and for quotes.

## Non-goals

- A card for a plain (non-markdown) URL: the marker only exists on markdown links. To give
  a plain URL the card, write it as `![url](url)` or similar.
- Changing what bsky.app's composer shows: its own card stays visible until the post is sent.
- Editing the card's title, description or image.

## Anti-goals

- A post going out with a card for the wrong link, or a card whose title/image belong to a
  different URL.
- Any change for posts without a `!` marker (bsky.app's card, or none, goes out as today,
  still subject to the broken-card check already built).
- A marker silently ignored: if the chosen card can't be built, the post is not sent.

## What the checks found (2026-11-30, live, nothing posted)

- bsky.app picks the card for the first link it notices: typed links only after a space
  follows them; pasted links at once, first in text order. Removing a card with its X does
  not move it to the next typed link. No chooser exists; only "Remove attachment".
- An attached image or video hides the card (a post has one embed; a quote can carry media
  via `app.bsky.embed.recordWithMedia`).
- bsky.app fetches card metadata from its link-preview service (cardyb, a GET) while
  composing, and uploads the thumbnail with `com.atproto.repo.uploadBlob` only when Post is
  pressed, before `applyWrites`.
- The page hook already sees bsky.app's authenticated `applyWrites` request.
- Notes: the card-choice recon file from this session (not committed).

## Approaches considered

- **A. Text marker `![text](url)`, card built by the script at send time, click-to-insert in
  the preview. Chosen by the owner.** The choice lives in the text, so it survives drafts
  and reopening the composer, and it is visible.
- **B. Click to choose in the preview only, nothing in the text.** More discoverable, but the
  choice is invisible and lost on drafts or reopening. Not chosen.
- **C. Drive bsky.app's composer** (remove its card, make it pick up the chosen link). Shows
  the true card, but relies on bsky.app's quirky internal detection. Not chosen.

## Design

- **Syntax:** `!` immediately before `[text](url)`. Parsed with the existing parser; the `!`
  is part of the markup and is removed. A `!` separated by a space is ordinary text.
- **Broken markup (blocks posting, shown in the preview like other problems):**
  - more than one `!` marker in one post: "only one link per post can have the card";
  - a `!` marker in a post that also has images, video or a GIF attached:
    "a post with images or video can't have a link card" (my call: block rather than drop
    the marker silently, per the anti-goals). If the attachment can't be seen from the
    composer reliably, the same check runs on the sent record and blocks there.
- **Preview strip:** a line "Card: <domain>" when a marker is present. When there is none,
  nothing new is shown (my call: the strip can't reliably know bsky.app's card). Each link in
  the preview is clickable to make it the card link; clicking the current card link removes
  its marker. The click edits the composer's text through the editor so bsky.app's own state
  (character count, drafts) stays in sync.
- **At send (page hook path):** for each post with a marker, the script:
  1. fetches title, description and image URL for the marked link from bsky.app's link-preview
     service, as bsky.app does;
  2. if there is an image, downloads it and uploads it with `com.atproto.repo.uploadBlob` to
     the same server, with the same authorization as bsky.app's `applyWrites` request;
  3. replaces the record's card: `app.bsky.embed.external` with the marked link's `uri`,
     title, description and `thumb`; for a quote, `app.bsky.embed.recordWithMedia` with the
     quoted record kept and the card as `media`. bsky.app's card, if any, is discarded (its
     already-uploaded thumbnail is left unused, which is harmless).
  4. Thread CIDs are recomputed as today (the existing rewrite already recomputes from the
     final record).
  - A link the preview service can't read (it answers with an error or an empty result, e.g.
    PDFs or sites that block it): block the send (owner's choice), with a message naming the
    link's domain and saying its preview couldn't be loaded; remove the `!` to post without
    choosing the card. Metadata that has a description or image but no title uses the URL
    as the title (my call).
  - Image fetch or upload fails: post the card without an image (my call: the link and text
    are right, only the picture is missing).
  - The preview service can't be reached at all (network failure or a server error status),
    or the upload is rejected for authorization: block the send with a message saying the
    card couldn't be built and to try again or remove the `!`.
- **GIFs in the sent record:** bsky.app posts a GIF as an `app.bsky.embed.external` embed
  with a Tenor URI (`media.tenor.com`), which looks like a card. Such an embed counts as an
  attached GIF, so a marker blocks the send instead of replacing the GIF (my call).
- **Backup path** (hook not working, app password set): same steps, using the app-password
  login for the upload (my call: otherwise a marker would block every backup post).
- **Timing:** the hook currently waits 3 s for the userscript's answer before refusing a post
  with markup. Building a card needs network calls, so the wait must cover them (builder
  picks the limit; refusal on timeout stays).
- **Setting:** covered by the existing "Markdown links in posts" setting; no new setting.

## Constraints

- Everything in the parent design's Constraints still holds (facets in UTF-8 byte offsets,
  works across script managers, US English, no commits/pushes without being asked, e2e only
  in CI).
- Live checks must not write to the account: abort or fake `uploadBlob` and `applyWrites`.

## Left to the builder

- The exact link-preview service request and response shape (confirm from bsky.app's bundle
  or a live GET), and the image size/format limits bsky.app applies before upload (resize or
  recompress if bsky.app does).
- How the upload gets bsky.app's authorization: from the intercepted `applyWrites` request in
  the page, or another route that works in every script manager.
- Whether card building runs in the page hook or the userscript side of the bridge.
- How to detect attached images/video/GIFs in the composer.
- How the click in the preview inserts and removes `!` in the editor.
- Unit tests for parsing the marker, its problems, and building the card embed (plain and
  quote); e2e for the preview line and click, with every write aborted.

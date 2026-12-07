# Full-thread screenshots

Status: approved approach and keys (2026-12-06); short design.

## Why

The owner shares threads as images. Today `c` / `C` copy only the selected post, so a
multi-post thread has to be captured post by post. Only the author's own chain of posts
(self-replies) matters; other people's replies are out.

## Goals

- One image of the author's whole thread, copied to the clipboard.
- Works wherever `c` / `C` do: the feed and other post lists, thread view (`/post/` pages) and reader view (`V`).
- Both the regular (`c`) and clean (`C`) variants.

## Non-goals

- Other people's replies, parents of the root, nested conversation.
- Text or markdown export.
- Matching Bluesky's own page look pixel for pixel.

## Anti-goals

- Missing posts because Bluesky hasn't rendered them (long, virtualized threads).
- Visible scrolling or page jumps while capturing.

## Approaches

- **A. Render a reader-view layout and capture it (chosen).** Build the author's chain
  from API data the way reader view does, in one container, and capture it. Works in both
  views, immune to virtualization, reuses the screenshot pipeline. Cost: the image looks
  like reader view, not Bluesky's page.
- **B. Stitch Bluesky's own post elements.** Native look, but slow, scrolls the page,
  fragile against bsky.app DOM changes, and reader view needs A anyway. Rejected.

## Design

- **Keys:**
  - Alt+`c` / Alt+`C` (regular / clean) capture the whole thread of the selected post's author
    (from the first post of their self-reply chain; just the post if it isn't in a thread), wherever
    `c` / `C` work: the feed, other post lists, thread view and reader view. Match on `event.code === 'KeyC'` so macOS Option+c (which types
    `ç`) works.
  - `c` / `C` capture a single post. Thread view: the selected post (unchanged). Reader view
    has no focused post, so it captures the `.reader-mode-post` nearest the top of the
    modal's scroll area (the first whose middle is at or below the top edge), with the same
    capture frame (600px, padding, background); clean hides the numbering.
- **Content:** the posts `api.unrollThread` returns for the thread's root author, in order,
  rendered with the same templates as reader view (`buildReaderContent`), including images,
  link cards and quoted posts as reader view shows them.
- **Capture:** reuse `captureScreenshot`'s pipeline (image inlining via
  `GM_xmlhttpRequest`, theme background, `pixelRatio: 2`, clipboard write, toasts). In
  reader view capture its `.reader-mode-thread` container directly. In thread view render
  the same content into an off-screen container, capture, then remove it.
- **Clean:** same rules as the single-post clean capture (no script highlights, badges,
  numbering, selection styling).
- **Feedback:** a "Capturing thread…" toast while it fetches and renders; the existing
  success/failure toasts after.
- **Docs:** list `c`, `C`, and the new thread keys in README and the shortcut overlay
  (`C` isn't documented today).

## Columns for long threads (approved 2026-12-06)

Very tall single-column images get downscaled (browser canvas limits, and apps shrink
tall pastes), so long threads wrap into columns:
- Column count chosen automatically so the image is roughly square; short threads stay
  one column; at most 4 columns of 600px each.
- Reading order down each column, then across; a post never splits across columns;
  column heights balanced.
- The "Thread by…" header spans all columns.
- If the result still exceeds the browser's canvas limit, lower the pixel ratio just
  enough to fit instead of failing.
- Still one image to the clipboard (multiple images were rejected: the clipboard holds
  one).

## My calls (left to the builder unless the owner objects)

- One image, never split into several files; column width 600px.
- Post numbering (1/n) only in the regular capture, hidden in clean.
- If the thread has a single post, the full-thread keys capture just that post.

## Testing

Fake-backed Playwright tests: in thread view and reader view, a self-thread of 3 posts
with a reply from someone else produces a clipboard image whose source container holds the
3 author posts in order and not the other reply; clean mode drops script highlights; the
selected-post `c` in thread view is unchanged.

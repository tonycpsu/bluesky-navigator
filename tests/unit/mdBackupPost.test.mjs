import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BACKUP_MESSAGES,
  accountCheck,
  backupAvailable,
  bskyAccountDid,
  buildBackupRecord,
  claimMessage,
  composerKindFrom,
  embedsPostFrom,
  failureMessage,
  interactionIsDefault,
  createTargetTracker,
  composerHasMedia,
  editorHasMedia,
  hasMediaFrom,
  mergeDetectedFacets,
  postLanguages,
  postRefForItem,
  sendBackupRecord,
} from '../../src/markdownLinks/backupPost.js';
import { parseMarkdownLinks } from '../../src/markdownLinks/parse.js';
import { withCardEmbed } from '../../src/markdownLinks/card.js';

const LINK = 'app.bsky.richtext.facet#link';
const MENTION = 'app.bsky.richtext.facet#mention';
const TAG = 'app.bsky.richtext.facet#tag';
const NOW = '2026-11-30T12:00:00.000Z';

function build(text, extra = {}) {
  return buildBackupRecord({
    text,
    links: parseMarkdownLinks(text).links,
    langs: ['en'],
    now: NOW,
    ...extra,
  });
}

test('buildBackupRecord strips markup and puts a link facet over the link text', () => {
  const record = build('see [the docs](https://e.com/a)');
  assert.deepEqual(record, {
    $type: 'app.bsky.feed.post',
    text: 'see the docs',
    facets: [
      {
        index: { byteStart: 4, byteEnd: 12 },
        features: [{ $type: LINK, uri: 'https://e.com/a' }],
      },
    ],
    langs: ['en'],
    createdAt: NOW,
  });
});

test('buildBackupRecord uses UTF-8 byte offsets and handles several links', () => {
  const record = build('héllo [a](https://a.com) and [😀 b](https://b.com)!');
  assert.equal(record.text, 'héllo a and 😀 b!');
  assert.deepEqual(
    record.facets.map((f) => [f.index.byteStart, f.index.byteEnd, f.features[0].uri]),
    [
      [7, 8, 'https://a.com'],
      [13, 19, 'https://b.com'],
    ]
  );
});

test('buildBackupRecord adds reply refs', () => {
  const root = { uri: 'at://did:plc:a/app.bsky.feed.post/1', cid: 'bafyroot' };
  const parent = { uri: 'at://did:plc:b/app.bsky.feed.post/2', cid: 'bafyparent' };
  const record = build('[x](https://x.com)', { reply: { root, parent } });
  assert.deepEqual(record.reply, { root, parent });
  assert.equal(record.embed, undefined);
});

test('buildBackupRecord adds a quote embed', () => {
  const quote = { uri: 'at://did:plc:a/app.bsky.feed.post/1', cid: 'bafyquote' };
  const record = build('[x](https://x.com)', { quote });
  assert.deepEqual(record.embed, { $type: 'app.bsky.embed.record', record: quote });
  assert.equal(record.reply, undefined);
});

test('buildBackupRecord trims trailing whitespace and omits empty langs', () => {
  const record = buildBackupRecord({
    text: '[x](https://x.com)  \n',
    links: parseMarkdownLinks('[x](https://x.com)  \n').links,
    langs: [],
    now: NOW,
  });
  assert.equal(record.text, 'x');
  assert.equal(record.langs, undefined);
});

test('mergeDetectedFacets keeps a mention and drops an overlapping detected link', () => {
  // "hi @alice.test see bsky.app now": the typed link covers "see bsky.app".
  const record = {
    $type: 'app.bsky.feed.post',
    text: 'hi @alice.test see bsky.app now #tag',
    facets: [
      { index: { byteStart: 15, byteEnd: 27 }, features: [{ $type: LINK, uri: 'https://x.com' }] },
    ],
  };
  const detected = [
    { index: { byteStart: 3, byteEnd: 14 }, features: [{ $type: MENTION, did: 'did:plc:alice' }] },
    { index: { byteStart: 19, byteEnd: 27 }, features: [{ $type: LINK, uri: 'https://bsky.app' }] },
    { index: { byteStart: 32, byteEnd: 36 }, features: [{ $type: TAG, tag: 'tag' }] },
  ];
  const merged = mergeDetectedFacets(record, detected);
  assert.deepEqual(
    merged.facets.map((f) => f.features[0].$type),
    [MENTION, LINK, TAG]
  );
  assert.equal(merged.facets[1].features[0].uri, 'https://x.com');
  assert.equal(record.facets.length, 1, 'input record is not changed');
});

test('mergeDetectedFacets keeps a bare URL outside the typed links and drops an overlapping mention', () => {
  const record = {
    text: '@bob.test https://plain.com',
    facets: [
      { index: { byteStart: 0, byteEnd: 9 }, features: [{ $type: LINK, uri: 'https://x.com' }] },
    ],
  };
  const detected = [
    { index: { byteStart: 0, byteEnd: 9 }, features: [{ $type: MENTION, did: 'did:plc:bob' }] },
    {
      index: { byteStart: 10, byteEnd: 27 },
      features: [{ $type: LINK, uri: 'https://plain.com' }],
    },
  ];
  const merged = mergeDetectedFacets(record, detected);
  assert.deepEqual(
    merged.facets.map((f) => f.features[0].uri),
    ['https://x.com', 'https://plain.com']
  );
});

test('mergeDetectedFacets with nothing detected returns the record unchanged', () => {
  const record = { text: 'x', facets: [] };
  assert.deepEqual(mergeDetectedFacets(record, undefined), record);
});

test('backupAvailable needs the default interaction settings', () => {
  const ok = {
    hasApi: true,
    editorCount: 1,
    hasMedia: false,
    kind: 'post',
    target: null,
    account: 'ok',
    interactionDefault: true,
  };
  assert.equal(backupAvailable(ok), true);
  assert.equal(backupAvailable({ ...ok, interactionDefault: false }), false);
  assert.equal(backupAvailable({ ...ok, interactionDefault: undefined }), false);
});

test('interactionIsDefault reads the composer interaction control', () => {
  // The label and text seen live in the default state.
  const live = ['Anyone can interact', 'Anyone can interact'];
  assert.equal(interactionIsDefault({ kind: 'post', gateLabels: live }), true);
  assert.equal(
    interactionIsDefault({ kind: 'quote', gateLabels: ['', ' Anyone  can interact '] }),
    true
  );
  assert.equal(
    interactionIsDefault({ kind: 'post', gateLabels: ['Everybody can interact', ''] }),
    true
  );
  // Any other state (or wording) is not the default.
  for (const label of ['Interaction limited', 'Followers can reply', 'Quotes disabled', '']) {
    assert.equal(interactionIsDefault({ kind: 'post', gateLabels: [label, label] }), false);
  }
  // No control: a reply composer has none; elsewhere it is unknown.
  assert.equal(interactionIsDefault({ kind: 'reply', gateLabels: null }), true);
  assert.equal(interactionIsDefault({ kind: 'post', gateLabels: null }), false);
  assert.equal(interactionIsDefault({ kind: 'quote', gateLabels: null }), false);
});

test('backupAvailable needs an API, one editor and no media', () => {
  const ok = {
    hasApi: true,
    editorCount: 1,
    hasMedia: false,
    kind: 'post',
    target: null,
    account: 'ok',
    interactionDefault: true,
  };
  assert.equal(backupAvailable(ok), true);
  assert.equal(backupAvailable({ ...ok, hasApi: false }), false);
  assert.equal(backupAvailable({ ...ok, editorCount: 2 }), false);
  assert.equal(backupAvailable({ ...ok, editorCount: 0 }), false);
  assert.equal(backupAvailable({ ...ok, hasMedia: true }), false);
  assert.equal(backupAvailable({ ...ok, account: 'mismatch' }), false);
  assert.equal(backupAvailable({ ...ok, account: 'unknown' }), false);
});

test('backupAvailable needs a recorded target matching a reply or quote composer', () => {
  const base = {
    hasApi: true,
    editorCount: 1,
    hasMedia: false,
    account: 'ok',
    interactionDefault: true,
  };
  const reply = { kind: 'reply', ref: { handle: 'a.test', rkey: '1' } };
  const quote = { kind: 'quote', ref: { handle: 'a.test', rkey: '1' } };
  assert.equal(backupAvailable({ ...base, kind: 'reply', target: reply }), true);
  assert.equal(backupAvailable({ ...base, kind: 'quote', target: quote }), true);
  assert.equal(backupAvailable({ ...base, kind: 'reply', target: null }), false);
  assert.equal(backupAvailable({ ...base, kind: 'quote', target: reply }), false);
  // A target with a plain-looking composer: unsure what this is, so no backup.
  assert.equal(backupAvailable({ ...base, kind: 'post', target: reply }), false);
});

test('composerKindFrom reads the publish button and quote labels', () => {
  assert.equal(composerKindFrom({ publishLabel: 'Publish post', labels: [] }), 'post');
  assert.equal(composerKindFrom({ publishLabel: 'Publish reply', labels: [] }), 'reply');
  assert.equal(composerKindFrom({ publishLabel: 'Reply', labels: [] }), 'reply');
  assert.equal(
    composerKindFrom({ publishLabel: 'Publish post', labels: ['Remove quote'] }),
    'quote'
  );
});

test('composerKindFrom treats a composer with an embedded post as a quote', () => {
  // Live: a quote composer's publish label is "Publish post" and no label mentions a quote.
  assert.equal(
    composerKindFrom({ publishLabel: 'Publish post Post', labels: [], embedsPost: true }),
    'quote'
  );
  // A reply composer shows the post it replies to, but stays a reply.
  assert.equal(
    composerKindFrom({ publishLabel: 'Publish reply Reply', labels: [], embedsPost: true }),
    'reply'
  );
});

test('embedsPostFrom spots an extra avatar or a feed-style post embed', () => {
  assert.equal(embedsPostFrom({ avatarCount: 1, editorCount: 1, postEmbedCount: 0 }), false);
  assert.equal(embedsPostFrom({ avatarCount: 0, editorCount: 1, postEmbedCount: 0 }), false);
  assert.equal(embedsPostFrom({ avatarCount: 2, editorCount: 1, postEmbedCount: 0 }), true);
  assert.equal(embedsPostFrom({ avatarCount: 1, editorCount: 1, postEmbedCount: 1 }), true);
  // A thread composer: one avatar per editor.
  assert.equal(embedsPostFrom({ avatarCount: 3, editorCount: 3, postEmbedCount: 0 }), false);
});

test('backupAvailable blocks a quote composer with no recorded quote target', () => {
  const base = {
    hasApi: true,
    editorCount: 1,
    hasMedia: false,
    account: 'ok',
    interactionDefault: true,
  };
  const kind = composerKindFrom({ publishLabel: 'Publish post', labels: [], embedsPost: true });
  assert.equal(backupAvailable({ ...base, kind, target: null }), false);
  const quote = { kind: 'quote', ref: { handle: 'a.test', rkey: '1' } };
  assert.equal(backupAvailable({ ...base, kind, target: quote }), true);
  // A quote target with an embed that was not seen: unsure, so no backup.
  assert.equal(backupAvailable({ ...base, kind: 'post', target: quote }), false);
});

test('failureMessage does not invite a retry once the post may have been sent', () => {
  const unconfirmed = "Couldn't confirm the post was sent. Check your profile before trying again.";
  assert.equal(BACKUP_MESSAGES.unconfirmed, unconfirmed);
  // Before the create request: nothing was sent.
  assert.equal(
    failureMessage({ error: new Error('Failed to fetch'), sent: false }),
    "Couldn't post: Failed to fetch"
  );
  // A definite rejection.
  const rejected = Object.assign(new Error('Record is invalid'), { status: 400 });
  assert.equal(failureMessage({ error: rejected, sent: true }), "Couldn't post: Record is invalid");
  const limited = Object.assign(new Error('Rate limited'), { status: 429 });
  assert.equal(failureMessage({ error: limited, sent: true }), "Couldn't post: Rate limited");
  // Network errors, timeouts, server errors and unknown errors.
  assert.equal(
    failureMessage({ error: new TypeError('Failed to fetch'), sent: true }),
    unconfirmed
  );
  const upstream = Object.assign(new Error('Upstream Failure'), { status: 502 });
  assert.equal(failureMessage({ error: upstream, sent: true }), unconfirmed);
  const unknown = Object.assign(new Error('Unknown'), { status: 1 });
  assert.equal(failureMessage({ error: unknown, sent: true }), unconfirmed);
  assert.equal(failureMessage({ error: 'weird', sent: true }), unconfirmed);
});

test('hasMediaFrom spots local images, GIFs, video and media controls', () => {
  const none = { imgSrcs: ['https://cdn.bsky.app/img/avatar/x.jpg'], videoCount: 0, labels: [] };
  assert.equal(hasMediaFrom(none), false);
  assert.equal(hasMediaFrom({ ...none, imgSrcs: ['blob:https://bsky.app/1'] }), true);
  assert.equal(hasMediaFrom({ ...none, imgSrcs: ['data:image/png;base64,AAA'] }), true);
  assert.equal(hasMediaFrom({ ...none, imgSrcs: ['https://t.gifs.bsky.app/x.webp'] }), true);
  assert.equal(
    hasMediaFrom({ ...none, imgSrcs: ['https://static.klipy.com/ii/abc/x.webp'] }),
    true
  );
  assert.equal(hasMediaFrom({ ...none, videoCount: 1 }), true);
  assert.equal(hasMediaFrom({ ...none, labels: ['Remove image'] }), true);
  assert.equal(hasMediaFrom({ ...none, labels: ['Remove quote'] }), false);
});

// Fake DOM for editorHasMedia: elements with parentElement, getAttribute, matches, closest and
// querySelectorAll over simple selectors (.class, tag, [attr], [attr=v], [attr^=v], [attr*=v],
// compounds such as a[role=link][href], lists).
function matchesSimple(node, s) {
  if (s.startsWith('.')) return (node.attrs.class || '').split(' ').includes(s.slice(1));
  const attr = /^\[([\w-]+)(?:([\^*]?=)['"]?([^'"\]]*)['"]?)?\]$/.exec(s);
  if (attr) {
    const value = node.attrs[attr[1]];
    if (value === undefined) return false;
    if (!attr[2]) return true;
    if (attr[2] === '=') return value === attr[3];
    return attr[2] === '^=' ? value.startsWith(attr[3]) : value.includes(attr[3]);
  }
  return node.tag === s;
}

function matchesOne(node, selector) {
  const parts = selector.trim().match(/^[\w-]+|\.[\w-]+|\[[^\]]*\]/g) || [];
  return parts.length > 0 && parts.every((part) => matchesSimple(node, part));
}

function fakeEl(tag, attrs = {}, children = []) {
  const node = {
    tag,
    attrs,
    children,
    parentElement: null,
    getAttribute: (name) => (name in attrs ? attrs[name] : null),
    matches: (selector) => selector.split(',').some((s) => matchesOne(node, s)),
    closest(selector) {
      for (let n = node; n; n = n.parentElement) if (n.matches(selector)) return n;
      return null;
    },
    querySelectorAll(selector) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children) {
          if (c.matches(selector)) out.push(c);
          walk(c);
        }
      };
      walk(node);
      return out;
    },
  };
  for (const c of children) c.parentElement = node;
  return node;
}

test("editorHasMedia looks for media in the editor's own post", () => {
  const editor = fakeEl('div', { class: 'ProseMirror' });
  const photo = fakeEl('img', { src: 'blob:https://bsky.app/1' });
  fakeEl('div', { 'data-testid': 'composePostView' }, [fakeEl('div', {}, [editor, photo])]);
  assert.equal(editorHasMedia(editor), true);
});

test('editorHasMedia ignores media inside an embedded post', () => {
  const editor = fakeEl('div', { class: 'ProseMirror' });
  const quoted = fakeEl('div', { 'aria-label': 'Post by alice.test' }, [
    fakeEl('img', { src: 'blob:https://bsky.app/1' }),
  ]);
  fakeEl('div', { 'data-testid': 'composePostView' }, [fakeEl('div', {}, [editor, quoted])]);
  assert.equal(editorHasMedia(editor), false);
});

test("editorHasMedia ignores another post's media in a thread", () => {
  const first = fakeEl('div', { class: 'ProseMirror' });
  const second = fakeEl('div', { class: 'ProseMirror' });
  fakeEl('div', { 'data-testid': 'composePostView' }, [
    fakeEl('div', {}, [first]),
    fakeEl('div', {}, [second, fakeEl('img', { src: 'blob:https://bsky.app/1' })]),
  ]);
  assert.equal(editorHasMedia(first), false);
  assert.equal(editorHasMedia(second), true);
});

// bsky.app's own link card in the composer: a data: thumbnail inside a[role=link], with a
// "Remove attachment" button beside it (live DOM, 2026-12-01).
function fakeLinkCard() {
  return fakeEl('div', {}, [
    fakeEl('a', { href: 'https://github.com', role: 'link', 'aria-label': 'GitHub' }, [
      fakeEl('div', { 'data-expoimage': 'true' }, [
        fakeEl('img', { src: 'data:image/jpeg;base64,AAA' }),
      ]),
    ]),
    fakeEl('button', { 'aria-label': 'Remove attachment' }),
  ]);
}

// The quoted post in a quote composer: no testid, role or label; it holds the quoted author's
// avatar, a timestamp and the media (live DOM, 2026-12-01).
function fakeQuotedPost(media) {
  return fakeEl('div', {}, [
    fakeEl('div', { 'data-testid': 'userAvatarImage' }, [
      fakeEl('img', { src: 'https://cdn.bsky.app/img/avatar_thumbnail/plain/x.jpg' }),
    ]),
    fakeEl('div', { 'data-tooltip': 'November 30, 2026 at 9:20 PM' }),
    fakeEl('div', {}, [media]),
  ]);
}

function fakeGifView() {
  return fakeEl('div', {}, [
    fakeEl('button', { 'aria-label': 'Pause GIF' }),
    fakeEl('video', { 'aria-label': 'A GIF', 'data-sentry-component': 'GifView' }, [
      fakeEl('source', { src: 'https://k.gifs.bsky.app/ii/abc/x.webm' }),
    ]),
  ]);
}

function fakePhotos() {
  return fakeEl('div', { 'data-testid': 'selectedPhotosView' }, [
    fakeEl('div', { 'data-testid': 'selectedPhotoImage' }, [
      fakeEl('img', { src: 'data:image/jpeg;base64,BBB' }),
    ]),
    fakeEl('button', { 'data-testid': 'removePhotoButton', 'aria-label': 'Remove image' }),
  ]);
}

// A composer: the author's avatar and the editor side by side, then the attachments.
function fakeComposer(attachments) {
  const editor = fakeEl('div', { class: 'ProseMirror' });
  const composer = fakeEl('div', { 'data-testid': 'composePostView' }, [
    fakeEl('div', {}, [
      fakeEl('div', {}, [
        fakeEl('div', { 'data-testid': 'userAvatarImage' }, [
          fakeEl('img', { src: 'https://cdn.bsky.app/img/avatar_thumbnail/plain/me.jpg' }),
        ]),
        fakeEl('div', {}, [editor]),
      ]),
      ...attachments.map((a) => fakeEl('div', {}, [a])),
    ]),
  ]);
  return { editor, composer };
}

test("editorHasMedia does not count bsky.app's link card thumbnail", () => {
  const { editor, composer } = fakeComposer([fakeLinkCard()]);
  assert.equal(editorHasMedia(editor), false);
  assert.equal(composerHasMedia(composer), false);
});

test("editorHasMedia ignores the quoted post's video and GIF in a quote composer", () => {
  const video = fakeEl('div', { 'aria-label': 'Embedded video player' }, [
    fakeEl('figure', {}, [fakeEl('video', { src: 'blob:https://bsky.app/v' })]),
  ]);
  for (const media of [video, fakeGifView()]) {
    const { editor, composer } = fakeComposer([fakeQuotedPost(media)]);
    assert.equal(editorHasMedia(editor), false);
    assert.equal(composerHasMedia(composer), false);
  }
});

test('editorHasMedia still counts an image attached beside a quoted post', () => {
  const { editor, composer } = fakeComposer([fakeQuotedPost(fakeGifView()), fakePhotos()]);
  assert.equal(editorHasMedia(editor), true);
  assert.equal(composerHasMedia(composer), true);
});

test('editorHasMedia counts an attached image and an attached GIF', () => {
  for (const media of [fakePhotos(), fakeGifView()]) {
    const { editor, composer } = fakeComposer([media]);
    assert.equal(editorHasMedia(editor), true);
    assert.equal(composerHasMedia(composer), true);
  }
});

test('hasMediaFrom spots GIFs from k.gifs.bsky.app', () => {
  const none = { imgSrcs: [], videoCount: 0, labels: [] };
  assert.equal(hasMediaFrom({ ...none, imgSrcs: ['https://k.gifs.bsky.app/ii/abc/x.webm'] }), true);
});

// Fake DOM for postRefForItem: a link is {href, timestamp, embed}; `embed` names the embed
// container it sits in (null for the item's own content).
function fakeItem(testid, links) {
  const item = {
    getAttribute: (name) => (name === 'data-testid' ? testid : null),
    querySelectorAll: () =>
      links.map((l) => ({
        getAttribute: (name) => (name === 'href' ? l.href : null),
        matches: () => Boolean(l.timestamp),
        closest: () => (l.embed ? embeds[l.embed] : null),
      })),
    contains: (el) => Object.values(embeds).includes(el),
  };
  const embeds = {};
  for (const l of links) if (l.embed) embeds[l.embed] = embeds[l.embed] || { name: l.embed };
  return item;
}

test('postRefForItem takes the item timestamp link', () => {
  const item = fakeItem('feedItem-by-alice.test', [
    { href: '/profile/bob.test/post/quoted', embed: 'quote' },
    { href: '/profile/alice.test/post/abc', timestamp: true },
  ]);
  assert.deepEqual(postRefForItem(item, '/'), { handle: 'alice.test', rkey: 'abc' });
});

test('postRefForItem ignores a quoted post by the same author', () => {
  // Feed item quoting its own author: the quote's link (even stamped) is inside the embed.
  const feed = fakeItem('feedItem-by-alice.test', [
    { href: '/profile/alice.test/post/quoted', timestamp: true, embed: 'quote' },
    { href: '/profile/alice.test/post/own', timestamp: true },
  ]);
  assert.deepEqual(postRefForItem(feed, '/'), { handle: 'alice.test', rkey: 'own' });

  // A thread's main post (no link to itself) quoting its own author: the page's post.
  const main = fakeItem('postThreadItem-by-alice.test', [
    { href: '/profile/alice.test/post/quoted', embed: 'quote' },
  ]);
  assert.deepEqual(postRefForItem(main, '/profile/alice.test/post/xyz'), {
    handle: 'alice.test',
    rkey: 'xyz',
  });
});

test('postRefForItem matches the live DOM for quotes and post pages', () => {
  // Feed item quoting another post: the quote embed is the item's only "Post by" element, and
  // its links (even a stamped one) are the quoted post's.
  const feed = fakeItem('feedItem-by-alice.test', [
    { href: '/profile/bob.test/post/quoted', timestamp: true, embed: 'postBy' },
    { href: '/profile/alice.test/post/own', timestamp: true },
    { href: '/profile/alice.test/post/own/liked-by' },
  ]);
  assert.deepEqual(postRefForItem(feed, '/'), { handle: 'alice.test', rkey: 'own' });

  // The focused post on a post page has no timestamp link to itself; its only /post/ links are
  // its reposted-by, quotes and liked-by pages. The page URL names it.
  const focused = fakeItem('postThreadItem-by-alice.test', [
    { href: '/profile/alice.test/post/xyz/reposted-by' },
    { href: '/profile/alice.test/post/xyz/quotes' },
    { href: '/profile/alice.test/post/xyz/liked-by' },
  ]);
  assert.deepEqual(postRefForItem(focused, '/profile/alice.test/post/xyz'), {
    handle: 'alice.test',
    rkey: 'xyz',
  });
  // A parent post above it keeps its own timestamp link.
  const parent = fakeItem('postThreadItem-by-bob.test', [
    { href: '/profile/bob.test/post/parent', timestamp: true },
  ]);
  assert.deepEqual(postRefForItem(parent, '/profile/alice.test/post/xyz'), {
    handle: 'bob.test',
    rkey: 'parent',
  });
  // A focused post whose page links disagree with the URL is ambiguous.
  const odd = fakeItem('postThreadItem-by-alice.test', [
    { href: '/profile/alice.test/post/other/liked-by' },
  ]);
  assert.equal(postRefForItem(odd, '/profile/alice.test/post/xyz'), null);
});

test('postRefForItem returns null when the post is not certain', () => {
  // No permalink at all.
  assert.equal(postRefForItem(fakeItem('feedItem-by-alice.test', []), '/'), null);
  // Only a link by someone else.
  assert.equal(
    postRefForItem(
      fakeItem('feedItem-by-alice.test', [{ href: '/profile/bob.test/post/x', timestamp: true }]),
      '/'
    ),
    null
  );
  // Two different stamped links of its own.
  assert.equal(
    postRefForItem(
      fakeItem('feedItem-by-alice.test', [
        { href: '/profile/alice.test/post/a', timestamp: true },
        { href: '/profile/alice.test/post/b', timestamp: true },
      ]),
      '/'
    ),
    null
  );
  // A thread item with an unstamped own link that disagrees with the page.
  assert.equal(
    postRefForItem(
      fakeItem('postThreadItem-by-alice.test', [{ href: '/profile/alice.test/post/other' }]),
      '/profile/alice.test/post/xyz'
    ),
    null
  );
  // Not a feed or thread item.
  assert.equal(postRefForItem(fakeItem('somethingElse', []), '/profile/a/post/b'), null);
});

test('bskyAccountDid reads bsky.app current account', () => {
  const stored = JSON.stringify({ session: { currentAccount: { did: 'did:plc:me' } } });
  assert.equal(bskyAccountDid(stored), 'did:plc:me');
  assert.equal(bskyAccountDid(JSON.stringify({ session: {} })), null);
  assert.equal(bskyAccountDid(null), null);
  assert.equal(bskyAccountDid('{bad'), null);
});

test('accountCheck refuses a different or unknown account', () => {
  assert.equal(accountCheck({ bskyDid: 'did:plc:me', apiDid: 'did:plc:me' }), 'ok');
  assert.equal(accountCheck({ bskyDid: 'did:plc:me', apiDid: 'did:plc:other' }), 'mismatch');
  assert.equal(accountCheck({ bskyDid: null, apiDid: 'did:plc:me' }), 'unknown');
  // Not logged in yet: can't tell before posting, so post() checks again after login.
  assert.equal(accountCheck({ bskyDid: 'did:plc:me', apiDid: undefined }), 'ok');
  assert.equal(
    accountCheck({ bskyDid: 'did:plc:me', apiDid: undefined, loggedIn: true }),
    'unknown'
  );
});

test('claimMessage stops sends while posting and after a post was sent', () => {
  assert.equal(claimMessage({ busy: false, posted: false }), null);
  assert.equal(claimMessage({ busy: true, posted: false }), BACKUP_MESSAGES.posting);
  assert.equal(claimMessage({ busy: false, posted: true }), BACKUP_MESSAGES.alreadyPosted);
});

test('postLanguages reads bsky.app post language, else the browser language', () => {
  const stored = JSON.stringify({ languagePrefs: { postLanguage: 'en,de' } });
  assert.deepEqual(postLanguages({ stored, navigatorLanguage: 'fr-FR' }), ['en', 'de']);
  assert.deepEqual(postLanguages({ stored: null, navigatorLanguage: 'fr-FR' }), ['fr']);
  assert.deepEqual(postLanguages({ stored: '{bad json', navigatorLanguage: 'pt-BR' }), ['pt']);
  assert.deepEqual(postLanguages({ stored: null, navigatorLanguage: '' }), []);
});

test('target tracker binds the latest recent intent to the next composer only', () => {
  let t = 0;
  const tracker = createTargetTracker({ now: () => t, maxAgeMs: 10000 });
  const ref = { handle: 'a.test', rkey: '1' };
  const c1 = {};
  const c2 = {};
  const c3 = {};

  tracker.noteReply(ref);
  t = 500;
  tracker.composerSeen(c1);
  assert.deepEqual(tracker.targetFor(c1), { kind: 'reply', ref });
  tracker.composerSeen(c1); // seen again on later scans: unchanged
  assert.deepEqual(tracker.targetFor(c1), { kind: 'reply', ref });

  // The next composer opened without an intent is a plain post.
  tracker.composerSeen(c2);
  assert.equal(tracker.targetFor(c2), null);

  // An intent too old to belong to the composer is ignored.
  tracker.noteReply(ref);
  t = 20000;
  tracker.composerSeen(c3);
  assert.equal(tracker.targetFor(c3), null);
});

test('target tracker turns a repost-menu post into a quote only when Quote is chosen', () => {
  const t = 0;
  const tracker = createTargetTracker({ now: () => t });
  const ref = { handle: 'a.test', rkey: '1' };
  tracker.noteRepostMenu(ref);
  tracker.noteQuote();
  const c = {};
  tracker.composerSeen(c);
  assert.deepEqual(tracker.targetFor(c), { kind: 'quote', ref });

  // Quote with no repost menu opened first records nothing.
  const tracker2 = createTargetTracker({ now: () => t });
  tracker2.noteQuote();
  const c2 = {};
  tracker2.composerSeen(c2);
  assert.equal(tracker2.targetFor(c2), null);
});

test('buildBackupRecord strips a card marker like a plain link and adds no embed', () => {
  const record = build('see ![the docs](https://e.com/a)');
  assert.equal(record.text, 'see the docs');
  assert.deepEqual(record.facets, [
    {
      index: { byteStart: 4, byteEnd: 12 },
      features: [{ $type: LINK, uri: 'https://e.com/a' }],
    },
  ]);
  assert.equal(record.embed, undefined);
});

test('withCardEmbed on a backup quote record gives a recordWithMedia', () => {
  const quote = { uri: 'at://did:plc:a/app.bsky.feed.post/1', cid: 'bafyquote' };
  const ext = { uri: 'https://e.com/a', title: 'T', description: 'D' };
  const record = build('![x](https://x.com)', { quote });
  assert.deepEqual(withCardEmbed(record.embed, ext), {
    $type: 'app.bsky.embed.recordWithMedia',
    record: { $type: 'app.bsky.embed.record', record: quote },
    media: { $type: 'app.bsky.embed.external', external: ext },
  });
});

// Fakes for sendBackupRecord: each records its calls.
function fakeSend({ card } = {}) {
  const calls = { buildCard: [], createPost: [], notify: [], sending: 0 };
  return {
    calls,
    deps: {
      buildCard: async (url) => {
        calls.buildCard.push(url);
        return card;
      },
      detectFacets: async () => [],
      createPost: async (record) => {
        calls.createPost.push(record);
      },
      notify: (message, options) => calls.notify.push([message, options]),
      onSending: () => {
        calls.sending += 1;
      },
      langs: ['en'],
      now: () => NOW,
    },
  };
}

test('sendBackupRecord reports a card that cannot be built and posts nothing', async () => {
  const text = 'see ![the docs](https://e.com/a)';
  const { calls, deps } = fakeSend({ card: { error: 'No card for e.com' } });
  const ok = await sendBackupRecord({ text, links: parseMarkdownLinks(text).links, ...deps });
  assert.equal(ok, false);
  assert.deepEqual(calls.buildCard, ['https://e.com/a']);
  assert.deepEqual(calls.notify, [['No card for e.com', { error: true }]]);
  assert.deepEqual(calls.createPost, []);
  assert.equal(calls.sending, 0);
});

test('sendBackupRecord posts the record with the card as its embed', async () => {
  const text = 'see ![the docs](https://e.com/a)';
  const external = { uri: 'https://e.com/a', title: 'T', description: 'D' };
  const { calls, deps } = fakeSend({ card: { external } });
  const ok = await sendBackupRecord({ text, links: parseMarkdownLinks(text).links, ...deps });
  assert.equal(ok, true);
  assert.equal(calls.createPost.length, 1);
  assert.equal(calls.createPost[0].text, 'see the docs');
  assert.deepEqual(calls.createPost[0].embed, { $type: 'app.bsky.embed.external', external });
  assert.deepEqual(calls.notify, []);
  assert.equal(calls.sending, 1);
});

test('sendBackupRecord builds no card for plain links', async () => {
  const text = 'see [the docs](https://e.com/a)';
  const { calls, deps } = fakeSend();
  const ok = await sendBackupRecord({ text, links: parseMarkdownLinks(text).links, ...deps });
  assert.equal(ok, true);
  assert.deepEqual(calls.buildCard, []);
  assert.equal(calls.createPost[0].embed, undefined);
});

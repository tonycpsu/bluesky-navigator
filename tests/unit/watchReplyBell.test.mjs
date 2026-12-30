import test from 'node:test';
import assert from 'node:assert/strict';
import { bellHtml, bellInfoOf } from '../../src/watch/replyBell.js';

const POST = {
  uri: 'at://did:plc:bob/app.bsky.feed.post/3abc',
  author: { did: 'did:plc:bob', handle: 'bob.test' },
  record: { text: `  "Hi" <b>${'x'.repeat(200)}` },
};

test('bellInfoOf has what a watch needs', () => {
  const info = bellInfoOf(POST);
  assert.equal(info.snippet.length, 100);
  assert.deepEqual(
    { ...info, snippet: '' },
    {
      postId: '3abc',
      url: '/profile/bob.test/post/3abc',
      uri: POST.uri,
      authorDid: 'did:plc:bob',
      authorHandle: 'bob.test',
      snippet: '',
    }
  );
  const invalid = bellInfoOf({ ...POST, author: { did: 'did:plc:bob', handle: 'handle.invalid' } });
  assert.equal(invalid.url, '/profile/did:plc:bob/post/3abc');
});

test('bellHtml escapes what it carries, and is hidden until it has its state', () => {
  const html = bellHtml(bellInfoOf(POST), 'more');
  assert.match(html, /class="bsky-nav-watch-btn more"/);
  assert.match(html, /data-snippet="&quot;Hi&quot; &lt;b&gt;x/);
  assert.match(html, /aria-expanded="false" hidden>/);
  assert.match(bellHtml({ postId: 'p' }), /data-post-uri=""/);
});

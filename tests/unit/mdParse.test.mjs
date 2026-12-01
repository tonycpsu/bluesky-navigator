import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMarkdownLinks,
  cardProblems,
  REASONS,
  utf8Length,
} from '../../src/markdownLinks/parse.js';

test('parses a link with its text, URL and UTF-16 span', () => {
  const text = 'see [the docs](https://example.com/a) now';
  const { links, problems } = parseMarkdownLinks(text);
  assert.deepEqual(problems, []);
  assert.equal(links.length, 1);
  assert.equal(links[0].text, 'the docs');
  assert.equal(links[0].url, 'https://example.com/a');
  assert.equal(text.slice(links[0].start, links[0].end), '[the docs](https://example.com/a)');
});

test('allows balanced parentheses inside the URL', () => {
  const { links, problems } = parseMarkdownLinks('[x](https://en.wikipedia.org/wiki/Foo_(bar))');
  assert.deepEqual(problems, []);
  assert.equal(links.length, 1);
  assert.equal(links[0].url, 'https://en.wikipedia.org/wiki/Foo_(bar)');
});

test('finds several links and accepts http://', () => {
  const { links, problems } = parseMarkdownLinks('[a](http://a.com) and [b](https://b.com)');
  assert.deepEqual(problems, []);
  assert.deepEqual(
    links.map((l) => [l.text, l.url]),
    [
      ['a', 'http://a.com'],
      ['b', 'https://b.com'],
    ]
  );
});

test('plain brackets are not links or problems', () => {
  for (const text of ['[sic] (see below)', '[only brackets]', 'no markup at all']) {
    assert.deepEqual(parseMarkdownLinks(text), { links: [], problems: [] }, text);
  }
});

function reasons(text) {
  const { links, problems } = parseMarkdownLinks(text);
  assert.deepEqual(links, [], text);
  return problems.map((p) => p.reason);
}

test('reports a missing closing parenthesis', () => {
  assert.deepEqual(reasons('[x](https://example.com'), ['missing ")"']);
  assert.deepEqual(reasons('[x](https://en.wikipedia.org/wiki/Foo_(bar)'), ['missing ")"']);
});

test('reports empty link text', () => {
  assert.deepEqual(reasons('[](https://example.com)'), ['empty link text']);
});

test('reports a URL without http(s)://', () => {
  assert.deepEqual(reasons('[x](example.com)'), ['link must start with http:// or https://']);
  assert.deepEqual(reasons('[x](ftp://example.com)'), ['link must start with http:// or https://']);
});

test('reports a URL containing a space', () => {
  assert.deepEqual(reasons('[x](https://example.com/a b)'), ['link contains a space']);
});

test('reports a space between ] and ( only when an http(s) URL follows', () => {
  assert.deepEqual(reasons('[x] (https://example.com)'), ['remove the space between ] and (']);
  assert.deepEqual(reasons('[x] (http://example.com)'), ['remove the space between ] and (']);
  assert.deepEqual(reasons('[x] (example.com)'), []);
});

test('problem spans point at the offending markup', () => {
  const text = 'hi [](https://example.com) there';
  const [problem] = parseMarkdownLinks(text).problems;
  assert.equal(text.slice(problem.start, problem.end), '[](https://example.com)');
});

test('a valid link after a problem is still found', () => {
  const { links, problems } = parseMarkdownLinks('[](https://a.com) [b](https://b.com)');
  assert.equal(problems.length, 1);
  assert.deepEqual(
    links.map((l) => l.text),
    ['b']
  );
});

test('utf8Length counts UTF-8 bytes', () => {
  assert.equal(utf8Length(''), 0);
  assert.equal(utf8Length('abc'), 3);
  assert.equal(utf8Length('é'), 2);
  assert.equal(utf8Length('€'), 3);
  assert.equal(utf8Length('🎉'), 4);
  assert.equal(utf8Length('🎉 [é]'), 9);
});

test('link text spanning a newline is plain text', () => {
  assert.deepEqual(parseMarkdownLinks('[a\nb](https://x.com)'), { links: [], problems: [] });
  const { links } = parseMarkdownLinks('[a\n[b](https://x.com)');
  assert.deepEqual(
    links.map((l) => l.text),
    ['b']
  );
});

test('![text](url) is a card link whose span starts at the "!"', () => {
  const { links, problems } = parseMarkdownLinks('see ![the docs](https://example.com/a) now');
  assert.deepEqual(problems, []);
  assert.deepEqual(links, [
    { text: 'the docs', url: 'https://example.com/a', card: true, start: 4, end: 38 },
  ]);
});

test('a "!" not touching the bracket, or no "!", is not a card', () => {
  assert.equal(parseMarkdownLinks('wow ! [x](https://a.com)').links[0].card, false);
  assert.equal(parseMarkdownLinks('wow ! [x](https://a.com)').links[0].start, 6);
  assert.equal(parseMarkdownLinks('[x](https://a.com)').links[0].card, false);
});

test('cardProblems flags several cards and a card with media', () => {
  const two = parseMarkdownLinks('![a](https://a.com) ![b](https://b.com)').links;
  assert.deepEqual(cardProblems(two, { hasMedia: false }), [REASONS.tooManyCards]);
  assert.equal(REASONS.tooManyCards, 'only one link per post can have the card');
  const one = parseMarkdownLinks('![a](https://a.com)').links;
  assert.deepEqual(cardProblems(one, { hasMedia: true }), [REASONS.cardWithMedia]);
  assert.equal(REASONS.cardWithMedia, "a post with images or video can't have a link card");
  const none = parseMarkdownLinks('[a](https://a.com)').links;
  assert.deepEqual(cardProblems(none, { hasMedia: true }), []);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cardToggleEdits,
  editorText,
  sendDecision,
  textPosition,
} from '../../src/markdownLinks/composer.js';
import { parseMarkdownLinks } from '../../src/markdownLinks/parse.js';

// Minimal stand-ins for DOM nodes: editorText reads only nodeName, childNodes, textContent
// and className.
function text(value) {
  return { nodeName: '#text', childNodes: [], textContent: value };
}

function el(name, children = [], className = '') {
  return {
    nodeName: name.toUpperCase(),
    className,
    childNodes: children,
    get textContent() {
      return children.map((c) => c.textContent).join('');
    },
  };
}

test('editorText joins paragraphs and line breaks with newlines', () => {
  const editor = el('div', [el('p', [text('a')]), el('p', [text('b'), el('br'), text('c')])]);
  assert.equal(editorText(editor), 'a\nb\nc');
});

test('editorText keeps text inside inline elements such as autolinks', () => {
  const editor = el('div', [
    el('p', [text('see '), el('span', [text('[x](https://example.com)')], 'autolink')]),
  ]);
  assert.equal(editorText(editor), 'see [x](https://example.com)');
});

test("editorText ignores ProseMirror's trailing break placeholders", () => {
  const trailing = () => el('br', [], 'ProseMirror-trailingBreak');
  const editor = el('div', [
    el('p', [text('a')]),
    el('p', [trailing()]),
    el('p', [text('b'), el('br'), trailing()]),
  ]);
  assert.equal(editorText(editor), 'a\n\nb\n');
});

test('sendDecision blocks when any markup is broken', () => {
  for (const hook of ['active', 'pending', 'missing']) {
    assert.equal(
      sendDecision({ problems: 1, hasMarkup: true, hook, backupAvailable: true }),
      'block-problems'
    );
  }
  assert.equal(
    sendDecision({ problems: 2, hasMarkup: false, hook: 'active', backupAvailable: false }),
    'block-problems'
  );
});

test('sendDecision sends posts without markup whatever the hook status', () => {
  for (const hook of ['active', 'pending', 'missing']) {
    assert.equal(
      sendDecision({ problems: 0, hasMarkup: false, hook, backupAvailable: false }),
      'send'
    );
  }
});

test('sendDecision sends markup when the hook is active', () => {
  assert.equal(
    sendDecision({ problems: 0, hasMarkup: true, hook: 'active', backupAvailable: false }),
    'send'
  );
});

test('sendDecision uses the backup when the hook is not active and a backup is available', () => {
  assert.equal(
    sendDecision({ problems: 0, hasMarkup: true, hook: 'pending', backupAvailable: true }),
    'backup'
  );
  assert.equal(
    sendDecision({ problems: 0, hasMarkup: true, hook: 'missing', backupAvailable: true }),
    'backup'
  );
});

test('sendDecision blocks markup when there is neither an active hook nor a backup', () => {
  assert.equal(
    sendDecision({ problems: 0, hasMarkup: true, hook: 'missing', backupAvailable: false }),
    'block-no-hook'
  );
  assert.equal(
    sendDecision({ problems: 0, hasMarkup: true, hook: 'pending', backupAvailable: false }),
    'block-no-hook'
  );
});

test('cardToggleEdits moves the card marker to the chosen link', () => {
  const { links } = parseMarkdownLinks('[a](https://a.com) ![b](https://b.com)');
  assert.deepEqual(cardToggleEdits(links, 0), [
    { index: 19, remove: true },
    { index: 0, remove: false },
  ]);
});

test('cardToggleEdits removes the marker from the card link', () => {
  const { links } = parseMarkdownLinks('[a](https://a.com) ![b](https://b.com)');
  assert.deepEqual(cardToggleEdits(links, 1), [{ index: 19, remove: true }]);
});

test('textPosition finds the text node and offset for an index of editorText', () => {
  const first = text('🎉 hi');
  const linkText = text('[a](https://a.com)');
  const editor = el('div', [el('p', [first]), el('p', [text('x '), el('span', [linkText])])]);
  const open = '🎉 hi\nx '.length;
  assert.equal(editorText(editor)[open], '[');
  const atOpen = textPosition(editor, open);
  assert.equal(atOpen.node, linkText);
  assert.equal(atOpen.offset, 0);
  const afterEmoji = textPosition(editor, 2);
  assert.equal(afterEmoji.node, first);
  assert.equal(afterEmoji.offset, 2);
  assert.equal(textPosition(editor, editorText(editor).length + 5), null);
});

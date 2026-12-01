// composer.js
// The composer side of Markdown links: a preview strip under each post's editor, blocking of
// sends that would not convert (or handing them to backup posting), and the typed links the
// bridge pairs with each post on send.

import { parseMarkdownLinks } from './parse.js';
import { hookStatus } from './pageHook.js';

export const COMPOSER_SELECTOR = '[data-testid=composePostView]';
export const EDITOR_SELECTOR = '.ProseMirror';
export const PUBLISH_SELECTOR = '[data-testid=composerPublishBtn]';

export const MESSAGES = {
  problems: 'Fix the highlighted link markup before posting.',
  noHook:
    "Links can't be converted on this page load. Reload the page, or set an app password in Settings to post them.",
};

const STRIP_CLASS = 'bsky-nav-md-preview';
const ATTENTION_CLASS = 'bsky-nav-md-attention';
const ATTENTION_MS = 1200;
// The editor's wrapper sits this many levels above .ProseMirror; its next sibling holds the
// link card, so the strip goes between the text and the card.
const WRAPPER_DEPTH = 3;

function isTrailingBreak(node) {
  return typeof node.className === 'string' && node.className.includes('ProseMirror-trailingBreak');
}

// Text of one block: <br> is a newline (except ProseMirror's placeholder break), elements
// contribute their children, text nodes their text.
function inlineText(node) {
  if (node.nodeName === 'BR') return isTrailingBreak(node) ? '' : '\n';
  if (node.nodeName === '#text') return node.textContent || '';
  const children = node.childNodes || [];
  if (children.length === 0) return node.textContent || '';
  let out = '';
  for (const child of children) out += inlineText(child);
  return out;
}

/**
 * The editor's text with its line breaks: paragraphs joined with "\n", <br> as "\n"
 * (textContent alone loses both). Reads only nodeName, childNodes, textContent, className.
 * @param {Element} editorEl the .ProseMirror element
 * @returns {string}
 */
export function editorText(editorEl) {
  const lines = [];
  for (const child of editorEl.childNodes || []) {
    if (child.nodeName === '#text') {
      if ((child.textContent || '').trim() !== '') lines.push(child.textContent);
      continue;
    }
    if (child.nodeName === '#comment') continue;
    lines.push(inlineText(child));
  }
  return lines.join('\n');
}

/**
 * What to do when the owner sends.
 * @param {{problems: number, hasMarkup: boolean, hook: 'active'|'pending'|'missing',
 *   backupAvailable: boolean}} input
 * @returns {'send' | 'block-problems' | 'backup' | 'block-no-hook'}
 */
export function sendDecision({ problems, hasMarkup, hook, backupAvailable }) {
  if (problems > 0) return 'block-problems';
  if (!hasMarkup) return 'send';
  if (hook === 'active') return 'send';
  if (backupAvailable) return 'backup';
  return 'block-no-hook';
}

function linkDomain(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function span(doc, className, text) {
  const node = doc.createElement('span');
  node.className = className;
  node.textContent = text;
  return node;
}

// Renders the text as it will be posted: link text underlined with its domain after it,
// broken markup left as typed and marked with its reason.
function renderPreview(doc, body, text, parsed) {
  const pieces = [
    ...parsed.links.map((l) => ({ ...l, kind: 'link' })),
    ...parsed.problems.map((p) => ({ ...p, kind: 'problem' })),
  ].sort((a, b) => a.start - b.start);

  body.replaceChildren();
  let pos = 0;
  for (const piece of pieces) {
    if (piece.start > pos) body.append(doc.createTextNode(text.slice(pos, piece.start)));
    if (piece.kind === 'link') {
      const link = span(doc, 'bsky-nav-md-link', piece.text);
      link.title = piece.url;
      body.append(link, span(doc, 'bsky-nav-md-domain', ` (${linkDomain(piece.url)})`));
    } else {
      body.append(
        span(doc, 'bsky-nav-md-problem', text.slice(piece.start, piece.end)),
        span(doc, 'bsky-nav-md-reason', piece.reason)
      );
    }
    pos = piece.end;
  }
  if (pos < text.length) body.append(doc.createTextNode(text.slice(pos)));
}

/**
 * Starts the composer preview and send blocking.
 * @param {{config: {get(key: string): unknown},
 *   getTypedLinks?: () => {text: string, url: string}[][],
 *   backup?: {available(): boolean, blockMessage?(): string|null,
 *     claim?(composer: Element|null): string|null, composerSeen?(composer: Element|null): void,
 *     post(input: {composer: Element|null, editors: Element[]}): Promise<boolean>}}} options
 * @returns {{typedLinksPerPost(): {text: string, url: string}[][], refresh(): void}}
 */
export function startMarkdownComposer({ config, getTypedLinks, backup } = {}) {
  const doc = document;
  const win = window;
  // editor element -> its strip state
  const tracked = new Map();
  let scanQueued = false;

  function enabled() {
    try {
      return config?.get('markdownLinks') !== false;
    } catch {
      return true;
    }
  }

  function composerEditors() {
    const composer = doc.querySelector(COMPOSER_SELECTOR);
    return composer ? Array.from(composer.querySelectorAll(EDITOR_SELECTOR)) : [];
  }

  function stripAnchor(editor) {
    let node = editor;
    for (let i = 0; i < WRAPPER_DEPTH && node.parentElement; i++) node = node.parentElement;
    return node;
  }

  function createStrip() {
    const strip = doc.createElement('div');
    strip.className = STRIP_CLASS;
    strip.hidden = true;
    const label = doc.createElement('div');
    label.className = 'bsky-nav-md-label';
    label.textContent = 'Posts as';
    const body = doc.createElement('div');
    body.className = 'bsky-nav-md-body';
    const message = doc.createElement('div');
    message.className = 'bsky-nav-md-message';
    // Only the message is announced; the preview changes on every keystroke.
    message.setAttribute('aria-live', 'polite');
    message.hidden = true;
    strip.append(label, body, message);
    return { strip, body, message };
  }

  function update(entry) {
    const text = editorText(entry.editor);
    if (text === entry.text) return;
    entry.text = text;
    entry.parsed = parseMarkdownLinks(text);
    const { links, problems } = entry.parsed;
    entry.message.hidden = true;
    entry.message.textContent = '';
    if (links.length === 0 && problems.length === 0) {
      entry.strip.hidden = true;
      entry.body.replaceChildren();
      return;
    }
    renderPreview(doc, entry.body, text, entry.parsed);
    entry.strip.hidden = false;
  }

  function untrack(editor) {
    const entry = tracked.get(editor);
    if (!entry) return;
    entry.observer.disconnect();
    editor.removeEventListener('input', entry.onInput);
    entry.strip.remove();
    tracked.delete(editor);
  }

  function track(editor) {
    const parts = createStrip();
    const entry = { editor, ...parts, text: null, parsed: { links: [], problems: [] } };
    let queued = false;
    const schedule = () => {
      if (queued) return;
      queued = true;
      win.requestAnimationFrame(() => {
        queued = false;
        if (tracked.get(editor) === entry) update(entry);
      });
    };
    entry.onInput = schedule;
    entry.observer = new MutationObserver(schedule);
    entry.observer.observe(editor, { childList: true, characterData: true, subtree: true });
    editor.addEventListener('input', schedule);
    tracked.set(editor, entry);
    stripAnchor(editor).after(entry.strip);
    update(entry);
  }

  function scan() {
    if (!enabled()) {
      for (const editor of [...tracked.keys()]) untrack(editor);
      return;
    }
    // Ties a just-started reply or quote to the composer as soon as it opens.
    backup?.composerSeen?.(doc.querySelector(COMPOSER_SELECTOR));
    const editors = composerEditors();
    for (const editor of [...tracked.keys()]) {
      if (!editor.isConnected || !editors.includes(editor)) untrack(editor);
    }
    for (const editor of editors) {
      const entry = tracked.get(editor);
      if (!entry) track(editor);
      else if (!entry.strip.isConnected) stripAnchor(editor).after(entry.strip);
    }
  }

  function scheduleScan() {
    if (scanQueued) return;
    scanQueued = true;
    win.requestAnimationFrame(() => {
      scanQueued = false;
      scan();
    });
  }

  function readTypedLinks() {
    return composerEditors().map((editor) =>
      parseMarkdownLinks(editorText(editor)).links.map(({ text, url }) => ({ text, url }))
    );
  }

  function showBlocked(entry, message) {
    if (!entry) return;
    entry.message.textContent = message;
    entry.message.hidden = false;
    entry.strip.hidden = false;
    entry.strip.classList.remove(ATTENTION_CLASS);
    // Restart the highlight animation when blocked again.
    void entry.strip.offsetWidth;
    entry.strip.classList.add(ATTENTION_CLASS);
    clearTimeout(entry.attentionTimer);
    entry.attentionTimer = setTimeout(
      () => entry.strip.classList.remove(ATTENTION_CLASS),
      ATTENTION_MS
    );
    entry.strip.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    if (doc.activeElement !== entry.editor) entry.editor.focus({ preventScroll: true });
  }

  // Runs the decision for the whole composer; returns true when the send must not go ahead.
  function blockSend() {
    // A composer whose post the script is sending, or has sent, never sends through bsky.app
    // (the hook may have turned active meanwhile), whatever else applies.
    const claimed = backup?.claim?.(doc.querySelector(COMPOSER_SELECTOR));
    if (claimed) {
      const editor = composerEditors()[0];
      if (editor && !tracked.has(editor)) track(editor);
      showBlocked(editor && tracked.get(editor), claimed);
      return true;
    }
    if (!enabled()) return false;
    const entries = composerEditors().map((editor) => {
      if (!tracked.has(editor)) track(editor);
      const entry = tracked.get(editor);
      update(entry);
      return entry;
    });
    const problems = entries.reduce((n, e) => n + e.parsed.problems.length, 0);
    const hasMarkup = entries.some((e) => e.parsed.links.length > 0);
    const decision = sendDecision({
      problems,
      hasMarkup,
      hook: hookStatus(doc),
      backupAvailable: Boolean(backup?.available?.()),
    });
    if (decision === 'send') return false;
    if (decision === 'block-problems') {
      showBlocked(
        entries.find((e) => e.parsed.problems.length > 0),
        MESSAGES.problems
      );
    } else if (decision === 'backup') {
      // The script posts it itself; bsky.app's own send is stopped.
      backup.post({
        composer: doc.querySelector(COMPOSER_SELECTOR),
        editors: entries.map((e) => e.editor),
      });
    } else {
      showBlocked(
        entries.find((e) => e.parsed.links.length > 0),
        backup?.blockMessage?.() || MESSAGES.noHook
      );
    }
    return true;
  }

  function stop(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function insideComposer(target) {
    const dialog = target?.closest?.('[role=dialog]');
    return Boolean(dialog && dialog.querySelector(COMPOSER_SELECTOR));
  }

  win.addEventListener(
    'click',
    (event) => {
      if (!event.target?.closest?.(PUBLISH_SELECTOR)) return;
      if (blockSend()) stop(event);
    },
    true
  );

  win.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const target = event.target;
      const onPublish = Boolean(target?.closest?.(PUBLISH_SELECTOR));
      const submitKey = event.key === 'Enter' && (event.metaKey || event.ctrlKey);
      if (!onPublish && !(submitKey && insideComposer(target))) return;
      if (blockSend()) stop(event);
    },
    true
  );

  new MutationObserver(scheduleScan).observe(doc.body, { childList: true, subtree: true });
  scheduleScan();

  return {
    typedLinksPerPost() {
      return getTypedLinks ? getTypedLinks() : readTypedLinks();
    },
    // Applies a settings change without a reload.
    refresh() {
      scan();
    },
  };
}

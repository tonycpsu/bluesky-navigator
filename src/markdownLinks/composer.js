// composer.js
// The composer side of Markdown links: a preview strip under each post's editor, blocking of
// sends that would not convert (or handing them to backup posting), and the typed links the
// bridge pairs with each post on send.

import { cardProblems, parseMarkdownLinks } from './parse.js';
import { hookStatus } from './pageHook.js';
import { linkDomain } from './card.js';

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
const CARD_TITLE = 'Use this link for the card';
const UNCARD_TITLE = 'Stop using this link for the card';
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

// Calls visit(textNode, start) for each text node that contributes to editorText, with its
// UTF-16 start in that text, mirroring editorText's walk. Returns the text's length.
function walkText(editorEl, visit) {
  let pos = 0;
  const inline = (node) => {
    if (node.nodeName === 'BR') {
      if (!isTrailingBreak(node)) pos += 1;
      return;
    }
    if (node.nodeName === '#text') {
      visit(node, pos);
      pos += (node.textContent || '').length;
      return;
    }
    const children = node.childNodes || [];
    if (children.length === 0) pos += (node.textContent || '').length;
    for (const child of children) inline(child);
  };
  let first = true;
  for (const child of editorEl.childNodes || []) {
    if (child.nodeName === '#comment') continue;
    if (child.nodeName === '#text' && (child.textContent || '').trim() === '') continue;
    if (!first) pos += 1;
    first = false;
    inline(child);
  }
  return pos;
}

/**
 * The text node and offset for a UTF-16 index of editorText(editorEl). An index on the
 * boundary between two text nodes is placed at the start of the later one. Pure; reads the
 * same node fields as editorText.
 * @param {Element} editorEl the .ProseMirror element
 * @param {number} index
 * @returns {{node: Node, offset: number}|null}
 */
export function textPosition(editorEl, index) {
  let found = null;
  let last = null;
  walkText(editorEl, (node, start) => {
    const end = start + (node.textContent || '').length;
    if (!found && index >= start && index < end) found = { node, offset: index - start };
    if (index === end) last = { node, offset: index - start };
  });
  return found || last;
}

/**
 * The edits that make link `n` the card link: a card link loses its "!"; any other link gets a
 * "!" at its "[" and every other card link loses its "!". Sorted by index, highest first, so
 * applying them in order keeps the later indexes valid. Pure.
 * @param {{card?: boolean, start: number}[]} links as parseMarkdownLinks returns them
 * @param {number} n
 * @returns {{index: number, remove: boolean}[]}
 */
export function cardToggleEdits(links, n) {
  const target = links[n];
  if (!target) return [];
  const edits = [];
  if (target.card) edits.push({ index: target.start, remove: true });
  else {
    edits.push({ index: target.start, remove: false });
    links.forEach((link, i) => {
      if (i !== n && link.card) edits.push({ index: link.start, remove: true });
    });
  }
  return edits.sort((a, b) => b.index - a.index);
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
    ...parsed.links.map((l, n) => ({ ...l, n, kind: 'link' })),
    ...parsed.problems.map((p) => ({ ...p, kind: 'problem' })),
  ].sort((a, b) => a.start - b.start);

  body.replaceChildren();
  let pos = 0;
  for (const piece of pieces) {
    if (piece.start > pos) body.append(doc.createTextNode(text.slice(pos, piece.start)));
    if (piece.kind === 'link') {
      const link = span(
        doc,
        piece.card ? 'bsky-nav-md-link bsky-nav-md-card-link' : 'bsky-nav-md-link',
        piece.text
      );
      link.title = `${piece.card ? UNCARD_TITLE : CARD_TITLE}\n${piece.url}`;
      link.setAttribute('role', 'button');
      link.tabIndex = 0;
      link.dataset.link = String(piece.n);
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

// The "Card: <domain>" line, or the reasons the card links can't be sent instead.
function renderCardLine(doc, line, links, reasons) {
  const cards = links.filter((l) => l.card);
  if (reasons.length > 0) {
    line.replaceChildren(...reasons.map((r) => span(doc, 'bsky-nav-md-reason', r)));
    line.hidden = false;
  } else if (cards.length === 1) {
    line.replaceChildren(doc.createTextNode(`Card: ${linkDomain(cards[0].url)}`));
    line.hidden = false;
  } else {
    line.replaceChildren();
    line.hidden = true;
  }
}

/**
 * Starts the composer preview and send blocking.
 * @param {{config: {get(key: string): unknown},
 *   getTypedLinks?: () => {text: string, url: string, card: boolean}[][],
 *   hasMedia?: (editor: Element) => boolean,
 *   backup?: {available(): boolean, blockMessage?(): string|null,
 *     claim?(composer: Element|null): string|null, composerSeen?(composer: Element|null): void,
 *     post(input: {composer: Element|null, editors: Element[]}): Promise<boolean>}}} options
 * @returns {{typedLinksPerPost(): {text: string, url: string, card: boolean}[][],
 *   refresh(): void}}
 */
export function startMarkdownComposer({ config, getTypedLinks, backup, hasMedia } = {}) {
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
    const cardLine = doc.createElement('div');
    cardLine.className = 'bsky-nav-md-card';
    cardLine.hidden = true;
    const message = doc.createElement('div');
    message.className = 'bsky-nav-md-message';
    // Only the message is announced; the preview changes on every keystroke.
    message.setAttribute('aria-live', 'polite');
    message.hidden = true;
    strip.append(label, body, cardLine, message);
    return { strip, body, cardLine, message };
  }

  function editorMedia(editor) {
    try {
      return Boolean(hasMedia?.(editor));
    } catch {
      return false;
    }
  }

  function update(entry) {
    const text = editorText(entry.editor);
    const media = editorMedia(entry.editor);
    if (text === entry.text && media === entry.media) return;
    entry.text = text;
    entry.media = media;
    entry.parsed = parseMarkdownLinks(text);
    const { links, problems } = entry.parsed;
    entry.cardReasons = cardProblems(links, { hasMedia: media });
    entry.message.hidden = true;
    entry.message.textContent = '';
    if (links.length === 0 && problems.length === 0) {
      entry.strip.hidden = true;
      entry.body.replaceChildren();
      renderCardLine(doc, entry.cardLine, [], []);
      return;
    }
    renderPreview(doc, entry.body, text, entry.parsed);
    renderCardLine(doc, entry.cardLine, links, entry.cardReasons);
    entry.strip.hidden = false;
  }

  // Edits the editor's text through the editor itself (a DOM selection and execCommand), so
  // bsky.app's own state and character count follow. Each edit is checked against the text.
  function applyEdits(editor, edits) {
    const selection = win.getSelection();
    if (!selection) return;
    editor.focus({ preventScroll: true });
    for (const edit of edits) {
      const expected = edit.remove ? '!' : '[';
      if (editorText(editor)[edit.index] !== expected) return;
      const pos = textPosition(editor, edit.index);
      if (!pos) return;
      const range = doc.createRange();
      range.setStart(pos.node, pos.offset);
      if (edit.remove) range.setEnd(pos.node, pos.offset + 1);
      else range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
      if (edit.remove) doc.execCommand('delete');
      else doc.execCommand('insertText', false, '!');
    }
  }

  function toggleCard(entry, target) {
    const link = target?.closest?.('.bsky-nav-md-link');
    if (!link || !entry.body.contains(link)) return false;
    update(entry);
    const edits = cardToggleEdits(entry.parsed.links, Number(link.dataset.link));
    if (edits.length > 0) applyEdits(entry.editor, edits);
    return true;
  }

  function untrack(editor) {
    const entry = tracked.get(editor);
    if (!entry) return;
    entry.observer.disconnect();
    editor.removeEventListener('input', entry.onInput);
    entry.body.removeEventListener('click', entry.onClick);
    entry.body.removeEventListener('keydown', entry.onKeydown);
    entry.strip.remove();
    tracked.delete(editor);
  }

  function track(editor) {
    const parts = createStrip();
    const entry = {
      editor,
      ...parts,
      text: null,
      media: false,
      parsed: { links: [], problems: [] },
      cardReasons: [],
    };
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
    entry.onClick = (event) => {
      if (toggleCard(entry, event.target)) event.preventDefault();
    };
    entry.onKeydown = (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (!toggleCard(entry, event.target)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    entry.body.addEventListener('click', entry.onClick);
    entry.body.addEventListener('keydown', entry.onKeydown);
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
      else {
        if (!entry.strip.isConnected) stripAnchor(editor).after(entry.strip);
        // Attaching or removing media changes the page, not the editor.
        update(entry);
      }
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
      parseMarkdownLinks(editorText(editor)).links.map(({ text, url, card }) => ({
        text,
        url,
        card,
      }))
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
    const problemCount = (e) => e.parsed.problems.length + e.cardReasons.length;
    const problems = entries.reduce((n, e) => n + problemCount(e), 0);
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
        entries.find((e) => problemCount(e) > 0),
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

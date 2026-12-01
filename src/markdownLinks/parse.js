// Parses Markdown-style links, [text](url), in composer text. Pure: no DOM, no globals.
// Offsets returned here are UTF-16 indexes into the string (what the composer preview needs);
// utf8Length converts to the UTF-8 byte offsets that AT Protocol facets use.

export const REASONS = {
  missingParen: 'missing ")"',
  emptyText: 'empty link text',
  badScheme: 'link must start with http:// or https://',
  space: 'link contains a space',
  spaceBeforeParen: 'remove the space between ] and (',
  tooManyCards: 'only one link per post can have the card',
  cardWithMedia: "a post with images or video can't have a link card",
};

const SCHEME = /^https?:\/\//;
const LABEL_STOP = new Set([']', '[', '\n']);
const SPACE_THEN_URL = /^[ \t]+\((https?:\/\/)/;

function isHighSurrogate(code) {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code) {
  return code >= 0xdc00 && code <= 0xdfff;
}

function charBytes(s, i) {
  const code = s.charCodeAt(i);
  if (code < 0x80) return [1, 1];
  if (code < 0x800) return [2, 1];
  if (isHighSurrogate(code) && i + 1 < s.length && isLowSurrogate(s.charCodeAt(i + 1))) {
    return [4, 2];
  }
  return [3, 1];
}

/** Number of bytes in the UTF-8 encoding of `s`. */
export function utf8Length(s) {
  let bytes = 0;
  for (let i = 0; i < s.length; ) {
    const [n, units] = charBytes(s, i);
    bytes += n;
    i += units;
  }
  return bytes;
}

/** UTF-16 index of UTF-8 byte offset `byte` in `s`, or -1 if it is not on a character boundary. */
export function byteToIndex(s, byte) {
  let bytes = 0;
  let i = 0;
  while (bytes < byte && i < s.length) {
    const [n, units] = charBytes(s, i);
    bytes += n;
    i += units;
  }
  return bytes === byte ? i : -1;
}

// Index just past the ")" that closes the "(" at `open`, allowing balanced parentheses inside;
// -1 if the line ends first.
function findClosingParen(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\n') return -1;
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

function lineEnd(text, from) {
  const nl = text.indexOf('\n', from);
  return nl === -1 ? text.length : nl;
}

/**
 * Reasons a post's card links cannot be sent, in the order shown.
 * @param {{card?: boolean}[]} links
 * @param {{hasMedia: boolean}} options
 * @returns {string[]}
 */
export function cardProblems(links, { hasMedia }) {
  const cards = links.filter((l) => l.card).length;
  const reasons = [];
  if (cards > 1) reasons.push(REASONS.tooManyCards);
  if (cards > 0 && hasMedia) reasons.push(REASONS.cardWithMedia);
  return reasons;
}

/**
 * Finds [text](url) links and broken markup in `text`.
 * @returns {{links: {text: string, url: string, card: boolean, start: number,
 *   end: number}[], problems: {start: number, end: number, reason: string}[]}}
 */
export function parseMarkdownLinks(text) {
  const links = [];
  const problems = [];
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('[', i);
    if (open === -1) break;
    // Link text is plain and on one line: the label ends at the first "]", a "[" before it
    // starts over, and a newline before it means this is not a link.
    let close = open + 1;
    while (close < text.length && !LABEL_STOP.has(text[close])) close++;
    if (close >= text.length) break;
    if (text[close] !== ']') {
      i = text[close] === '[' ? close : close + 1;
      continue;
    }

    const label = text.slice(open + 1, close);
    const after = close + 1;

    if (text[after] === '(') {
      const end = findClosingParen(text, after);
      if (end === -1) {
        const stop = lineEnd(text, after);
        problems.push({ start: open, end: stop, reason: REASONS.missingParen });
        i = stop;
        continue;
      }
      const url = text.slice(after + 1, end - 1);
      let reason = null;
      if (label.trim() === '') reason = REASONS.emptyText;
      else if (!SCHEME.test(url)) reason = REASONS.badScheme;
      else if (/\s/.test(url)) reason = REASONS.space;
      if (reason) problems.push({ start: open, end, reason });
      else {
        // A "!" right before "[" marks a card link; its span starts at the "!" so stripping the
        // span strips the marker too.
        const card = open > 0 && text[open - 1] === '!';
        links.push({ text: label, url, card, start: card ? open - 1 : open, end });
      }
      i = end;
      continue;
    }

    const spaced = SPACE_THEN_URL.exec(text.slice(after));
    if (spaced) {
      const paren = after + spaced[0].length - spaced[1].length;
      problems.push({ start: open, end: paren, reason: REASONS.spaceBeforeParen });
      i = paren;
      continue;
    }

    i = after;
  }
  return { links, problems };
}

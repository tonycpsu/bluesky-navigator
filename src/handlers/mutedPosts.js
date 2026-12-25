// What the script shows of posts in muted topics on Home: the line above a revealed or opened post,
// the line in place of a collapsed one, and the button in the status bar that counts the hidden
// ones. FeedItemHandler decides which posts are muted and hides them; this module owns the view and
// its DOM.

import { guardButtonKeys } from '../buttonKeys.js';
import { TOPIC_SLOT_SELECTOR, badgeView } from '../topics/topicBadge.js';

/** On every post in a muted topic, hidden or revealed. */
export const MUTED_CLASS = 'topic-muted';
const LINE_CLASS = 'bsky-nav-muted-line';
/** The line above a revealed or opened post. It tells what the reader has muted. */
export const MUTED_LINE_SELECTOR = `.${LINE_CLASS}`;
const COUNT_CLASS = 'bsky-nav-muted-count';
const STUB_CLASS = 'bsky-nav-muted-stub';
const SHOW_CLASS = `${STUB_CLASS}-show`;
/** A press this soon after one of Show, and this near, belongs to a double-click or double tap. */
const REPEAT_MS = 500;
const REPEAT_PX = 15;

let countKeysGuarded = false;
let showKeysGuarded = false;

/** The lines of a post, leaving out those of posts inside it. */
function linesOf(item) {
  return [...item.querySelectorAll(MUTED_LINE_SELECTOR)].filter(
    (line) => line.closest('.item') === item
  );
}

function createLine() {
  // Not a div: other parts of the script put things in a post's first one, as its counter
  const line = document.createElement('span');
  line.className = LINE_CLASS;
  return line;
}

/**
 * The node the line goes before. In the column at the top of a post that is below the topic badge's
 * line; without the column the badge has to be right above the header, so the line goes above both.
 */
function nodeBelowLine({ before, header }) {
  if (before === header) {
    const above = header.previousElementSibling;
    return above?.matches(TOPIC_SLOT_SELECTOR) ? above : header;
  }
  let node = before;
  while (node?.matches(`${MUTED_LINE_SELECTOR}, ${TOPIC_SLOT_SELECTOR}`))
    node = node.nextElementSibling;
  return node;
}

/**
 * Give a revealed post the line that names its muted topic, with the reason in its tooltip. Safe to
 * repeat: it changes nothing that is already right.
 * @param {Element} item
 * @param {{parent: Element, before: Element|null, header: Element}|null} place where the topic
 *   badge's line goes, and the post's header
 * @param {object} tag Tag
 */
export function placeMutedLine(item, place, tag) {
  const [first, ...others] = linesOf(item);
  others.forEach((line) => line.remove());
  if (!place) {
    first?.remove();
    return;
  }
  const line = first ?? createLine();
  const text = `Muted: ${tag.name}`;
  const { tooltip } = badgeView([tag]);
  if (line.textContent !== text) line.textContent = text;
  if (line.title !== tooltip) line.title = tooltip;
  const before = nodeBelowLine(place);
  const isInPlace = line.parentElement === place.parent && line.nextElementSibling === before;
  if (!isInPlace) place.parent.insertBefore(line, before);
}

/**
 * Remove a post's line, if it has one.
 * @param {Element} item
 */
export function removeMutedLine(item) {
  linesOf(item).forEach((line) => line.remove());
}

function createCount(onToggle) {
  if (!countKeysGuarded) {
    countKeysGuarded = true;
    guardButtonKeys(`.${COUNT_CLASS}`);
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.className = COUNT_CLASS;
  // A press with the mouse leaves the focus alone, or Enter would press it again instead of
  // opening the selected post
  button.addEventListener('mousedown', (event) => event.preventDefault());
  button.addEventListener('click', onToggle);
  return button;
}

/**
 * Bring the count in the status bar up to date; with none there is no button.
 * @param {Element|undefined} container
 * @param {{count: number, revealed: boolean, onToggle: () => void}} options `count` is how many
 *   posts only their muted topic hides; `revealed` whether those are shown now
 */
export function updateMutedCount(container, { count, revealed, onToggle }) {
  if (!container) return;
  let button = container.querySelector(`.${COUNT_CLASS}`);
  if (count === 0) {
    button?.remove();
    return;
  }
  if (!button) {
    button = createCount(onToggle);
    container.append(button);
  }
  const text = `${count} in muted topics`;
  if (button.textContent !== text) button.textContent = text;
  button.title = revealed ? 'Hide these posts again' : 'Show these posts';
  button.setAttribute('aria-pressed', String(revealed));
}

/**
 * The row bsky.app gives an item in the feed's list. It holds nothing else.
 * @param {Element} item
 * @returns {Element|null}
 */
export function rowOfItem(item) {
  return item.parentElement?.parentElement ?? null;
}

const stubsOnPage = () => [...document.querySelectorAll(`.${STUB_CLASS}`)];

/** The rows that show the line of a collapsed post, in the order of the page. */
export function collapsedRows() {
  return stubsOnPage().map((stub) => stub.parentElement);
}

/**
 * The post whose line is in a row.
 * @param {Element|null} row
 * @returns {string|null} the `id` given to `updateCollapsedLines`, or null without a line
 */
export function collapsedIdIn(row) {
  return row?.querySelector(`:scope > .${STUB_CLASS}`)?.dataset.mutedId ?? null;
}

/**
 * After a press of Show with a pointer: keep the rest of a double-click or double tap from what is
 * under the pointer now. Browsers don't always count its second press as one, so any press soon after
 * and near the first is ignored. Ends with the first other press.
 * @param {MouseEvent} click the press
 */
function ignoreRepeatedPress({ clientX, clientY, timeStamp }) {
  const types = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick'];
  let isIgnored = false;
  const onPress = (event) => {
    const isNear =
      Math.abs(event.clientX - clientX) <= REPEAT_PX &&
      Math.abs(event.clientY - clientY) <= REPEAT_PX;
    const isSoon = event.timeStamp - timeStamp < REPEAT_MS;
    if (event.type === 'pointerdown') isIgnored = isNear && isSoon;
    // A slower double-click too, if the system counts it as one
    else if (event.type === 'mousedown') isIgnored ||= isNear && (isSoon || event.detail > 1);
    if (isIgnored && isNear) {
      event.preventDefault();
      event.stopPropagation();
    } else if (event.type === 'mousedown') {
      types.forEach((type) => window.removeEventListener(type, onPress, true));
    }
  };
  types.forEach((type) => window.addEventListener(type, onPress, true));
}

function createStub() {
  if (!showKeysGuarded) {
    showKeysGuarded = true;
    guardButtonKeys(`.${SHOW_CLASS}`, { once: true });
  }
  const stub = document.createElement('span');
  stub.className = STUB_CLASS;
  for (const part of ['topic', 'author', 'separator']) {
    const span = document.createElement('span');
    span.className = `${STUB_CLASS}-${part}`;
    stub.append(span);
  }
  stub.lastElementChild.textContent = ' · ';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = SHOW_CLASS;
  button.textContent = 'Show';
  // A press with the mouse leaves the focus where it is
  button.addEventListener('mousedown', (event) => event.preventDefault());
  stub.append(button);
  return stub;
}

function fillStub(stub, { id, tag, author, onShow }) {
  const button = stub.querySelector(`.${SHOW_CLASS}`);
  button.onclick = (event) => {
    // 0 for a press with the keyboard
    if (event.detail > 0) ignoreRepeatedPress(event);
    onShow();
  };
  const topic = `Muted: ${tag.name}`;
  const { tooltip } = badgeView([tag]);
  const data = JSON.stringify([id, topic, author, tooltip]);
  if (stub.dataset.mutedLine === data) return;
  stub.dataset.mutedLine = data;
  stub.dataset.mutedId = id;
  stub.title = tooltip;
  stub.querySelector(`.${STUB_CLASS}-topic`).textContent = topic;
  stub.querySelector(`.${STUB_CLASS}-author`).textContent = ` · @${author}`;
  button.setAttribute('aria-label', `Show (${tag.name}, @${author})`);
}

/**
 * Show these lines in place of collapsed posts, and no others. Safe to repeat: it changes nothing
 * that is already right.
 *
 * A line is the last child of the post's row, which style.css shows although its post is hidden: so
 * it moves with the row when the feed is sorted, and goes with it.
 * @param {{row: Element, id: string, tag: object, author: string, onShow: () => void}[]} lines `id`
 *   names the post; `tag` is its Tag
 */
export function updateCollapsedLines(lines) {
  const wantedRows = new Set(lines.map((line) => line.row));
  const stubByRow = new Map();
  for (const stub of stubsOnPage()) {
    const row = stub.parentElement;
    const isWanted = !stubByRow.has(row) && wantedRows.has(row);
    if (isWanted) stubByRow.set(row, stub);
    else stub.remove();
  }
  for (const line of lines) {
    const stub = stubByRow.get(line.row) ?? createStub();
    fillStub(stub, line);
    if (!stub.parentElement) line.row.append(stub);
  }
}

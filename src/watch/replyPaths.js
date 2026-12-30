// Where replies are in their threads, learned from every thread this tab loads. It asks for
// nothing itself. Posts are told apart by their rkey, as everywhere in the script.

import { replyLevelOf } from './reach.js';
import { MAX_KNOWN_REPLIES, MAX_WATCHES } from './watchRecords.js';

/**
 * Most replies remembered; the ones not used for longest go first. As many as all watches can know:
 * with fewer, one round of checks could push out what it learned itself, and the next would take all
 * of it for news.
 */
export const MAX_PATHS = MAX_WATCHES * MAX_KNOWN_REPLIES;

/** By rkey: a reply's URI, that of the post it answers and that of the thread's first post, if known. */
const links = new Map();
let version = 0;
let tellLearned = () => {};

const rkeyOf = (uri) => uri.split('/').pop();
/** The author in a post's URI. */
const didOf = (uri) => uri.split('/')[2];
const uriOrNull = (uri) => (typeof uri === 'string' && uri ? uri : null);

/** @returns {boolean} whether this is news */
function learn(post, parentUri) {
  const uri = uriOrNull(post?.uri);
  if (!uri) return false;
  const reply = post.record?.reply;
  const parent = uriOrNull(reply?.parent?.uri) ?? uriOrNull(parentUri);
  if (!parent) return false;
  const rkey = rkeyOf(uri);
  const before = links.get(rkey);
  const root = uriOrNull(reply?.root?.uri) ?? before?.root ?? null;
  links.delete(rkey);
  links.set(rkey, { uri, parent, root });
  if (links.size > MAX_PATHS) links.delete(links.keys().next().value);
  const isNews = before?.parent !== parent || before.root !== root;
  if (isNews) version++;
  return isNews;
}

/**
 * Be told when something new was learned; one listener at a time.
 * @param {() => void} listener
 */
export function onLearned(listener) {
  tellLearned = listener;
}

/** A number that changes whenever something new is learned. */
export const pathsVersion = () => version;

/**
 * Learn where a post is from its record alone: what it answers, and the thread's first post.
 * @param {object} post PostView
 */
export function learnPost(post) {
  if (learn(post, null)) tellLearned();
}

/**
 * Learn from a loaded thread: its post, those above it and all below.
 * @param {object} thread a getPostThread node
 */
export function learnThread(thread) {
  let isNews = false;
  const learnNode = (post, parentUri) => {
    if (learn(post, parentUri)) isNews = true;
  };
  for (let node = thread; node; node = node.parent) learnNode(node.post, node.parent?.post?.uri);
  const nodes = [thread];
  while (nodes.length > 0) {
    const node = nodes.pop();
    for (const reply of node?.replies ?? []) {
      learnNode(reply?.post, node.post?.uri);
      nodes.push(reply);
    }
  }
  if (isNews) tellLearned();
}

/**
 * The posts above a reply as far as each one's parent is known, from the top, and the first post.
 */
function climb(uri) {
  const path = [];
  const passed = new Set();
  let rkey = uri ? rkeyOf(uri) : '';
  let root = null;
  while (links.has(rkey) && !passed.has(rkey)) {
    passed.add(rkey);
    const link = links.get(rkey);
    // Used now, so not among the first to go
    links.delete(rkey);
    links.set(rkey, link);
    root = link.root ?? root;
    rkey = rkeyOf(link.parent);
    path.unshift({ rkey, uri: link.parent });
  }
  return { path, root };
}

/**
 * The posts known to be above a reply, from the top. Where one on the way isn't known, the thread's
 * first post comes right before those nearer to the reply.
 * @param {string|undefined} uri the reply's; its rkey alone will do
 * @returns {{rkey: string, uri: string}[]} empty if nothing is known, or it isn't a reply
 */
export function pathOf(uri) {
  const { path, root } = climb(uri);
  if (root && path[0].rkey !== rkeyOf(root)) path.unshift({ rkey: rkeyOf(root), uri: root });
  return path;
}

/**
 * The path of a reply below a post, as watches keep it.
 * @param {string|undefined} uri the reply's; its rkey alone will do
 * @param {string} postId the post's rkey
 * @returns {{path: string[], isComplete: boolean, level?: number, replyLevel?: number}|null} null if
 *   the reply isn't known to be below it. `isComplete`: false where some between the two may be
 *   missing; such a path must not be stored, and has no levels: the reply's and that of those to it
 */
export function pathBelow(uri, postId) {
  const keys = pathOf(uri).map(({ rkey }) => rkey);
  const at = keys.indexOf(postId);
  if (at < 0) return null;
  const path = keys.slice(at + 1);
  const known = climb(uri).path;
  const top = known.findIndex(({ rkey }) => rkey === postId);
  if (top < 0) return { path, isComplete: false };
  const author = didOf(known[top].uri);
  const own = links.get(rkeyOf(uri)).uri;
  let level = 1;
  for (const above of known.slice(top + 1))
    level = replyLevelOf(level, didOf(above.uri) === author);
  const replyLevel = replyLevelOf(level, didOf(own) === author);
  return { path, isComplete: true, level, replyLevel };
}

/**
 * Whether every post above a reply is known, up to the thread's first.
 * @param {string} uri the reply's; its rkey alone will do
 * @returns {boolean} also false for one that isn't known to be a reply
 */
export function isPathComplete(uri) {
  const { path, root } = climb(uri);
  return path.length > 0 && (!root || path[0].rkey === rkeyOf(root));
}

// Finds out what posts refer to (their PostFacts), for telling which topics they belong to. Posts
// are looked up in batches, through the user's login or, without an app password, the public API.
// Each is looked up once, or twice if it was dropped to make room.
import { REAL_TIMERS, REAL_VISIBILITY, withTimeout } from '../watch/pollerTools.js';
import { factsOf } from './topicSignals.js';

/** How long to collect posts before looking them up together. */
const COLLECT_MS = 100;
/** The most accounts or posts Bluesky takes in one request. */
const BATCH_SIZE = 25;
const MAX_POSTS = 5000;
/** How long before a failed lookup may be tried again. */
const RETRY_MS = 60 * 1000;
/** How long before a failed login may be tried again. */
const LOGIN_RETRY_MS = 10 * 60 * 1000;

const HANDLE = /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]([a-z0-9-]*[a-z0-9])?$/;
const DID = /^did:[a-z]+:[A-Za-z0-9._:%-]*[A-Za-z0-9._-]$/;
const RKEY = /^[A-Za-z0-9._:~-]{1,512}$/;
const POST_URI = /^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([^/]+)$/;
/** What Bluesky shows for every account whose own handle doesn't work. */
const INVALID_HANDLE = 'handle.invalid';

const isDid = (actor) => actor.startsWith('did:');
/** Handles are the same in any case; DIDs are not. */
const normalizeActor = (actor) => (isDid(actor) ? actor : actor.toLowerCase());

/** The post's address as `{ actor, rkey }`, or null if Bluesky would refuse it. */
function validRef({ actor, rkey }) {
  if (typeof actor !== 'string' || typeof rkey !== 'string' || !RKEY.test(rkey)) return null;
  const normalized = normalizeActor(actor);
  const isValid = isDid(normalized)
    ? DID.test(normalized)
    : HANDLE.test(normalized) && normalized !== INVALID_HANDLE;
  return isValid ? { actor: normalized, rkey } : null;
}

/** The address of the post that starts the thread, if this is its author's own reply; or null. */
function ownThreadRoot({ authorDid, replyRoot }) {
  const [, did, rkey] = replyRoot?.match(POST_URI) ?? [];
  return did && did === authorDid ? validRef({ actor: did, rkey }) : null;
}

/** What is known about posts, and the lookups for more. Without an `api` it makes no requests. */
export class PostFacts {
  /**
   * @param {object} options
   * @param {import('../api.js').BlueskyAPI|object} [options.api] or one from createPublicApi()
   * @param {{setTimeout: Function, clearTimeout: Function, now: () => number}} [options.timers]
   * @param {{isHidden: () => boolean, onChange: Function}} [options.visibility]
   * @param {() => boolean} [options.isWanted] asked before each request; if false, everything
   *   waiting is dropped
   * @param {(uri: string) => boolean} [options.isListed] whether a topic lists the post, so that
   *   it needs no lookup
   */
  constructor({
    api,
    timers = REAL_TIMERS,
    visibility = REAL_VISIBILITY,
    isWanted = () => true,
    isListed = () => false,
  } = {}) {
    this._api = api;
    this._timers = timers;
    this._visibility = visibility;
    this._isWanted = isWanted;
    this._isListed = isListed;
    this._listeners = new Set();
    /** PostFacts by URI, the one learned or used longest ago first. */
    this._facts = new Map();
    /** DID by handle; null if no account has it. */
    this._dids = new Map();
    /** The URIs Bluesky has answered for, whether or not it had the post. */
    this._answered = new Set();
    /** Those of them that were dropped and could be looked up a second time. */
    this._reopened = new Set();
    /** When a lookup last failed (ms), by handle or URI. */
    this._failedAt = new Map();
    this._loginFailedAt = null;
    /** The posts to look up, `{ actor, rkey }` by `actor/rkey`. */
    this._queue = new Map();
    /** The next start of the lookups, `{ id, at }`, or null. */
    this._start = null;
    /** Identifies the lookups in progress, or null; answers for any other are dropped. */
    this._run = null;
    if (api) {
      visibility.onChange(() => {
        if (this._queue.size > 0) this._schedule(0);
      });
    }
  }

  /**
   * @param {string} uri with the author's DID
   * @returns {object|undefined} PostFacts, if known
   */
  get(uri) {
    return this._facts.get(uri);
  }

  /**
   * The same as `get`, and keeps the post from being the next to be dropped when there are too many.
   * @param {string} uri
   * @returns {object|undefined} PostFacts, if known
   */
  use(uri) {
    const facts = this._facts.get(uri);
    if (facts) {
      this._facts.delete(uri);
      this._facts.set(uri, facts);
    }
    return facts;
  }

  /**
   * The URI of a post known by its page's address.
   * @param {{actor: string, rkey: string}} ref `actor` is a handle or DID
   * @returns {string|null} null while the handle's account isn't known
   */
  uriOf({ actor, rkey }) {
    const did = isDid(actor) ? actor : this._dids.get(normalizeActor(actor));
    return did ? `at://${did}/app.bsky.feed.post/${rkey}` : null;
  }

  /**
   * Take in posts that are already at hand, without any request.
   * @param {object[]} postViews PostView[]; anything else in it is skipped
   */
  learn(postViews) {
    const learned = [];
    const dids = new Map();
    for (const view of postViews) {
      const { did, handle } = view?.author ?? {};
      // Placeholders for deleted and blocked posts have no record
      if (!did || !view.record) continue;
      if (handle && handle !== INVALID_HANDLE) dids.set(normalizeActor(handle), did);
      const facts = factsOf(view);
      if (!facts.uri || this._facts.has(facts.uri)) continue;
      this._facts.set(facts.uri, facts);
      learned.push(facts.uri);
    }
    for (const uri of this._facts.keys()) {
      if (this._facts.size <= MAX_POSTS) break;
      this._facts.delete(uri);
      // It may be looked up again, but only once: with more posts on the page than are kept, each
      // lookup would drop another one that is then asked for
      if (!this._reopened.has(uri) && this._answered.delete(uri)) this._reopened.add(uri);
    }
    this._tell([...learned, ...this._setDids(dids)]);
  }

  /**
   * Ask for a post, and if it is its author's own reply, for the post that starts the thread.
   * Does nothing for what is known, waiting or not to be asked for (again) now.
   * @param {{actor: string, rkey: string}} ref `actor` is a handle or DID
   */
  want(ref) {
    const valid = this._api && validRef(ref);
    if (!valid) return;
    this._enqueue(valid);
    if (this._queue.size > 0) this._schedule(COLLECT_MS);
  }

  /**
   * Hear about posts that have become known, or can now be found by their author's handle.
   * @param {(uris: string[]) => void} cb
   * @returns {() => void} stops it
   */
  onLearned(cb) {
    this._listeners.add(cb);
    return () => this._listeners.delete(cb);
  }

  /** Drop everything waiting to be looked up, and any answers still on their way. */
  cancel() {
    this._run = null;
    this._queue.clear();
    this._unschedule();
  }

  _tell(uris) {
    const distinct = [...new Set(uris)];
    if (distinct.length > 0) this._listeners.forEach((cb) => cb(distinct));
  }

  /**
   * Note the accounts of handles.
   * @param {Map<string, string|null>} dids by handle
   * @returns {string[]} the URIs of the known posts by accounts whose handle is new
   */
  _setDids(dids) {
    const found = new Set();
    for (const [handle, did] of dids) {
      if (did && this._dids.get(handle) !== did) found.add(did);
      this._dids.set(handle, did);
    }
    if (found.size === 0) return [];
    return [...this._facts.values()].filter((f) => found.has(f.authorDid)).map((f) => f.uri);
  }

  _failedLately(name) {
    const elapsed = this._timers.now() - this._failedAt.get(name);
    // Negative if the clock was set back: the wait is taken as over, not made longer
    return elapsed >= 0 && elapsed < RETRY_MS;
  }

  /** Whether a post is to be looked up now. */
  _isOpen(ref) {
    if (this._dids.get(ref.actor) === null) return false;
    const uri = this.uriOf(ref);
    if (this._facts.has(uri) || this._answered.has(uri) || this._isListed(uri)) return false;
    return !this._failedLately(ref.actor) && !this._failedLately(uri);
  }

  /** Queue a post if it is to be looked up; if it is known, the root of its thread instead. */
  _enqueue(ref) {
    if (this._isOpen(ref)) {
      this._queue.set(`${ref.actor}/${ref.rkey}`, ref);
      return;
    }
    const facts = this._facts.get(this.uriOf(ref));
    const root = facts && ownThreadRoot(facts);
    if (root && this._isOpen(root)) this._queue.set(`${root.actor}/${root.rkey}`, root);
  }

  /** Take out of the queue what has been answered, listed or has failed, adding roots now called for. */
  _dropSettled() {
    for (const [key, ref] of [...this._queue]) {
      if (this._isOpen(ref)) continue;
      this._queue.delete(key);
      this._enqueue(ref);
    }
  }

  /** Start the lookups after `ms`, or sooner if that was already planned. */
  _schedule(ms) {
    if (this._run || this._visibility.isHidden()) return;
    const at = this._timers.now() + ms;
    if (this._start && this._start.at <= at) return;
    this._unschedule();
    const id = this._timers.setTimeout(() => {
      this._start = null;
      this._lookUp();
    }, ms);
    this._start = { id, at };
  }

  _unschedule() {
    if (this._start) this._timers.clearTimeout(this._start.id);
    this._start = null;
  }

  /** Look up everything waiting, one request at a time, for as long as requests may be made. */
  async _lookUp() {
    const run = {};
    this._run = run;
    let pauseMs = 0;
    this._dropSettled();
    while (this._queue.size > 0) {
      pauseMs = await this._msUntilReady();
      if (this._run !== run) return;
      if (pauseMs > 0) break;
      // Posts may have been learned or listed during a login
      this._dropSettled();
      if (this._queue.size === 0) break;
      await this._requestNext(run);
      if (this._run !== run) return;
      this._dropSettled();
    }
    this._run = null;
    // If the page is hidden, showing it starts them again
    if (this._queue.size > 0) this._schedule(pauseMs);
  }

  /** How long until a request may be made; 0 for now. Logs in if needed. */
  async _msUntilReady() {
    if (!this._isWanted()) {
      this.cancel();
      return Infinity;
    }
    if (this._visibility.isHidden()) return Infinity;
    if (this._api.isRateLimited()) return Math.max(1, this._api.getRateLimitRemaining()) * 1000;
    // With a BlueskyAPI but no session, the agent would ask logged out
    if (this._api.isPublic || this._api.agent?.session) return 0;
    const sinceFailed =
      this._loginFailedAt === null ? Infinity : this._timers.now() - this._loginFailedAt;
    if (sinceFailed >= 0 && sinceFailed < LOGIN_RETRY_MS) return LOGIN_RETRY_MS - sinceFailed;
    try {
      await withTimeout(this._timers, this._api.login());
      if (!this._api.agent?.session) throw new Error('No session');
    } catch (error) {
      console.warn('Login for looking up posts failed:', error);
      this._loginFailedAt = this._timers.now();
      return LOGIN_RETRY_MS;
    }
    // Things may have changed during the login
    return this._msUntilReady();
  }

  /** Make the next request: for the accounts of the first posts waiting, or for the posts. */
  async _requestNext(run) {
    const refs = [...this._queue.values()];
    const next = refs.slice(0, BATCH_SIZE);
    if (next.some((ref) => !this.uriOf(ref))) {
      const actors = refs.filter((ref) => !this.uriOf(ref)).map((ref) => ref.actor);
      await this._resolveHandles(run, [...new Set(actors)].slice(0, BATCH_SIZE));
    } else {
      await this._fetchPosts(run, [...new Set(next.map((ref) => this.uriOf(ref)))]);
    }
  }

  async _resolveHandles(run, handles) {
    const profiles = await this._ask(run, handles, () => this._api.getProfiles(handles));
    if (!profiles) return;
    const answers = new Map(profiles.map((p) => [normalizeActor(p.handle), p.did]));
    // A post learned meanwhile may have told some
    const open = handles.filter((handle) => !this._dids.get(handle));
    this._tell(this._setDids(new Map(open.map((handle) => [handle, answers.get(handle) ?? null]))));
  }

  async _fetchPosts(run, uris) {
    const posts = await this._ask(run, uris, () => this._api.getPosts(uris));
    if (!posts) return;
    uris.forEach((uri) => this._answered.add(uri));
    this.learn(posts);
  }

  /**
   * Make a request for these handles or URIs, noting them as failed if it fails. One stopped by a
   * rate limit doesn't count, so it is made again.
   * @returns {Promise<object[]|null>} null if there is no answer, or none that is still wanted
   */
  async _ask(run, names, request) {
    try {
      const answer = await withTimeout(this._timers, request());
      return this._run === run ? answer : null;
    } catch (error) {
      if (this._run !== run || this._api.isRateLimited()) return null;
      console.warn('Looking up posts failed:', error);
      const nowMs = this._timers.now();
      names.forEach((name) => this._failedAt.set(name, nowMs));
      return null;
    }
  }
}

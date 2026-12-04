/**
 * NSIDs the fake answers without any real behavior, so an unrelated screen doesn't break
 * the run. Anything else the fake doesn't know fails the run (see `unknown` in xrpc.mjs).
 *
 * Most answer `{}`. A few need a neutral shape (a missing array would crash bsky.app), so
 * `HARMLESS_BODIES` holds those. They come from "Suggested harmless allowlist" in ENDPOINTS.md.
 */
export const HARMLESS_BODIES = {
  _health: { version: 'fake' },
  'chat.bsky.convo.getLog': { logs: [], cursor: '0' },
  'chat.bsky.convo.getUnreadCounts': { unreadAcceptedConvos: 0, unreadRequestConvos: 0 },
  'chat.bsky.convo.getConvoAvailability': { canChat: false },
  'tools.ozone.inbox.getUnreadCount': {
    unreadCounts: { accountStatus: 0, reports: 0, subjects: 0, total: 0 },
  },
  'app.bsky.ageassurance.getConfig': { regions: [] },
  'app.bsky.ageassurance.getState': {
    state: { status: 'unknown', access: 'unknown' },
    metadata: { accountCreatedAt: '2025-01-01T00:00:00.000Z' },
  },
  'app.bsky.unspecced.getConfig': { checkEmailConfirmed: false, liveNow: [], topicsEnabled: false },
  'app.bsky.unspecced.getTrends': { trends: [], recIdStr: '0' },
  'app.bsky.labeler.getServices': { views: [] },
  'app.bsky.graph.getSuggestedFollowsByActor': { suggestions: [], recIdStr: '0' },
  'app.bsky.draft.getDrafts': { drafts: [], cursor: '' },
  'app.bsky.feed.getFeedGenerators': { feeds: [] },
  'app.bsky.feed.getFeed': { feed: [] },
};

/** Answered `{}`: telemetry and preference writes nobody looks at. */
const EMPTY = [
  'app.bsky.feed.sendInteractions',
  'app.bsky.actor.putPreferences',
  'app.bsky.notification.registerPush',
  'app.bsky.notification.unregisterPush',
];

export const HARMLESS = new Set([...Object.keys(HARMLESS_BODIES), ...EMPTY]);

/** A fresh copy of the body for a harmless NSID. */
export function harmlessBody(nsid) {
  return JSON.parse(JSON.stringify(HARMLESS_BODIES[nsid] ?? {}));
}

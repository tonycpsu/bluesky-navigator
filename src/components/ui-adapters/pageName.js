// The page's name in the status bar

const NAMES = [
  ['/notifications', 'Notifications'],
  ['/search', 'Explore'],
  ['/settings', 'Settings'],
  ['/messages', 'Messages'],
  ['/lists', 'Lists'],
  ['/feeds', 'Feeds'],
  ['/saved', 'Saved Posts'],
  ['/bookmarks', 'Saved Posts'],
];

/**
 * What the status bar calls the page at `path`. Home has no name.
 * @param {string} [path]
 * @returns {string}
 */
export function pageName(path = window.location.pathname) {
  if (path === '/') return '';
  const [, actor, post] = path.match(/^\/profile\/([^/]+)(\/post\/)?/) ?? [];
  if (actor) {
    // A URL can hold the account's DID, which tells the reader nothing
    const handle = actor.startsWith('did:') ? '' : `@${actor}`;
    if (post) return handle ? `Post by ${handle}` : 'Post';
    return handle ? `Profile: ${handle}` : 'Profile';
  }
  return NAMES.find(([part]) => path.includes(part))?.[1] ?? 'Bluesky';
}

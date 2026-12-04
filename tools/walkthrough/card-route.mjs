import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The title and closing cards: `?title=…&line=…`, filled in by cards/card.html itself. */
export const CARD_PATH = '/__walkthrough/card';
const CARD_HTML = fileURLToPath(new URL('./cards/card.html', import.meta.url));

/**
 * The walkthrough's `extraRoutes` hook for the shared router (fake-bluesky `installRoutes`):
 * answers the card URL on bsky.app with cards/card.html, and returns `undefined` for every
 * other URL. The shared router knows nothing of this path.
 */
export function cardRoute(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'bsky.app') return undefined;
  if (parsed.pathname !== CARD_PATH) return undefined;
  return {
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: fs.readFileSync(CARD_HTML, 'utf8'),
  };
}

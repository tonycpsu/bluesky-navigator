import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyRequest, installRoutes } from '../../fake-bluesky/index.mjs';
import { createWorld } from '../../fake-bluesky/world/world.mjs';
import { CARD_PATH, cardRoute } from '../card-route.mjs';

const CARD_URL = `https://bsky.app${CARD_PATH}?title=Hello&line=World`;

test('the shared router has no card route: the card URL is an ordinary page', () => {
  assert.equal(classifyRequest('https://bsky.app/__walkthrough/card'), 'page');
});

test('cardRoute answers the card URL with cards/card.html, and nothing else', () => {
  const answer = cardRoute(CARD_URL);
  assert.equal(answer.status, 200);
  assert.match(answer.contentType, /^text\/html/);
  assert.match(answer.body, /URLSearchParams\(location\.search\)/);
  assert.equal(cardRoute('https://bsky.app/'), undefined);
  assert.equal(cardRoute('https://bsky.app/__walkthrough/other'), undefined);
  assert.equal(cardRoute('https://example.org/__walkthrough/card'), undefined);
  assert.equal(cardRoute('not a url'), undefined);
});

test('installRoutes serves the card through the walkthrough hook', async () => {
  let handler;
  const context = {
    route: async (pattern, fn) => (handler = fn),
    routeWebSocket: async () => {},
  };
  await installRoutes(
    context,
    {},
    { world: createWorld(), onBlocked: () => {}, extraRoutes: cardRoute }
  );
  let fulfilled;
  await handler({
    request: () => ({ url: () => CARD_URL, method: () => 'GET', headers: () => ({}) }),
    fulfill: async (response) => (fulfilled = response),
  });
  assert.equal(fulfilled.status, 200);
  assert.match(fulfilled.contentType, /^text\/html/);
  assert.match(fulfilled.body, /URLSearchParams\(location\.search\)/);
});

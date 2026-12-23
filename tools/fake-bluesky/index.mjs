// The fake Bluesky: an in-memory invented world, an XRPC fake over it, and the browser pieces
// (request routing, a fake login, the userscript's stand-ins) that put it behind bsky.app.
// See README.md.
export { createFakeBluesky } from './fake/xrpc.mjs';
export {
  installRoutes,
  classifyRequest,
  EXPECTED_ERRORS,
  NO_LOGIN_IDENTIFIER,
} from './browser/route.mjs';
export { sessionInitScript, FAKE_PDS } from './browser/session.mjs';
export { userscriptInitScript, parseHeader } from './browser/userscript.mjs';
export { scriptSettings } from './browser/settings.mjs';
export {
  World,
  WALKTHROUGH_NOW as FAKE_NOW,
  TRENDING_DID,
  timeAgo,
  facet,
  textFacets,
} from './world/world.mjs';
export { worldBuilder } from './world/builders.mjs';

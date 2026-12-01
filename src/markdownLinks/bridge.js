// bridge.js
/* global CustomEvent */
// The userscript side of the page hook: answers each request event with the handler's result.
// Event details are JSON strings so they cross the script manager's sandbox boundary intact.

import { HOOK_REQUEST_EVENT, HOOK_RESPONSE_EVENT } from './pageHook.js';

function toReply(id, result) {
  if (result && typeof result.error === 'string') return { id, error: result.error };
  if (result && typeof result.body === 'string') return { id, body: result.body };
  return { id, error: 'Bluesky Navigator could not prepare this post' };
}

/**
 * @param {Document} doc
 * @param {(body: string) => Promise<{body: string} | {error: string}>} handler
 * @param {(message: string) => void} [onError] called with the message of each refusal (the
 *   request is not sent), so the owner can be told why
 * @returns {() => void} stops the bridge
 */
export function startBridge(doc, handler, onError) {
  const listener = (event) => {
    let msg;
    try {
      msg = JSON.parse(event.detail);
    } catch {
      return;
    }
    if (!msg || typeof msg.body !== 'string') return;

    Promise.resolve()
      .then(() => handler(msg.body))
      .then(
        (result) => toReply(msg.id, result),
        (err) => ({ id: msg.id, error: err && err.message ? err.message : String(err) })
      )
      .then((reply) => {
        doc.dispatchEvent(new CustomEvent(HOOK_RESPONSE_EVENT, { detail: JSON.stringify(reply) }));
        if (reply.error && typeof onError === 'function') onError(reply.error);
      })
      .catch((err) => {
        console.error('[bluesky-navigator] Markdown links bridge failed to answer', err);
      });
  };
  doc.addEventListener(HOOK_REQUEST_EVENT, listener);
  return () => doc.removeEventListener(HOOK_REQUEST_EVENT, listener);
}

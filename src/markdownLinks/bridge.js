// bridge.js
/* global CustomEvent */
// The userscript side of the page hook: answers each request event with the handler's result.
// Event details are JSON strings so they cross the script manager's sandbox boundary intact.

import {
  HOOK_REQUEST_EVENT,
  HOOK_RESPONSE_EVENT,
  HOOK_UPLOAD_EVENT,
  HOOK_UPLOAD_RESULT_EVENT,
} from './pageHook.js';
import { UPLOAD_TIMEOUT_MS } from './card.js';

function toReply(id, result) {
  if (result && typeof result.error === 'string') return { id, error: result.error };
  if (result && typeof result.body === 'string') return { id, body: result.body };
  return { id, error: 'Bluesky Navigator could not prepare this post' };
}

function toUploadResult(msg) {
  if (msg && msg.blob) return { blob: msg.blob };
  return {
    error: msg && typeof msg.error === 'string' ? msg.error : 'upload failed',
    status: msg && typeof msg.status === 'number' ? msg.status : 0,
  };
}

/**
 * @typedef {object} BridgeContext
 * @property {(ms: number) => void} extend restarts the page's wait for this request (capped
 *   by the page at HOOK_MAX_EXTEND_MS)
 * @property {(dataUri: string, mime: string) =>
 *   Promise<{blob: object} | {error: string, status: number}>} uploadBlob uploads an image
 *   with this request's own authorization; never rejects (status 0 on a network error or
 *   timeout)
 */

/**
 * @param {Document} doc
 * @param {(body: string, ctx: BridgeContext) => Promise<{body: string} | {error: string}>} handler
 * @param {(message: string) => void} [onError] called with the message of each refusal (the
 *   request is not sent), so the owner can be told why
 * @returns {() => void} stops the bridge
 */
export function startBridge(doc, handler, onError) {
  const uploads = new Map();
  let uploadSeq = 0;

  const dispatch = (name, detail) =>
    doc.dispatchEvent(new CustomEvent(name, { detail: JSON.stringify(detail) }));

  const uploadListener = (event) => {
    let msg;
    try {
      msg = JSON.parse(event.detail);
    } catch {
      return;
    }
    if (!msg || !uploads.has(msg.uploadId)) return;
    const settle = uploads.get(msg.uploadId);
    uploads.delete(msg.uploadId);
    settle(toUploadResult(msg));
  };

  const makeContext = (id) => ({
    extend(ms) {
      dispatch(HOOK_RESPONSE_EVENT, { id, extendMs: ms });
    },
    uploadBlob(dataUri, mime) {
      return new Promise((resolve) => {
        uploadSeq += 1;
        const uploadId = `up-${uploadSeq}`;
        const timer = setTimeout(() => {
          uploads.delete(uploadId);
          resolve({ error: 'timeout', status: 0 });
        }, UPLOAD_TIMEOUT_MS);
        uploads.set(uploadId, (result) => {
          clearTimeout(timer);
          resolve(result);
        });
        try {
          dispatch(HOOK_UPLOAD_EVENT, { id, uploadId, dataUri, mime });
        } catch (err) {
          uploads.delete(uploadId);
          clearTimeout(timer);
          resolve({ error: err && err.message ? err.message : String(err), status: 0 });
        }
      });
    },
  });

  const listener = (event) => {
    let msg;
    try {
      msg = JSON.parse(event.detail);
    } catch {
      return;
    }
    if (!msg || typeof msg.body !== 'string') return;

    Promise.resolve()
      .then(() => handler(msg.body, makeContext(msg.id)))
      .then(
        (result) => toReply(msg.id, result),
        (err) => ({ id: msg.id, error: err && err.message ? err.message : String(err) })
      )
      .then((reply) => {
        dispatch(HOOK_RESPONSE_EVENT, reply);
        if (reply.error && typeof onError === 'function') onError(reply.error);
      })
      .catch((err) => {
        console.error('[bluesky-navigator] Markdown links bridge failed to answer', err);
      });
  };
  doc.addEventListener(HOOK_REQUEST_EVENT, listener);
  doc.addEventListener(HOOK_UPLOAD_RESULT_EVENT, uploadListener);
  return () => {
    doc.removeEventListener(HOOK_REQUEST_EVENT, listener);
    doc.removeEventListener(HOOK_UPLOAD_RESULT_EVENT, uploadListener);
  };
}

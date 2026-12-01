// The CID of a record as atproto computes it: DAG-CBOR encoding, sha-256, CIDv1, base32.
// bsky.app puts this CID in each later post's reply refs, so a rewritten record needs a new one.
// The record is converted from its JSON form to IPLD first, so a blob ref ({"$link": ...}, as in
// a link card thumbnail or images) is encoded as a CID, the way the PDS and bsky.app encode it.

import { jsonToIpld } from '@atproto/common-web';
import * as dagCbor from '@ipld/dag-cbor';
import { CID } from 'multiformats/cid';
import { sha256 } from 'multiformats/hashes/sha2';

/**
 * @param {object} record a JSON record value (strings, numbers, arrays, objects, {$link},
 *   {$bytes})
 * @returns {Promise<string>} the CIDv1 in base32 ("bafyrei...")
 */
export async function recordCid(record) {
  const bytes = dagCbor.encode(jsonToIpld(record));
  const hash = await sha256.digest(bytes);
  return CID.createV1(dagCbor.code, hash).toString();
}

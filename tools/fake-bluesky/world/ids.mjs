import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
// The TID alphabet (base32-sortable): sorts the same as the numbers it encodes.
const TID_ALPHABET = '234567abcdefghijklmnopqrstuvwxyz';

function digest(key) {
  return createHash('sha256').update(String(key)).digest();
}

function base32(bytes, length) {
  let out = '';
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out.slice(0, length);
}

/** `did:plc:` + 24 chars of [a-z2-7], derived from a name. */
export function didFor(name) {
  return `did:plc:${base32(digest(`did:${name}`), 24)}`;
}

/**
 * A valid CIDv1 (dag-cbor, sha-256) derived from a key: `bafyrei` + 52 chars of [a-z2-7].
 * bsky.app parses CIDs, so the bytes must decode: version, codec, hash type, length, digest.
 */
export function cidFor(key) {
  const bytes = Buffer.concat([Buffer.from([0x01, 0x71, 0x12, 0x20]), digest(`cid:${key}`)]);
  return `b${base32(bytes, 58)}`;
}

/**
 * A valid blob CID (CIDv1, raw codec, sha-256) derived from a key: `bafkrei` + 52 chars.
 * bsky.app checks blob refs strictly and drops posts whose image blobs use another codec.
 */
export function blobCidFor(key) {
  const bytes = Buffer.concat([Buffer.from([0x01, 0x55, 0x12, 0x20]), digest(`blob:${key}`)]);
  return `b${base32(bytes, 58)}`;
}

/** A 13-character TID: microsecond timestamp from `isoTime`, plus `seq` to keep ties apart. */
export function tidFor(seq, isoTime) {
  const micros = BigInt(Date.parse(isoTime)) * 1000n + BigInt(seq % 1000);
  const clock = BigInt(Math.floor(seq / 1000) % 1024);
  const value = (micros << 10n) | clock;
  let out = '';
  for (let i = 12; i >= 0; i--) {
    out += TID_ALPHABET[Number((value >> BigInt(i * 5)) & 31n)];
  }
  return out;
}

/** A 13-character record key that looks like a TID but depends only on `key`. */
export function rkeyFor(key) {
  const bytes = digest(`rkey:${key}`);
  let out = TID_ALPHABET[bytes[0] & 15];
  for (let i = 1; i < 13; i++) out += TID_ALPHABET[bytes[i] & 31];
  return out;
}

/** A stable integer in [0, modulus) derived from `key`. */
export function hashInt(key, modulus) {
  return digest(`int:${key}`).readUInt32BE(0) % modulus;
}

/** Lowercase, URL-safe slug. */
export function slug(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

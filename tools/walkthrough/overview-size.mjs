// The overview's optional size target (`assemble.mjs --overview-max-mib <n>`) and the numbers
// its two-pass encode and the size report work from.

const MIB = 1024 * 1024;
// Smaller than this can't hold a six-minute video at any usable bitrate.
const MIN_MIB = 1;

/**
 * Bytes for `--overview-max-mib <n>`: `undefined` when the flag is absent (no target; the
 * overview keeps its crf encode). Throws on anything but a plain decimal number of MiB, at least 1.
 * @param {string | undefined} value
 */
export function overviewTargetBytes(value) {
  if (value === undefined) return undefined;
  const mib = /^\d+(\.\d+)?$/.test(value) ? Number(value) : NaN;
  if (!(mib >= MIN_MIB)) {
    throw new Error(
      `--overview-max-mib must be a positive decimal number of MiB, at least ${MIN_MIB}, got "${value}"`
    );
  }
  return Math.floor(mib * MIB);
}

/** Average bitrate in kbit/s (1000 bits) of `bytes` over `durationMs`. */
export function kbitPerSecond(bytes, durationMs) {
  return (bytes * 8) / durationMs;
}

/**
 * The bitrate (kbit/s) for the next two-pass try: the first try aims at `targetBytes` over the
 * duration; after a try that came out at `lastBytes` (over the target), the last rate is scaled
 * down by the overshoot with a 3% margin, since x264 lands a few percent off the request.
 */
export function twoPassKbps({ targetBytes, durationMs, lastKbps, lastBytes }) {
  if (lastKbps === undefined) return Math.floor(kbitPerSecond(targetBytes, durationMs));
  return Math.floor((lastKbps * targetBytes * 0.97) / lastBytes);
}

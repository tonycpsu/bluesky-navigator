/**
 * A timestamp in ms, or 0 if there is none or it can't be read.
 * @param {string|null|undefined} timestamp
 * @returns {number}
 */
export function timeOf(timestamp) {
  const t = timestamp ? Date.parse(timestamp) : NaN;
  return isNaN(t) ? 0 : t;
}

// Conditional-visibility check for config fields.

/**
 * @param {Record<string, unknown>} showWhen Required value for each controlling key.
 * @param {(key: string) => unknown} getValue Current value lookup for a key.
 * @returns {boolean} True when every key matches its required value.
 */
export function showWhenMatches(showWhen, getValue) {
  return Object.entries(showWhen).every(([key, required]) => getValue(key) === required);
}

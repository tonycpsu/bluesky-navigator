// Conditional-visibility check for config fields.

/**
 * @param {Record<string, unknown>} showWhen Required value for each controlling key,
 *   or an array of those that will do.
 * @param {(key: string) => unknown} getValue Current value lookup for a key.
 * @returns {boolean} True when every key matches.
 */
export function showWhenMatches(showWhen, getValue) {
  return Object.entries(showWhen).every(([key, required]) =>
    Array.isArray(required) ? required.includes(getValue(key)) : getValue(key) === required
  );
}

// Keep a request ID through network failures, including a reload in the same tab.
/**
 * @param {string | number} venueId
 * @param {string} action
 * @param {unknown} intent
 * @returns {string}
 */
export function floorOperationKey(venueId, action, intent) {
  const slot = `cmd_floor_request:${venueId}:${action}`;
  const signature = JSON.stringify(intent);
  /** @type {{ signature?: string, key?: string } | null} */
  let saved = null;
  try {
    const raw = sessionStorage.getItem(slot);
    if (raw) saved = JSON.parse(raw);
  } catch { /* Storage may be disabled. */ }
  if (saved?.signature === signature && saved.key) return saved.key;
  const key = crypto.randomUUID();
  try { sessionStorage.setItem(slot, JSON.stringify({ signature, key })); } catch { /* Use the key for this request. */ }
  return key;
}

/**
 * @param {string | number} venueId
 * @param {string} action
 */
export function finishFloorOperation(venueId, action) {
  try { sessionStorage.removeItem(`cmd_floor_request:${venueId}:${action}`); } catch { /* Storage may be disabled. */ }
}

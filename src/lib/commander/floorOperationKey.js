// Keep a request ID through network failures, including a reload in the same tab.
export function floorOperationKey(venueId, action, intent) {
  const slot = `cmd_floor_request:${venueId}:${action}`;
  const signature = JSON.stringify(intent);
  let saved;
  try { saved = JSON.parse(sessionStorage.getItem(slot)); } catch { /* Storage may be disabled. */ }
  if (saved?.signature === signature && saved.key) return saved.key;
  const key = crypto.randomUUID();
  try { sessionStorage.setItem(slot, JSON.stringify({ signature, key })); } catch { /* Use the key for this request. */ }
  return key;
}

export function finishFloorOperation(venueId, action) {
  try { sessionStorage.removeItem(`cmd_floor_request:${venueId}:${action}`); } catch { /* Storage may be disabled. */ }
}

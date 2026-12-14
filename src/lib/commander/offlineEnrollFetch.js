/**
 * Enrollment submit wrapper for the offline desk (2026-12-13).
 *
 * Online it is commanderFetch. Offline (or when the request never reached
 * the network) a CASH enrollment is saved on this device by offlineDesk.js
 * under the same operation ID, without ID numbers, ID images or the PIN, and
 * replays when the connection returns; the server dedupes on that ID, so it
 * can never enroll or charge twice. Card enrollments, and clubs that require
 * ID images, are refused offline with a plain message.
 */
import { commanderFetch } from './commanderFetch';

function answer(status, json) {
  return { ok: status < 300, status, json: async () => json, clone() { return this; } };
}

async function saveOffline(init, options) {
  let body = null;
  try { body = JSON.parse(init?.body || 'null'); } catch { body = null; }
  const { queueOfflineEnrollment } = await import('./offlineDesk');
  const result = await queueOfflineEnrollment(body, { requireIdImages: Boolean(options.requireIdImages) });
  if (!result.ok) return answer(409, { success: false, error: result.error });
  try { options.onQueued?.(); } catch { /* the modal may already be closed */ }
  return answer(202, { success: false, queued_offline: true, error: 'Saved Offline: Enrollment Will Sync When Reconnected. Re-Scan ID On Next Visit.' });
}

export async function enrollFetch(url, init, options = {}) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return saveOffline(init, options);
  try {
    return await commanderFetch(url, init);
  } catch (err) {
    if (err?.name === 'TypeError') return saveOffline(init, options);
    throw err;
  }
}

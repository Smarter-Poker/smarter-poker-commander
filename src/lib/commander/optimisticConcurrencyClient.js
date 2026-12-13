/**
 * Client-side optimistic concurrency (CAS 409 CONCURRENT_MODIFICATION) helpers.
 * Pure browser-safe utility shared across Promotions, High Hands, and Comps UIs.
 */

export function isConcurrentModificationResponse(res, json) {
  if (!res || res.status !== 409) return false;
  const code = String(json?.code || json?.error?.code || '').trim().toUpperCase();
  return code === 'CONCURRENT_MODIFICATION';
}

export function concurrentModificationMessage(json, resourceLabel = 'This Record') {
  const serverMsg = typeof json?.error === 'string'
    ? json.error.trim()
    : (typeof json?.error?.message === 'string' ? json.error.message.trim() : '');
  if (serverMsg) return serverMsg;
  return `${resourceLabel} Was Modified By Another Staff Member. Refreshing Latest Data.`;
}

export default {
  isConcurrentModificationResponse,
  concurrentModificationMessage,
};

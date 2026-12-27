/**
 * Dead Browser Web-Push Endpoint Auto-Pruning Helper (P3-11)
 *
 * Detects permanently dead/unsubscribed Web Push endpoints (HTTP 404 Not Found
 * and HTTP 410 Gone per RFC 8030 Section 5.2) and deactivates/prunes them from
 * `commander_push_subscriptions` and `commander_venue_settings`.
 */
import { patchDeskKeyIfUnchanged } from './deskCustomizationWrite';

export const PRUNABLE_PUSH_STATUS_CODES = Object.freeze([404, 410]);
const PRUNABLE_SET = new Set(PRUNABLE_PUSH_STATUS_CODES);

/**
 * True strictly when a Web Push delivery error or HTTP response indicates the
 * subscription endpoint is permanently dead (`404 Not Found` or `410 Gone`).
 * Transient failures (`429`, `500`, `502`, `503`, network timeouts) return `false`.
 */
export function shouldPrunePushError(errOrResult) {
  if (errOrResult == null) return false;
  if (typeof errOrResult === 'number') {
    return PRUNABLE_SET.has(errOrResult);
  }
  if (typeof errOrResult === 'object') {
    const candidateStatus =
      errOrResult.status
      ?? errOrResult.statusCode
      ?? errOrResult.httpStatus
      ?? errOrResult?.response?.status
      ?? errOrResult?.response?.statusCode;
    if (typeof candidateStatus === 'number' && PRUNABLE_SET.has(candidateStatus)) {
      return true;
    }
    if (typeof candidateStatus === 'string' && /^\d{3}$/.test(candidateStatus.trim())) {
      return PRUNABLE_SET.has(Number(candidateStatus.trim()));
    }
    if (errOrResult.expired === true && (candidateStatus == null || PRUNABLE_SET.has(Number(candidateStatus)))) {
      return true;
    }
    const msg = typeof errOrResult.message === 'string' ? errOrResult.message : '';
    if (/\b(?:status(?:\s+code)?|http)\s*[:=]?\s*(404|410)\b/i.test(msg)) {
      return true;
    }
  }
  return false;
}

function isEndpointUrl(val) {
  return typeof val === 'string' && /^https?:\/\//i.test(val.trim());
}

/**
 * Deactivates dead Web Push subscription row(s) in `commander_push_subscriptions`
 * by row ID or endpoint URL, and optionally prunes `commander_venue_settings`
 * `tc_config.push_subscriptions` when `options.venueId` is provided.
 */
export async function pruneDeadPushSubscription(supabase, endpointOrId, options = {}) {
  if (!supabase || endpointOrId == null) {
    return { pruned: 0, skipped: true };
  }

  const rawItems = Array.isArray(endpointOrId) ? endpointOrId : [endpointOrId];
  const ids = [];
  const endpoints = [];
  const hashesOrEndpoints = new Set();

  for (const item of rawItems) {
    if (item == null) continue;
    if (typeof item === 'object') {
      if (item.id != null && String(item.id).trim()) {
        ids.push(item.id);
      }
      if (typeof item.endpoint === 'string' && item.endpoint.trim()) {
        const ep = item.endpoint.trim();
        if (!item.id) endpoints.push(ep);
        hashesOrEndpoints.add(ep);
      }
      if (typeof item.endpoint_hash === 'string' && item.endpoint_hash.trim()) {
        hashesOrEndpoints.add(item.endpoint_hash.trim());
      }
      continue;
    }
    const str = String(item).trim();
    if (!str) continue;
    if (isEndpointUrl(str)) {
      endpoints.push(str);
      hashesOrEndpoints.add(str);
    } else {
      ids.push(item);
      hashesOrEndpoints.add(str);
    }
  }

  let pruned = 0;
  const nowIso = new Date().toISOString();

  if (ids.length > 0) {
    try {
      const query = supabase
        .from('commander_push_subscriptions')
        .update({ is_active: false, updated_at: nowIso });
      const { error } = ids.length === 1 && typeof query.eq === 'function' && typeof query.in !== 'function'
        ? await query.eq('id', ids[0])
        : await query.in('id', ids);
      if (!error) {
        pruned += ids.length;
      } else {
        console.warn('[webPushPruner] Failed to deactivate push subscription IDs:', error.message || error);
      }
    } catch (err) {
      console.warn('[webPushPruner] Table ID prune warning:', err?.message || err);
    }
  }

  if (endpoints.length > 0) {
    try {
      const query = supabase
        .from('commander_push_subscriptions')
        .update({ is_active: false, updated_at: nowIso });
      const { error } = endpoints.length === 1 && typeof query.eq === 'function'
        ? await query.eq('endpoint', endpoints[0])
        : await query.in('endpoint', endpoints);
      if (!error) {
        pruned += endpoints.length;
      } else {
        console.warn('[webPushPruner] Failed to deactivate push subscription endpoints:', error.message || error);
      }
    } catch (err) {
      console.warn('[webPushPruner] Table endpoint prune warning:', err?.message || err);
    }
  }

  const venueId = options?.venueId ?? null;
  if (venueId && hashesOrEndpoints.size > 0) {
    try {
      const { data: settingsRow, error: readErr } = await supabase
        .from('commander_venue_settings')
        .select('venue_id, desk_customization, updated_at')
        .eq('venue_id', venueId)
        .maybeSingle();
      if (!readErr && settingsRow) {
        const desk = settingsRow.desk_customization && typeof settingsRow.desk_customization === 'object'
          ? settingsRow.desk_customization
          : {};
        const tcConfig = desk.tc_config && typeof desk.tc_config === 'object' ? desk.tc_config : {};
        const subs = Array.isArray(tcConfig.push_subscriptions) ? tcConfig.push_subscriptions : [];
        const remaining = subs.filter(
          (s) => !hashesOrEndpoints.has(s?.endpoint_hash) && !hashesOrEndpoints.has(s?.endpoint)
        );
        if (remaining.length < subs.length) {
          const patchRes = await patchDeskKeyIfUnchanged(supabase, {
            venueId,
            readRow: settingsRow,
            path: ['tc_config', 'push_subscriptions'],
            value: remaining,
          });
          if (!patchRes?.error && !patchRes?.conflict) {
            pruned += subs.length - remaining.length;
          }
        }
      }
    } catch (err) {
      console.warn('[webPushPruner] Venue settings prune warning:', err?.message || err);
    }
  }

  return { pruned, skipped: false };
}

export default {
  PRUNABLE_PUSH_STATUS_CODES,
  shouldPrunePushError,
  pruneDeadPushSubscription,
};

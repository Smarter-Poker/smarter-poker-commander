/**
 * The parts of cashierFlow.js that only on-demand Cashier code uses: the deep
 * link and the message expiry. Kept out of the page's first load (2026-12-24).
 * Do not import this file from pages/commander/cashier.js.
 */
import { flowNeedsClubFeatures } from './cashierFlow';

/* ------------------------------------------------------------------ */
/* (d) Deep link                                                       */
/* ------------------------------------------------------------------ */

const DEEP_LINK_ACTION_FLOW = Object.freeze({
  addtime: 'addtime',
  buy_time: 'addtime',
  membership: 'membership',
  cashout: 'cash_out',
  register_tournament: 'register_tournament',
});

const first = (value) => (Array.isArray(value) ? value[0] : value);

/**
 * `?action=<addtime|buy_time|membership|cashout|register_tournament>&member_id=<id>`
 * into one intent. The member id is the only identity a link carries; a link
 * never carries a name. A link that names only the member selects that player
 * and opens nothing. No member id means there is nothing to do (null).
 */
export function parseCashierDeepLink(query) {
  const source = query && typeof query === 'object' ? query : {};
  const rawId = first(source.member_id) || first(source.memberId);
  const memberId = typeof rawId === 'string' ? rawId.trim() : '';
  if (!memberId || memberId.length > 128) return null;
  const rawAction = first(source.action);
  const action = typeof rawAction === 'string' ? rawAction.trim() : '';
  const flow = Object.prototype.hasOwnProperty.call(DEEP_LINK_ACTION_FLOW, action) ? DEEP_LINK_ACTION_FLOW[action] : null;
  return Object.freeze({
    memberId,
    action: action || null,
    flow,
    needsClubFeatures: flowNeedsClubFeatures(flow),
  });
}

/** Drop the successes whose time is up. Errors and warnings are never expired. */
export function expireCashierMessages(stack, now = Date.now()) {
  const current = Array.isArray(stack) ? stack : [];
  const next = current.filter((item) => item.expiresAt == null || item.expiresAt > now);
  return next.length === current.length ? current : next;
}

/** When the next success clears, or null when nothing is waiting to clear. */
export function nextCashierMessageExpiry(stack) {
  let soonest = null;
  for (const item of Array.isArray(stack) ? stack : []) {
    if (item.expiresAt != null && (soonest === null || item.expiresAt < soonest)) soonest = item.expiresAt;
  }
  return soonest;
}

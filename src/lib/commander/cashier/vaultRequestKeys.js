// @ts-check
/**
 * One key per press for the vault's money records (2026-12-23).
 *
 * Markers, repayments and drop counts live inside one settings document that is
 * saved whole, so the key is stored on the record it made: the record and the
 * proof that it was made cannot be saved apart.
 */
const KEY_PATTERN = /^[A-Za-z0-9_.:-]{8,200}$/;
export const VAULT_KEYED_ACTIONS = new Set(['issue_marker', 'repay_marker', 'reconcile_drop']);

export function readVaultRequestKey(req) {
  const raw = req?.headers?.['x-idempotency-key'] ?? req?.body?.idempotency_key;
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (raw === undefined || raw === null || value === '') return { key: null, invalid: false };
  return KEY_PATTERN.test(value) ? { key: value, invalid: false } : { key: null, invalid: true };
}

const text = (value) => String(value ?? '').trim();
const cents = (value) => Math.round((Number(value) || 0) * 100);

/** What makes two presses the same entry. A PIN or a note typed again does not. */
function requestFingerprint(action, body) {
  if (action === 'issue_marker') {
    return [text(body.member_id ?? body.memberId), text(body.player_name ?? body.playerName).toLowerCase(),
      cents(body.requested_amount_usd ?? body.requestedAmountUsd ?? body.amount_usd ?? body.amount)].join('|');
  }
  if (action === 'repay_marker') {
    return [text(body.marker_id ?? body.markerId),
      cents(body.amount_usd ?? body.repayment_amount_usd ?? body.repaymentAmountUsd ?? body.amount),
      text(body.payment_method ?? body.paymentMethod ?? 'cash').toLowerCase()].join('|');
  }
  return [text(body.table_number ?? body.tableNumber), text(body.shift_label ?? body.shiftLabel),
    cents(body.expected_table_drop_usd ?? body.expectedTableDropUsd), cents(body.counted_drop_usd ?? body.countedDropUsd)].join('|');
}

/** The record an earlier send of this key made: `{ same, record }`, or null. */
export function findVaultReplay({ key, action, body, drops, markers }) {
  if (!key || !VAULT_KEYED_ACTIONS.has(action)) return null;
  const answer = (made, record) => ({ same: made.request_action === action && made.request_of === requestFingerprint(action, body), record });
  for (const marker of markers || []) {
    if (marker?.request_key === key) return answer(marker, { marker });
    const repayment = (marker?.repayments || []).find((entry) => entry?.request_key === key);
    if (repayment) return answer(repayment, { marker, repayment });
  }
  const reconciliation = (drops || []).find((drop) => drop?.request_key === key);
  return reconciliation ? answer(reconciliation, { reconciliation }) : null;
}

/** Puts the key on the record this request is about to save. */
export function stampVaultRequest({ key, action, body, nextDrops, nextMarkers, responseExtras }) {
  if (!key || !VAULT_KEYED_ACTIONS.has(action)) return;
  const stamp = { request_key: key, request_action: action, request_of: requestFingerprint(action, body) };
  if (action === 'reconcile_drop') nextDrops[0] = { ...nextDrops[0], ...stamp };
  else if (action === 'issue_marker') nextMarkers[0] = { ...nextMarkers[0], ...stamp };
  else {
    const at = nextMarkers.findIndex((marker) => String(marker.id) === String(responseExtras.marker?.id));
    if (at < 0) return;
    const repayments = [...(nextMarkers[at].repayments || [])];
    repayments[repayments.length - 1] = { ...repayments[repayments.length - 1], ...stamp };
    nextMarkers[at] = { ...nextMarkers[at], repayments };
    responseExtras.repayment = repayments[repayments.length - 1];
  }
}

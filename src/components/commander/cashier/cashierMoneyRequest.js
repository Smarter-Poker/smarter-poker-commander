/**
 * A money request whose answer was lost, sent again exactly as it was
 * (2026-12-23).
 *
 * "Retry Same Attempt" used to run the whole action again: it read whatever
 * player, amount and payment were on the screen by then, and took a new key if
 * the old one had been let go. The request is now frozen when it is first sent
 * (address, headers, body and key in one object) and only that object is resent.
 */
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, readJson } from '../../../lib/commander/apiShape';
import { ATTEMPT_UNKNOWN_TEXT } from '../../../lib/commander/moneyAttempt';
import { extractErrorMessage, loadCashierUtils } from './cashierPageBasics';

/** The request as text. Nothing on the screen can change it afterwards. */
export function freezeMoneyRequest({ url, headers, body }) {
  return Object.freeze({ url, method: 'POST', headers: Object.freeze({ ...headers }), body: JSON.stringify(body) });
}

/** Does the server have this operation? true, false, or undefined when it cannot say. */
export async function askWhetherRecorded(venueId, key) {
  try {
    const res = await commanderFetch(`/api/commander/cashier?venue_id=${encodeURIComponent(venueId)}&attempt_key=${encodeURIComponent(key)}`, {});
    const json = await readJson(res);
    return apiFailed(res, json) ? undefined : apiData(json).recorded;
  } catch {
    return undefined;
  }
}

/**
 * Resends a frozen attempt: `{ outcome: 'recorded' | 'refused' | 'unknown' }`.
 * A refused retry does not say what became of the first send (an approval can
 * expire in between), so the server is asked by the key before it is let go.
 */
export async function resendMoneyAttempt(attempt, { venueId }) {
  let res = null;
  let json = null;
  let recordedNow = false;
  try {
    res = await commanderFetch(attempt.request.url, {
      method: attempt.request.method, headers: { ...attempt.request.headers }, body: attempt.request.body,
    });
    json = await readJson(res);
    recordedNow = res.ok && json?.success === true;
  } catch { /* no answer again */ }
  if (recordedNow) return { outcome: 'recorded', json, transaction: apiData(json) };
  const status = res?.status ?? 0;
  if (status < 400 || status >= 500 || status === 408 || status === 429) return { outcome: 'unknown' };
  const recorded = await askWhetherRecorded(venueId, attempt.key);
  if (recorded === true) return { outcome: 'recorded', json: null, transaction: null };
  return recorded === false ? { outcome: 'refused', message: extractErrorMessage(json, 'Transaction Failed') } : { outcome: 'unknown' };
}

/** Retry Same Attempt: resends the frozen request, then settles the page by its answer. */
export async function retryMoneyAttempt(attempt, {
  venueId, attempts, setMessage, clearAttempt, attemptRecorded, setSelectedPlayer, receiptOptions, onPrintFailed,
}) {
  const result = await resendMoneyAttempt(attempt, { venueId });
  if (result.outcome === 'unknown') {
    setMessage({ type: 'error', text: ATTEMPT_UNKNOWN_TEXT });
    return;
  }
  if (result.outcome === 'refused') {
    attempts.confirm(attempt.key);
    if (attempt.slotKey) {
      try { sessionStorage.removeItem(attempt.slotKey); } catch { /* ignore */ }
    }
    clearAttempt(attempt.key);
    setMessage({ type: 'error', text: result.message });
    return;
  }
  attemptRecorded(attempt);
  const { json, transaction } = result;
  if (json?.prepaid_settled) {
    setSelectedPlayer?.((prev) => (prev?.id === json.prepaid_member_id ? { ...prev, time_balance_minutes: json.prepaid_balance } : prev));
  } else if (json?.membership_settled) {
    setSelectedPlayer?.((prev) => (prev?.id === json.membership_member_id ? { ...prev, ...json.membership } : prev));
  }
  if (!transaction?.id || transaction.voided_at) return;
  // Recorded already: a receipt that will not print is offered again, never the sale.
  const printTx = { ...transaction, ...attempt.receipt, split_transactions: json.split_transactions };
  let printed = false;
  try {
    const { autoPrintThermalReceipt } = await loadCashierUtils();
    printed = await autoPrintThermalReceipt(printTx, receiptOptions);
  } catch { /* offered again below */ }
  onPrintFailed?.(printed ? null : printTx);
}

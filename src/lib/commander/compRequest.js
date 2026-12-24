/**
 * One key per comp, from the first press to the last retry (2026-12-23).
 *
 * The Comps page made a key each time its PIN window opened, and saved a comp
 * whose connection dropped in the offline queue under that key. "Try Again" then
 * opened a new window with a new key, so the comp was posted once by the press
 * and once more by the queue. The key now belongs to the comp itself (who, how
 * much, what for): a press that matches a queued comp sends the queued key, and
 * a success takes the queued copy away.
 */
import { commanderFetch } from './commanderFetch';
import { readJson } from './apiShape';
import { createMoneyAttempts } from './moneyAttempt';
import { sendMoneyAttempt } from './moneyAttemptSend';
import { enqueuePendingAction, isNetworkWriteError, listPendingActions, removePendingAction } from './offlineActionQueue';
import { generateCashierUuid } from '../../components/commander/cashier/cashierPageBasics';

// Module scope: closing a window or leaving the page does not lose the key.
const attempts = createMoneyAttempts(() => `comp_${generateCashierUuid()}`);

const INTENT_FIELDS = [
  'member_id', 'amount', 'type', 'comp_category', 'redemption_type', 'description', 'reason', 'notes', 'location',
  'membership_days', 'time_minutes', 'table_number', 'seat_number',
];

/** What the comp is. Who approved it, and with which session, is not part of it. */
function compParts(venueId, url, body) {
  return [String(venueId ?? ''), url, ...INTENT_FIELDS.map((field) => (body?.[field] === undefined || body[field] === null ? '' : String(body[field])))];
}

/**
 * Sends one comp. `offlineLabel` saves it to the offline queue when the
 * connection is down. `{ ok, known, status, json, savedOffline }`: not known
 * means it may have been recorded, and sending the same comp again is safe.
 */
export async function sendCompRequest({ venueId, url, headers = {}, body, offlineLabel = '', fetchImpl = commanderFetch }) {
  const parts = compParts(venueId, url, body);
  const same = JSON.stringify(parts);
  const queued = listPendingActions(venueId)
    .find((item) => item.url === url && JSON.stringify(compParts(venueId, url, item.body)) === same) || null;
  if (queued) attempts.adopt(parts, queued.idempotencyKey);

  const result = await sendMoneyAttempt(attempts, parts, async (key) => {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers, 'Idempotency-Key': key },
      body: JSON.stringify({ ...body, idempotency_key: key }),
    });
    return { res, json: await readJson(res) };
  });
  if (result.ok && queued) removePendingAction(venueId, queued.id);

  let savedOffline = false;
  if (offlineLabel && result.error && isNetworkWriteError(result.error)) {
    savedOffline = Boolean(enqueuePendingAction(venueId, {
      url, method: 'POST', headers, body: { ...body, idempotency_key: result.key }, idempotencyKey: result.key, label: offlineLabel,
    }));
    // The queue holds the key now. Once it is retried or discarded there, the
    // same comp given again is a new one.
    if (savedOffline) attempts.confirm(result.key);
  }
  return { ...result, savedOffline };
}

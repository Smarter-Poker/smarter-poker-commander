/**
 * Refunds for tournament money taken before the event started
 * (2026-12-07 QA sweep, tester B, venue 3707).
 *
 * Cancelling an event, or a staff unregister, marked rows cancelled but left
 * every buy-in in commander_cash_transactions live, so close-day and every
 * drawer report kept counting money the cage had handed back. A refund here
 * VOIDS the buy-in rows (voided_at / voided_by / void_reason), which is how
 * close-day, period metrics and the compliance guard already recognise money
 * that did not stay in the room. Nothing is deleted.
 *
 * Only for money taken before play: once cards are in the air a cancellation
 * is a pool decision (TDA), not an automatic refund.
 */
import { readAllPages } from './pagedRead';

export const PRE_START_STATUSES = ['scheduled', 'registration', 'registering'];

export function isPreStart(status) {
  return PRE_START_STATUSES.includes(String(status || '').toLowerCase());
}

const isEntryMoney = (r) => Boolean(r) && (r.type === 'buy_in' || r.type === 'add_on');

/**
 * The entry a cage row was taken for, from the two links every writer leaves:
 * the registration charge key (a buy-in paid in several ways has one numbered
 * row for each), or "(ID: <entry>)" closing the note. Null when
 * the row names no entry.
 */
export function entryIdOfCageRow(row) {
  const key = String(row?.idempotency_key || '').match(/^tournament_register:([0-9a-z-]+)(?::[0-9]+)?$/i);
  if (key) return key[1].toLowerCase();
  const note = String(row?.notes || '').match(/\(ID: ([0-9a-z-]+)\)\s*$/i);
  return note ? note[1].toLowerCase() : null;
}

/**
 * Rows to void: every live buy-in/add-on of the event, or, with entryId, only
 * the rows taken for that entry. Never matched by player name (2026-12-18):
 * two people with one name in one event had each other's buy-in voided.
 */
export function pickRefundRows(rows, entryId = null) {
  const live = (rows || []).filter((r) => isEntryMoney(r) && !r.voided_at);
  if (!entryId) return live;
  return live.filter((r) => entryIdOfCageRow(r) === String(entryId).toLowerCase());
}

async function readEventCageRows(db, { tournamentId, venueId }) {
  const { rows } = await readAllPages(
    () => db
      .from('commander_cash_transactions')
      .select('id, type, amount, player_name, created_at, voided_at, void_reason, notes, idempotency_key')
      .eq('tournament_id', tournamentId)
      .eq('venue_id', venueId),
    { maxRows: 50000 }
  );
  return rows;
}

/**
 * The cage rows a refund would void, read without changing anything, so a
 * caller can judge the amount (dual custody) before the void (lane CMD-C,
 * 2026-12-10). Throws when the ledger cannot be read.
 */
export async function findTournamentRefundRows(db, { tournamentId, venueId, entryId = null }) {
  return pickRefundRows(await readEventCageRows(db, { tournamentId, venueId }), entryId);
}

export const UNREGISTER_REFUND_REASON = 'Registration Cancelled Before Start';

/**
 * Everything a staff cancellation has to know about one entry's money:
 *   live      rows still in the drawer, to void;
 *   returned  rows an earlier attempt of this same cancellation already voided
 *             (it stopped before the entry was cancelled), so a retry reports
 *             the refund instead of "nothing to refund";
 *   unlinked  live buy-ins under the same name that name no entry. They may or
 *             may not be this player's, so they are never voided, only reported.
 */
export async function readEntryRefund(db, { tournamentId, venueId, entry }) {
  const rows = await readEventCageRows(db, { tournamentId, venueId });
  const id = String(entry.id).toLowerCase();
  const name = String(entry.player_name || '').trim().toLowerCase();
  return {
    live: pickRefundRows(rows, id),
    returned: rows.filter((r) => isEntryMoney(r) && r.voided_at && entryIdOfCageRow(r) === id
      && String(r.void_reason || '').startsWith(UNREGISTER_REFUND_REASON)),
    unlinked: name ? pickRefundRows(rows).filter((r) => entryIdOfCageRow(r) === null
      && String(r.player_name || '').trim().toLowerCase() === name) : [],
  };
}

export function sumRows(rows) {
  return Math.round((rows || []).reduce((s, r) => s + (Number(r.amount) || 0), 0) * 100) / 100;
}

/** Void the given live cage rows. Returns what was voided. */
export async function voidCageRows(db, { rows, venueId, staffId = null, reason }) {
  if (!rows.length) return { voided_count: 0, refunded_amount: 0 };
  const nowIso = new Date().toISOString();
  const voidReason = String(reason || 'Tournament Refund').slice(0, 200);
  const ids = rows.map((r) => r.id);
  for (let i = 0; i < ids.length; i += 200) {
    const { error } = await db
      .from('commander_cash_transactions')
      .update({ voided_at: nowIso, voided_by: staffId || null, void_reason: voidReason })
      .in('id', ids.slice(i, i + 200))
      .eq('venue_id', venueId)
      .is('voided_at', null);
    if (error) throw error;
  }
  return { voided_count: rows.length, refunded_amount: sumRows(rows) };
}

/** Cancelling a whole event before it starts: every live buy-in goes back. */
export async function refundTournamentMoney(db, { tournamentId, venueId, staffId = null, reason }) {
  const rows = await findTournamentRefundRows(db, { tournamentId, venueId });
  return voidCageRows(db, { rows, venueId, staffId, reason });
}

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

/** Rows to void: every live buy-in/add-on, or one player's most recent buy-in. */
export function pickRefundRows(rows, playerName) {
  const live = (rows || []).filter((r) => r && !r.voided_at && (r.type === 'buy_in' || r.type === 'add_on'));
  if (!playerName) return live;
  const name = String(playerName).trim().toLowerCase();
  const mine = live
    .filter((r) => r.type === 'buy_in' && String(r.player_name || '').trim().toLowerCase() === name)
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  return mine.slice(0, 1);
}

/**
 * The cage rows a refund would void, read without changing anything, so a
 * caller can judge the amount (dual custody) before the void (lane CMD-C,
 * 2026-12-10). Throws when the ledger cannot be read.
 */
export async function findTournamentRefundRows(db, { tournamentId, venueId, playerName = null }) {
  const { rows } = await readAllPages(
    () => db
      .from('commander_cash_transactions')
      .select('id, type, amount, player_name, created_at, voided_at')
      .eq('tournament_id', tournamentId)
      .eq('venue_id', venueId),
    { maxRows: 50000 }
  );
  return pickRefundRows(rows, playerName);
}

export async function refundTournamentMoney(db, { tournamentId, venueId, playerName = null, staffId = null, reason }) {
  const targets = await findTournamentRefundRows(db, { tournamentId, venueId, playerName });
  if (targets.length === 0) return { voided_count: 0, refunded_amount: 0 };
  const nowIso = new Date().toISOString();
  const voidReason = String(reason || 'Tournament Refund').slice(0, 200);
  const targetIds = targets.map((r) => r.id);
  for (let i = 0; i < targetIds.length; i += 200) {
    const chunk = targetIds.slice(i, i + 200);
    const { error: upErr } = await db
      .from('commander_cash_transactions')
      .update({ voided_at: nowIso, voided_by: staffId || null, void_reason: voidReason })
      .in('id', chunk)
      .eq('venue_id', venueId)
      .is('voided_at', null);
    if (upErr) throw upErr;
  }
  const refunded = targets.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  return { voided_count: targets.length, refunded_amount: Math.round(refunded * 100) / 100 };
}

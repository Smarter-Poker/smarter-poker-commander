/**
 * Was this rebuy / add-on already charged? (2026-12-14)
 *
 * commander_txn_tournament_rebuy / _addon replay a resubmitted idempotency key:
 * they return the ORIGINAL cash row with success and move no chips or money.
 * But the routes ran their friendly pre-checks first ("Maximum Rebuys Reached",
 * "Already Taken Their Add-On"), so a double-tap or network retry of a charge
 * that went through answered with an error and the cashier could collect again.
 * Found by the tournament rehearsal. A key already on a cash row for this
 * tournament skips the pre-checks and goes straight to the RPC's replay.
 * A failed lookup answers false: the pre-checks run and the RPC still decides.
 * The key must sit on a paid, un-voided charge of the same kind for the same
 * entry; anything else answers false.
 */
import { noteBody } from './cashMemberTag';

const KIND_NOTE = { rebuy: /^Tournament Rebuy:/i, addon: /^Tournament Add-?on:/i };

export async function isReplayedTournamentCharge(supabase, { tournamentId, entryId, kind, idempotencyKey }) {
  if (!idempotencyKey || !tournamentId || !entryId || !KIND_NOTE[kind]) return false;
  try {
    const { data, error } = await supabase
      .from('commander_cash_transactions')
      .select('id, amount, notes, voided_at')
      .eq('tournament_id', tournamentId)
      .eq('idempotency_key', idempotencyKey)
      .limit(1)
      .maybeSingle();
    if (error || !data?.id) return false;
    // Only a PAID, un-voided charge of the same kind for this same player
    // counts as "already charged". A free (0) rebuy moves no money, so its key
    // proves nothing, and a key from another player's charge never unlocks
    // this player's pre-checks (independent review of PR #619).
    const notes = String(data.notes || '');
    if (data.voided_at) return false;
    if (!(Number(data.amount) > 0)) return false;
    // The member tag leads a tagged note; the kind is read from what follows it.
    if (!KIND_NOTE[kind].test(noteBody(notes))) return false;
    return notes.includes(`(ID: ${entryId})`);
  } catch {
    return false;
  }
}

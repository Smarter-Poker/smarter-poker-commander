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
 */
export async function isReplayedTournamentCharge(supabase, { tournamentId, idempotencyKey }) {
  if (!idempotencyKey || !tournamentId) return false;
  try {
    const { data, error } = await supabase
      .from('commander_cash_transactions')
      .select('id')
      .eq('tournament_id', tournamentId)
      .eq('idempotency_key', idempotencyKey)
      .limit(1)
      .maybeSingle();
    if (error) return false;
    return Boolean(data?.id);
  } catch {
    return false;
  }
}

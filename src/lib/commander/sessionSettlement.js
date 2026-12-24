/**
 * How a table session is settled when it ends (2026-12-23).
 *
 * Time Billing Stop, Close Day, the dealer tablet unseat and the dealer session
 * end each worked out prepaid minutes on their own. Stop never looked at them:
 * it billed a prepaid session by the clock and kept the unused minutes. The rule
 * lives here once: funded minutes cost nothing, and the unused part goes back
 * to the member card.
 *
 * returnUnusedPrepaidMinutes() is called ONLY by the caller whose write moved
 * the session from live to ended. That status change has one winner, so the
 * minutes go back once.
 */
import { fundedSessionMinutes } from './prepaidSession';
import { recordFinancialRollbackFailure } from './rollbackAudit';

const MISSING_TABLE_CODES = new Set(['42P01', 'PGRST205']);

/** Minutes added as a time limit only, never taken from a card. `{ minutes, error }`. */
export async function readUnfundedAddedMinutes(client, session) {
  if (!session?.id || !session.member_id || !(Number(session.time_added_minutes) > 0)) return { minutes: 0, error: null };
  const { data, error } = await client
    .from('commander_session_time_adds')
    .select('minutes')
    .eq('session_id', session.id)
    .eq('deducted', false);
  if (error) {
    // Before the table is installed no such add has been recorded.
    if (MISSING_TABLE_CODES.has(String(error.code))) return { minutes: 0, error: null };
    return { minutes: 0, error };
  }
  return { minutes: (Array.isArray(data) ? data : []).reduce((sum, row) => sum + Math.max(0, Number(row?.minutes) || 0), 0), error: null };
}

/** What the session owes and what goes back. `duration` is computeSessionBillableDuration(). */
export async function planSessionSettlement(client, session, duration) {
  const { minutes: unfunded, error } = await readUnfundedAddedMinutes(client, session);
  const fundedMinutes = fundedSessionMinutes(session, unfunded);
  const unusedMinutes = Math.floor(Math.max(0, fundedMinutes * 60 - duration.billableSeconds) / 60);
  return { prepaid: fundedMinutes > 0, fundedMinutes, unusedMinutes, error };
}

/** Minutes bought in cash at the table are funded, but never become card time. */
async function refundableMinutes(client, session, plan, route) {
  if (!(Number(session.time_added_minutes) > 0) || !session.started_at) return plan.unusedMinutes;
  const allocatedOnly = Math.min(plan.unusedMinutes, Math.max(0, Number(session.time_allocated_minutes) || 0));
  try {
    const { data, error } = await client
      .from('commander_time_purchases')
      .select('minutes_purchased')
      .eq('venue_id', session.venue_id)
      .eq('member_id', session.member_id)
      .eq('payment_method', 'cash_at_table')
      .gte('created_at', session.started_at);
    if (error) throw error;
    const cashAtTable = (Array.isArray(data) ? data : []).reduce((sum, row) => sum + Math.max(0, Number(row?.minutes_purchased) || 0), 0);
    return Math.min(plan.unusedMinutes, Math.max(0, plan.fundedMinutes - cashAtTable));
  } catch (err) {
    console.error(`[${route}] cash_at_table purchase check failed (capping refund to allocated prepaid minutes):`, err?.message || err);
    return allocatedOnly;
  }
}

/**
 * Puts the unused funded minutes back on the member card. `{ returned, failed }`.
 * A tournament seat took no minutes from a card, so none go back (tableMode
 * 'tournament'). A return that did not land, or that was held because the table
 * could not be read ('unverified'), is recorded for the supervisor, never hidden.
 */
export async function returnUnusedPrepaidMinutes(client, { session, plan, route, tableMode = 'cash', staffId = null, actorName = null }) {
  if (tableMode === 'tournament' || !plan.prepaid || !session.member_id || !(plan.unusedMinutes > 0)) return { returned: 0, failed: 0 };
  const minutes = await refundableMinutes(client, session, plan, route);
  if (!(minutes > 0)) return { returned: 0, failed: 0 };
  let failure = tableMode === 'unverified' ? { message: 'Table Mode Could Not Be Verified' } : null;
  if (!failure) try {
    const { error } = await client.rpc('commander_adjust_member_balances', {
      p_member_id: session.member_id,
      p_comp_delta: 0,
      p_time_delta: minutes,
      p_earned_delta: 0,
      p_redeemed_delta: 0,
    });
    failure = error || null;
  } catch (thrown) {
    failure = thrown;
  }
  if (!failure) return { returned: minutes, failed: 0 };
  await recordFinancialRollbackFailure(client, {
    route,
    action: 'session_unused_minutes_return_failed',
    venueId: session.venue_id,
    staffId,
    actorName,
    memberId: session.member_id,
    sessionId: session.id,
    minutes,
    error: failure,
  });
  return { returned: 0, failed: minutes };
}

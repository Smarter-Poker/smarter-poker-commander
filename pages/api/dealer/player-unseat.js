/**
 * Player Unseat API - Staff-guarded tablet endpoint
 * POST /api/commander/dealer/player-unseat
 *
 * Removes a player from a table. Returns unused time to member balance (Texas mode).
 * Awards auto-comps based on session duration.
 *
 * Body: { session_id } OR { table_number, seat_number }
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { noteWrite } from '../../../src/lib/commander/writeGuard';
import { releaseGameSeatForTableSeat } from '../../../src/lib/commander/tableSeatMirror';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { seatRateComps, awardSessionRateComp } from '../../../src/lib/commander/compRateEarning';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('dealer/player-unseat');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

      if (req.method !== 'POST') {
          return res.status(405).json({ success: false, error: 'Method Not Allowed' });
      }

      // 2026-07-29 (decision A): dealer tablets (Commander "Table Tablets" and the
      // social-media pages) already ship a signed x-staff-session header, so this
      // route now requires staff auth. It matters most here: player-unseat credits
      // unused minutes back to the member balance and writes comp rows, so an
      // anonymous caller could seat/unseat-cycle it as a comp-farming primitive.
      // guardStaff verifies the HMAC and sends 401 itself on failure.
      const staff = await guardStaff(req, res);
      if (!staff) return;

      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const { session_id, table_number, seat_number, venue_id } = body;

      if (!session_id && (!table_number || !seat_number)) {
          return res.status(400).json({
              success: false,
              error: 'Session ID Or Table Number And Seat Number Are Required'
          });
      }

      // Fail-closed venue isolation before ANY DB read or fallback seat clear
      const resolvedVenueId = venue_id !== undefined && venue_id !== null && venue_id !== ''
          ? venue_id
          : staff.venue_id;
      if (denyCrossVenue(res, staff, { venue_id: resolvedVenueId }, 'Player Unseat')) return;

      try {
          // Find the active session strictly scoped to staff.venue_id
          let sessionQuery = getSupabase()
              .from('commander_table_sessions')
              .select('*')
              .eq('venue_id', resolvedVenueId)
              .in('status', ['active', 'paused', 'meal_break']);

          if (session_id) {
              sessionQuery = sessionQuery.eq('id', session_id);
          } else {
              const tNum = parseInt(table_number, 10);
              const sNum = parseInt(seat_number, 10);
              if (!Number.isInteger(tNum) || tNum < 1 || !Number.isInteger(sNum) || sNum < 1) {
                  return res.status(400).json({ success: false, error: 'Valid Table Number And Seat Number Are Required' });
              }
              sessionQuery = sessionQuery
                  .eq('table_number', tNum)
                  .eq('seat_number', sNum);
          }

          const { data: sessions, error: fetchError } = await sessionQuery.limit(1);
          if (fetchError) throw fetchError;

          const session = sessions?.[0];
          if (!session) {
              // Fallback: no session record, but seat might still be occupied at THIS venue only
              if (table_number && seat_number) {
                  const tNum = parseInt(table_number, 10);
                  const sNum = parseInt(seat_number, 10);
                  if (Number.isInteger(tNum) && tNum >= 1 && Number.isInteger(sNum) && sNum >= 1) {
                      const { data: seatRows, error: seatErr } = await getSupabase()
                          .from('commander_table_seats')
                          .select('*')
                          .eq('venue_id', resolvedVenueId)
                          .eq('table_number', tNum)
                          .eq('seat_number', sNum)
                          .eq('status', 'occupied')
                          .limit(1);
                      if (seatErr) throw seatErr;

                      if (seatRows?.[0]) {
                          const seatRow = seatRows[0];
                          if (denyCrossVenue(res, staff, seatRow, 'Table Seat')) return;

                          const { error: clearErr } = await getSupabase()
                              .from('commander_table_seats')
                              .update({ status: 'empty', player_name: null, member_id: null, seated_at: null })
                              .eq('venue_id', resolvedVenueId)
                              .eq('table_number', seatRow.table_number)
                              .eq('seat_number', seatRow.seat_number);
                          if (clearErr) throw clearErr;

                          noteWrite(await releaseGameSeatForTableSeat(getSupabase(), {
                              venueId: resolvedVenueId,
                              tableNumber: seatRow.table_number,
                              seatNumber: seatRow.seat_number,
                          }), 'dealer/player-unseat:commander_seats.update', { venueId: resolvedVenueId });

                          return res.status(200).json({
                              success: true,
                              data: {
                                  session_id: null,
                                  player_name: seatRow.player_name || 'Unknown',
                                  elapsed_minutes: 0,
                                  unused_minutes_returned: 0,
                                  comp_earned: 0,
                              }
                          });
                      }
                  }
              }
              return res.status(404).json({ success: false, error: 'No Active Session Found' });
          }

          if (denyCrossVenue(res, staff, session, 'Table Session')) return;

          const now = new Date();
          const totalAllocatedSeconds = ((session.time_allocated_minutes || 0) + (session.time_added_minutes || 0)) * 60;
          // Billing freezes while paused / on meal break: subtract accumulated paused
          // minutes plus any open paused_at span so players are never overcharged.
          const pausedSeconds = (session.total_paused_minutes || 0) * 60
              + (session.paused_at ? Math.max(0, Math.floor((now - new Date(session.paused_at)) / 1000)) : 0);
          const elapsedSeconds = Math.max(0, Math.floor((now - new Date(session.started_at)) / 1000) - pausedSeconds);
          const unusedSeconds = Math.max(0, totalAllocatedSeconds - elapsedSeconds);
          const unusedMinutes = Math.floor(unusedSeconds / 60);
          const elapsedMinutes = Math.floor(elapsedSeconds / 60);

          // End the session.
          // 2026-07-28 audit fix: this wrote status='ended' unconditionally, so
          // two concurrent unseats (a double-tapped tablet button is enough)
          // both saw an active session, both ended it, and BOTH ran the
          // time refund and the auto-comp below - the member got the unused
          // minutes back twice and was comped twice for one session. Atomic
          // arithmetic alone does not fix that; the payout has to belong to
          // whichever caller actually performs the active -> ended transition.
          // commander_end_table_session claims that transition
          // (UPDATE ... WHERE status <> 'ended' RETURNING *) and returns NULL
          // to everyone else, so the loser reports the seat as already cleared
          // and pays nothing out.
          const { data: endedSession, error: endError } = await getSupabase()
              .rpc('commander_end_table_session', { p_session_id: session.id, p_ended_by: 'tablet' });

          if (endError) throw endError;
          if (!endedSession || !endedSession.id) {
              return res.status(200).json({
                  success: true,
                  data: {
                      session_id: session.id,
                      player_name: session.player_name || 'Unknown',
                      elapsed_minutes: elapsedMinutes,
                      unused_minutes_returned: 0,
                      comp_earned: 0,
                      already_ended: true
                  }
              });
          }

          // Return unused time to member balance (Texas cash games ONLY - NEVER tournaments)
          // Tournament tables use a one-time seat fee; no time was deducted, so none to return.
          let isTournamentSession = false;
          if (session.venue_id && session.table_number) {
              const { data: tableRow, error: tableErr } = await getSupabase()
                  .from('commander_tables')
                  .select('mode, table_purpose')
                  .eq('table_number', session.table_number)
                  .eq('venue_id', session.venue_id)
                  .maybeSingle();
              if (tableErr) console.error('[dealer/player-unseat] table lookup failed:', tableErr.message || tableErr);
              isTournamentSession = tableRow?.mode === 'tournament' || tableRow?.table_purpose === 'tournament';
          }

          if (!isTournamentSession && session.member_id && unusedMinutes > 0 && session.time_allocated_minutes > 0) {
              try {
                  // 2026-07-28 audit fix: was select time_balance_minutes -> add
                  // in JS -> write the sum back, so a concurrent write between
                  // the read and the write was erased.
                  // commander_adjust_member_balances applies
                  // time_balance_minutes = time_balance_minutes + delta in one
                  // statement.
                  const { error: refundError } = await getSupabase()
                      .rpc('commander_adjust_member_balances', {
                          p_member_id: session.member_id,
                          p_comp_delta: 0,
                          p_time_delta: unusedMinutes,
                          p_earned_delta: 0,
                          p_redeemed_delta: 0
                      });
                  if (refundError) {
                      console.error('[dealer/player-unseat] FAILED to refund unused minutes:', {
                          session_id: session.id,
                          member_id: session.member_id,
                          unused_minutes: unusedMinutes,
                          error: refundError.message || refundError
                      });
                  }
              } catch (e) {
                  console.warn('Time return failed (non-fatal):', e.message);
              }
          }

          // Auto-comp: award hourly comps based on play duration
          let compEarned = 0;
          let sessionCompEarned = 0;
          if (session.member_id && session.venue_id) {
              try {
                  const { data: venueSettings, error: venueSettingsErr } = await getSupabase()
                      .from('commander_venue_settings')
                      .select('auto_comp_rate')
                      .eq('venue_id', session.venue_id)
                      .maybeSingle();
                  if (venueSettingsErr) console.error('[dealer/player-unseat] venue settings lookup failed:', venueSettingsErr.message || venueSettingsErr);

                  const rate = parseFloat(venueSettings?.auto_comp_rate || 0);
                  // 2026-12-11 (comp-rates-applied): a matching Comp Rate
                  // decides the award; with none, the Auto Rake-Back Rate
                  // pays as before, under the same key.
                  const rateComps = await seatRateComps(getSupabase(), session, elapsedMinutes);
                  if (rateComps.error) console.error('[dealer/player-unseat] comp rates lookup failed:', rateComps.error.message || rateComps.error);
                  const hourlyRate = rateComps.error ? null : rateComps.hourly;
                  if (!rateComps.error && rateComps.session) {
                      sessionCompEarned = await awardSessionRateComp(getSupabase(), session, rateComps.session);
                  }
                  if (!rateComps.error && (hourlyRate || rate > 0)) {
                      compEarned = hourlyRate
                          ? hourlyRate.amount
                          : Math.round((elapsedMinutes / 60) * rate * 100) / 100;
                      if (compEarned > 0) {
                          // 2026-07-28 audit fix: was select comp_balance /
                          // comp_lifetime_earned -> add in JS -> write the sums
                          // back, losing any concurrent write.
                          // commander_txn_award_comp writes the comp_log row and
                          // applies comp_balance = comp_balance + delta in one
                          // transaction, stamping balance_after from the balance
                          // the increment actually produced rather than from the
                          // stale read. The idempotency key is derived from the
                          // session id, so the auto-comp for a given session can
                          // only ever be granted once.
                          const { data: compResult, error: compRpcErr } = await getSupabase()
                              .rpc('commander_txn_award_comp', {
                                  p_member_id: session.member_id,
                                  p_venue_id: session.venue_id,
                                  p_log_amount: compEarned,
                                  p_comp_delta: compEarned,
                                  p_time_delta: 0,
                                  p_earned_delta: compEarned,
                                  p_redeemed_delta: 0,
                                  p_type: 'auto_hourly',
                                  p_reason: hourlyRate ? hourlyRate.reason : `Auto comp: ${elapsedMinutes} min play`,
                                  p_comp_category: 'auto_hourly',
                                  ...(hourlyRate ? { p_notes: `rate:${hourlyRate.rate.id}` } : {}),
                                  p_idempotency_key: `auto_hourly:${session.id}`
                              });

                          if (compRpcErr) {
                              console.warn('Auto-comp award failed (non-fatal):', compRpcErr.message || compRpcErr);
                              compEarned = 0;
                          } else if (compResult?.replayed === true) {
                              compEarned = 0;
                          }
                      }
                  }
              } catch (e) {
                  console.warn('Auto-comp award failed (non-fatal):', e.message);
              }
          }

          // Clear the seat
          try {
              noteWrite(await getSupabase()
                  .from('commander_table_seats')
                  .update({
                      status: 'empty',
                      player_name: null,
                      member_id: null,
                      seated_at: null
                  })
                  .eq('venue_id', session.venue_id)
                  .eq('table_number', session.table_number)
                  .eq('seat_number', session.seat_number), 'dealer/player-unseat:commander_table_seats.update');
              noteWrite(await releaseGameSeatForTableSeat(getSupabase(), {
                  venueId: session.venue_id,
                  tableNumber: session.table_number,
                  seatNumber: session.seat_number,
              }), 'dealer/player-unseat:commander_seats.update', { venueId: session.venue_id });
          } catch (e) {
              console.warn('Seat clear failed (non-fatal):', e.message);
          }

          return res.status(200).json({
              success: true,
              data: {
                  session_id: session.id,
                  player_name: session.player_name,
                  elapsed_minutes: elapsedMinutes,
                  unused_minutes_returned: unusedMinutes,
                  comp_earned: compEarned,
                  session_comp_earned: sessionCompEarned
              }
          });
      } catch (err) {
          console.warn('Player unseat error:', err?.message || err);
          return res.status(500).json({ success: false, error: 'Failed To Unseat Player' });
      }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

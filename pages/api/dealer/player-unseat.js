/**
 * Player Unseat API - Staff-only endpoint
 * POST /api/commander/dealer/player-unseat
 *
 * Staff-session / PIN-gated ONLY (`allowDevice: false`; financial/destructive
 * operation that ends active sessions, refunds prepaid time, and awards comps).
 *
 * Removes a player from a table. Returns unused time to member balance (Texas mode).
 * Awards auto-comps based on session duration.
 *
 * Body: { session_id } OR { table_number, seat_number }
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { noteWrite } from '../../../src/lib/commander/writeGuard';
import { releaseGameSeatForTableSeat } from '../../../src/lib/commander/tableSeatMirror';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { planSessionSettlement, returnUnusedPrepaidMinutes } from '../../../src/lib/commander/sessionSettlement';
import {
  seatRateComps,
  awardSessionRateComp,
  chooseSeatAward,
  computeSessionBillableDuration,
  hasLegacySessionAutoComp,
} from '../../../src/lib/commander/compRateEarning';
import {
  resolveTableTabletCaller,
  isTournamentTableRow,
  broadcastTableSync,
} from '../../../src/lib/commander/tableTabletAuth';
import { recordDepartureRatholeLock } from '../../../src/lib/commander/ratholeSessionBridge';
import { resolveEffectiveSeatRateAndComps } from '../../../src/lib/commander/yieldPricingEngine';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { denyIfTrainingOnlyStaff, loadAndDenyIfTrainingOnly } from '../../../src/lib/commander/trainingCertificationGate';
import { computeShorthandedRates, extractVenueShorthandedConfig } from '../../../src/lib/commander/shorthandedRules';
import { rerouteOpenServiceRequestsOnSeatMove } from '../../../src/lib/commander/serviceRequestReroute';

const SYNTHETIC_SEAT_ID_RE = /^seat-(\d+)-(\d+)$/i;
const SYNTHETIC_TOURNAMENT_ID_RE = /^tournament-/i;
const PLAYER_REFERENCE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function stalePlayer(res) {
    return res.status(409).json({ success: false, code: 'STALE_PLAYER', error: 'This Player Moved Or Left The Seat. Refresh Before Continuing' });
}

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
          res.setHeader('Allow', ['POST']);
          return res.status(405).json({ success: false, error: 'Method Not Allowed' });
      }

      // Auth: STAFF - requires valid signed staff session (financial/destructive).
      const caller = await resolveTableTabletCaller(req, res, getSupabase(), { allowDevice: false });
      if (!caller.ok) return;
      if (caller.access === 'staff' && denyIfTrainingOnlyStaff(res, caller.staff, 'Player Unseat')) return;
      if (caller.access === 'staff' && await loadAndDenyIfTrainingOnly(getSupabase(), res, caller.staff, 'Player Unseat')) return;

      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const { session_id, venue_id } = body;
      const expectedSession = body.expected_session_id || null;
      const expectedOccupancy = body.expected_occupancy_id || null;
      if ((expectedSession && !PLAYER_REFERENCE_RE.test(String(expectedSession)))
          || (expectedOccupancy && !PLAYER_REFERENCE_RE.test(String(expectedOccupancy)))
          || (expectedSession && expectedOccupancy)) {
          return res.status(400).json({ success: false, error: 'A Valid Current Player Reference Is Required' });
      }
      let { table_number, seat_number } = body;

      if (!session_id && (!table_number || !seat_number)) {
          return res.status(400).json({
              success: false,
              error: 'Session ID Or Table Number And Seat Number Are Required'
          });
      }

      // Fail-closed venue isolation before ANY DB read or fallback seat clear
      const resolvedVenueId = venue_id !== undefined && venue_id !== null && venue_id !== ''
          ? venue_id
          : caller.venueId;
      if (denyCrossVenue(res, { venue_id: caller.venueId }, { venue_id: resolvedVenueId }, 'Player Unseat')) return;

      // Guard synthetic tablet session IDs ('seat-N-S' / 'tournament-*') before querying
      // UUID column commander_table_sessions.id so Postgres never crashes 500 (22P02).
      const sessionIdStr = session_id != null ? String(session_id).trim() : '';
      const syntheticSeatMatch = SYNTHETIC_SEAT_ID_RE.exec(sessionIdStr);
      const isSyntheticSessionId = Boolean(syntheticSeatMatch || SYNTHETIC_TOURNAMENT_ID_RE.test(sessionIdStr));
      if (syntheticSeatMatch && (!table_number || !seat_number)) {
          table_number = Number(syntheticSeatMatch[1]);
          seat_number = Number(syntheticSeatMatch[2]);
      }

      try {
          // Find the active session strictly scoped to caller venue
          let session = null;
          if (sessionIdStr && !isSyntheticSessionId) {
              const { data: sessions, error: fetchError } = await getSupabase()
                  .from('commander_table_sessions')
                  .select('*')
                  .eq('venue_id', resolvedVenueId)
                  .in('status', ['active', 'paused', 'meal_break'])
                  .eq('id', sessionIdStr)
                  .limit(1);
              if (fetchError) {
                  // Invalid UUID syntax on a non-UUID id cleanly falls through to seat fallback / 404.
                  if (fetchError.code !== '22P02') throw fetchError;
              } else {
                  session = sessions?.[0] || null;
              }
          } else if (table_number && seat_number) {
              const tNum = parseInt(table_number, 10);
              const sNum = parseInt(seat_number, 10);
              if (!Number.isInteger(tNum) || tNum < 1 || !Number.isInteger(sNum) || sNum < 1) {
                  return res.status(400).json({ success: false, error: 'Valid Table Number And Seat Number Are Required' });
              }
              const { data: sessions, error: fetchError } = await getSupabase()
                  .from('commander_table_sessions')
                  .select('*')
                  .eq('venue_id', resolvedVenueId)
                  .in('status', ['active', 'paused', 'meal_break'])
                  .eq('table_number', tNum)
                  .eq('seat_number', sNum)
                  .limit(1);
              if (fetchError) throw fetchError;
              session = sessions?.[0] || null;
          }

          if ((expectedSession && expectedSession !== session?.id) || (expectedOccupancy && session)
              || (expectedSession && table_number && Number(table_number) !== Number(session?.table_number))
              || (expectedSession && seat_number && Number(seat_number) !== Number(session?.seat_number))) return stalePlayer(res);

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
                      if (expectedOccupancy && expectedOccupancy !== seatRows?.[0]?.occupancy_id) return stalePlayer(res);

                      if (seatRows?.[0]) {
                          const seatRow = seatRows[0];
                          if (denyCrossVenue(res, { venue_id: caller.venueId }, seatRow, 'Table Seat')) return;

                          let clearQuery = getSupabase()
                              .from('commander_table_seats')
                              .update({ status: 'empty', player_name: null, member_id: null, seated_at: null })
                              .eq('venue_id', resolvedVenueId)
                              .eq('table_number', seatRow.table_number)
                              .eq('seat_number', seatRow.seat_number);
                          if (expectedOccupancy) {
                              const { data: cleared, error: clearErr } = await clearQuery.eq('occupancy_id', expectedOccupancy).select('seat_number').maybeSingle();
                              if (clearErr) throw clearErr;
                              if (!cleared) return stalePlayer(res);
                          } else {
                              const { error: clearErr } = await clearQuery;
                              if (clearErr) throw clearErr;
                          }

                          noteWrite(await releaseGameSeatForTableSeat(getSupabase(), {
                              venueId: resolvedVenueId,
                              tableNumber: seatRow.table_number,
                              seatNumber: seatRow.seat_number,
                              memberId: seatRow.member_id,
                          }), 'dealer/player-unseat:commander_seats.update', { venueId: resolvedVenueId });

                          await rerouteOpenServiceRequestsOnSeatMove(getSupabase(), {
                              venueId: resolvedVenueId,
                              moves: [{
                                  fromTableNumber: seatRow.table_number,
                                  fromSeatNumber: seatRow.seat_number,
                                  toTableNumber: null,
                                  toSeatNumber: null,
                                  memberId: seatRow.member_id || null,
                                  playerName: seatRow.player_name || null,
                              }],
                              reason: 'dealer_player_unseat',
                          });

                          broadcastTableSync({
                              venueId: resolvedVenueId,
                              tableNumber: seatRow.table_number,
                              reason: 'player_unseat',
                          });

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

          if (denyCrossVenue(res, { venue_id: caller.venueId }, session, 'Table Session')) return;

          const now = new Date();
          // Billing freezes while paused / on meal break: subtract accumulated paused
          // minutes plus any open paused_at span so players are never overcharged.
          const duration = computeSessionBillableDuration(session, now);
          const settlement = await planSessionSettlement(getSupabase(), session, duration);
          if (settlement.error) throw settlement.error;
          const elapsedMinutes = duration.billableMinutes;
          const nowIso = duration.endedAtIso;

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
          // Fail closed on table lookup error so unverified tables never pay cash time refunds or auto-comps.
          let isTournamentSession = false;
          let tableModeVerified = true;
          if (session.venue_id && session.table_number != null) {
              const { data: tableRow, error: tableErr } = await getSupabase()
                  .from('commander_tables')
                  .select('mode, table_purpose, tournament_id')
                  .eq('table_number', session.table_number)
                  .eq('venue_id', session.venue_id)
                  .maybeSingle();
              if (tableErr) {
                  console.error('[dealer/player-unseat] table lookup failed (failing closed on cash payouts):', tableErr.message || tableErr);
                  tableModeVerified = false;
              } else if (tableRow) {
                  isTournamentSession = isTournamentTableRow(tableRow);
              }
          }
          const cashSessionEligible = !isTournamentSession && tableModeVerified;

          const { returned: unusedMinutesReturned } = await returnUnusedPrepaidMinutes(getSupabase(), {
              session, plan: settlement, route: 'dealer/player-unseat',
              tableMode: isTournamentSession ? 'tournament' : tableModeVerified ? 'cash' : 'unverified',
          });

          // Auto-comp & short-handed transition: award hourly comps based on play duration (cash games ONLY - NEVER tournaments)
          let compEarned = 0;
          let sessionCompEarned = 0;
          let remainingShorthanded = null;
          if (cashSessionEligible && session.venue_id) {
              try {
                  const [{ data: venueSettings, error: venueSettingsErr }, { data: remainingSessions, error: remErr }] = await Promise.all([
                      getSupabase()
                          .from('commander_venue_settings')
                          .select('auto_comp_rate, time_billing_rate, shorthanded_max_seats, shorthanded_rate_discount_pct, shorthanded_comp_multiplier, yield_pricing_rules')
                          .eq('venue_id', session.venue_id)
                          .maybeSingle(),
                      session.table_number != null
                          ? getSupabase()
                              .from('commander_table_sessions')
                              .select('id, seat_number, applied_seat_discount_pct')
                              .eq('venue_id', session.venue_id)
                              .eq('table_number', session.table_number)
                              .in('status', ['active', 'paused', 'meal_break'])
                          : Promise.resolve({ data: [], error: null }),
                  ]);
                  if (venueSettingsErr) console.error('[dealer/player-unseat] venue settings lookup failed:', venueSettingsErr.message || venueSettingsErr);
                  if (remErr) console.warn('[dealer/player-unseat] remaining sessions lookup warning:', remErr.message || remErr);

                  const shCfg = extractVenueShorthandedConfig(venueSettings);
                  const remainingCount = Array.isArray(remainingSessions)
                      ? remainingSessions.filter((r) => r && r.id !== session.id).length
                      : 0;
                  const baseTimeRate = Number(venueSettings?.time_billing_rate) || 0;
                  const baseAutoCompRate = parseFloat(venueSettings?.auto_comp_rate || 0);

                  const departingShorthanded = computeShorthandedRates({
                      occupiedSeats: remainingCount + 1,
                      shorthandedMaxSeats: shCfg.shorthandedMaxSeats,
                      rateDiscountPct: shCfg.enabled ? shCfg.rateDiscountPct : 0,
                      compMultiplier: shCfg.enabled ? shCfg.compMultiplier : 1,
                      baseTimeRate,
                      baseCompRate: baseAutoCompRate,
                  });

                  remainingShorthanded = computeShorthandedRates({
                      occupiedSeats: remainingCount,
                      shorthandedMaxSeats: shCfg.shorthandedMaxSeats,
                      rateDiscountPct: shCfg.enabled ? shCfg.rateDiscountPct : 0,
                      compMultiplier: shCfg.enabled ? shCfg.compMultiplier : 1,
                      baseTimeRate,
                      baseCompRate: baseAutoCompRate,
                  });

                  // If dropping below/into shorthanded_max_seats, apply short-handed rate discount to remaining active players
                  if (shCfg.enabled && baseTimeRate > 0 && remainingShorthanded.isShorthanded && session.table_number != null) {
                      const { error: shUpdateErr } = await getSupabase()
                          .from('commander_table_sessions')
                          .update({
                              rate_per_hour: remainingShorthanded.effectiveTimeRate,
                              applied_seat_discount_pct: remainingShorthanded.discountPctApplied,
                          })
                          .eq('venue_id', session.venue_id)
                          .eq('table_number', session.table_number)
                          .in('status', ['active', 'paused', 'meal_break']);
                      if (shUpdateErr) {
                          console.warn('[dealer/player-unseat] short-handed activation warning:', shUpdateErr.message || shUpdateErr);
                      }
                  }
                  if (session.member_id && elapsedMinutes > 0) {
                      const effectiveRate = shCfg.enabled ? departingShorthanded.effectiveCompRate : baseAutoCompRate;
                      const endedSessionForComps = { ...session, ended_at: nowIso };
                      const rateComps = await seatRateComps(getSupabase(), endedSessionForComps, elapsedMinutes);
                      if (rateComps.error) console.error('[dealer/player-unseat] comp rates lookup failed:', rateComps.error.message || rateComps.error);
                      if (shCfg.enabled && departingShorthanded.isShorthanded && rateComps?.hourly?.amount > 0) {
                          rateComps.hourly = {
                              ...rateComps.hourly,
                              amount: Math.round(rateComps.hourly.amount * departingShorthanded.compMultiplierApplied * 100) / 100,
                          };
                      }
                      const seatAward = chooseSeatAward(rateComps, effectiveRate, elapsedMinutes);
                      const hourlyRate = seatAward.hourlyRate;
                      if (!rateComps.error && rateComps.session) {
                          sessionCompEarned = await awardSessionRateComp(getSupabase(), endedSessionForComps, rateComps.session);
                      }
                      if (seatAward.amount > 0) {
                          let activeCompMultiplier = 1;
                          const yieldRules = Array.isArray(venueSettings?.yield_pricing_rules) ? venueSettings.yield_pricing_rules : [];
                          if (yieldRules.length > 0) {
                              try {
                                  const [{ timeZone }, { data: cashTablesRows, error: cashTablesErr }] = await Promise.all([
                                      fetchVenueBusinessContext(getSupabase(), session.venue_id),
                                      getSupabase()
                                          .from('commander_tables')
                                          .select('table_number, status, mode, game_type')
                                          .eq('venue_id', session.venue_id)
                                          .limit(500),
                                  ]);
                                  if (cashTablesErr) {
                                      console.warn('[dealer/player-unseat] yield tables warning:', cashTablesErr.message || cashTablesErr);
                                  }
                                  const cashTables = (Array.isArray(cashTablesRows) ? cashTablesRows : []).filter(
                                      (t) => t && String(t.mode || 'cash').toLowerCase() !== 'tournament' && String(t.status || '').toLowerCase() !== 'maintenance',
                                  );
                                  const activeTables = cashTables.filter((t) => String(t.status || '').toLowerCase() === 'in_use');
                                  const occupancyPct = cashTables.length > 0
                                      ? Math.round((activeTables.length / cashTables.length) * 1000) / 10
                                      : 0;
                                  const sessionTable = cashTables.find((t) => Number(t.table_number) === Number(session.table_number)) || null;
                                  const yieldEval = resolveEffectiveSeatRateAndComps({
                                      baseHourlyRate: Number(session.rate_per_hour) || 0,
                                      baseCompRate: Number.isFinite(effectiveRate) ? effectiveRate : 1,
                                      occupancyPct,
                                      rules: yieldRules,
                                      timezone: timeZone || 'America/Chicago',
                                      gameType: sessionTable?.game_type || null,
                                  });
                                  if (yieldEval.is_yield_active && Number(yieldEval.comp_multiplier) > 1) {
                                      activeCompMultiplier = Number(yieldEval.comp_multiplier);
                                  }
                              } catch (yieldErr) {
                                  console.warn('[dealer/player-unseat] yield comp multiplier warning:', yieldErr?.message || yieldErr);
                              }
                          }
                          const alreadyAwardedLegacy = await hasLegacySessionAutoComp(getSupabase(), session);
                          if (!alreadyAwardedLegacy) {
                              compEarned = activeCompMultiplier > 1
                                  ? Math.round(seatAward.amount * activeCompMultiplier * 100) / 100
                                  : seatAward.amount;
                              if (compEarned > 0) {
                                  const baseReason = hourlyRate ? hourlyRate.reason : `Auto comp: ${elapsedMinutes} min play`;
                                  const finalReason = activeCompMultiplier > 1
                                      ? `${baseReason} (${activeCompMultiplier}x Yield Comps)`
                                      : baseReason;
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
                                          p_reason: finalReason,
                                          p_comp_category: 'auto_hourly',
                                          ...(hourlyRate ? { p_notes: `rate:${hourlyRate.rate.id}` } : {}),
                                          p_idempotency_key: `auto-comp:${session.id}`
                                      });

                                  if (compRpcErr) {
                                      console.warn('Auto-comp award failed (non-fatal):', compRpcErr.message || compRpcErr);
                                      compEarned = 0;
                                  } else if (compResult?.replayed === true) {
                                      compEarned = 0;
                                  }
                              }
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
                  memberId: session.member_id,
              }), 'dealer/player-unseat:commander_seats.update', { venueId: session.venue_id });
          } catch (e) {
              console.warn('Seat clear failed (non-fatal):', e.message);
          }

          // Automated 2-Hour Rathole Departure Lock when cash session ends with chips > 0 (Phase 4 - P4-08)
          const explicitDepartCents = Number(body.departing_stack_cents);
          const departedChipsCents = Number.isFinite(explicitDepartCents) && explicitDepartCents > 0
              ? Math.round(explicitDepartCents)
              : (Number(session.current_chips) > 0 ? Math.round(Number(session.current_chips) * 100) : 0);
          if (!isTournamentSession && departedChipsCents > 0 && (session.member_id || session.player_id)) {
              await recordDepartureRatholeLock(getSupabase(), {
                  venueId: session.venue_id,
                  playerId: session.player_id || null,
                  memberId: session.member_id || null,
                  playerName: session.player_name || 'Player',
                  gameType: body.game_type || '',
                  stakes: body.stakes || '',
                  departedChipsCents,
                  tableNumber: session.table_number,
              });
          }

          if (session.table_number != null) {
              await rerouteOpenServiceRequestsOnSeatMove(getSupabase(), {
                  venueId: session.venue_id,
                  moves: [{
                      fromTableNumber: session.table_number,
                      fromSeatNumber: session.seat_number ?? null,
                      toTableNumber: null,
                      toSeatNumber: null,
                      playerId: session.player_id || null,
                      memberId: session.member_id || null,
                      playerName: session.player_name || null,
                  }],
                  reason: 'dealer_player_unseat',
              });
          }

          broadcastTableSync({
              venueId: session.venue_id,
              tableNumber: session.table_number,
              reason: 'player_unseat',
          });

          return res.status(200).json({
              success: true,
              data: {
                  session_id: session.id,
                  player_name: session.player_name,
                  elapsed_minutes: elapsedMinutes,
                  unused_minutes_returned: unusedMinutesReturned,
                  comp_earned: compEarned,
                  session_comp_earned: sessionCompEarned,
                  ...(remainingShorthanded ? { shorthanded: remainingShorthanded } : {}),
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

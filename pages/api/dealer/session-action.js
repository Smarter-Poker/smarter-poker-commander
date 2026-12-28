/**
 * Session Action API - Unified player action endpoint
 * POST /api/commander/dealer/session-action
 *
 * Actions: pause, resume, meal_break, missed_blinds, move, add_time
 * Body: { table_number, seat_number, action, target_seat? }
 */
import { publishTournamentCoverage } from '../../../src/lib/commander/tournamentCoverage';
import { randomUUID } from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { assertCashTimeAllowed, tablePolicyErrorResponse } from '../../../src/lib/commander/tableVenuePolicy';
import { resolveAuditActor } from '../../../src/lib/commander/auditActor';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { noteWrite } from '../../../src/lib/commander/writeGuard';
import { releaseGameSeatForTableSeat, occupyGameSeatForTableSeat } from '../../../src/lib/commander/tableSeatMirror';
import { movedSeatTime } from '../../../src/lib/commander/feederOrderServer';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { denyTableStaff } from '../../../src/lib/commander/tournamentRoles';
import { refuseIfDayClosed } from '../../../src/lib/commander/closedDayGuard';
import { beginPromoIdempotency } from '../../../src/lib/commander/promotionCompliance';
import { floorRejection, isFloorRequestId, invalidRequestId } from '../../../src/lib/commander/floorOperationServer';
import { LIVE_SEAT_STATUSES } from '../../../src/lib/commander/tournamentSeating';
import {
  resolveTableTabletCaller,
  denyWrongDeviceTable,
  denyTableAddTime,
  isTournamentTableRow,
  broadcastTableSync,
} from '../../../src/lib/commander/tableTabletAuth';
import { chipCountRefusal, overrideMarker } from '../../../src/lib/commander/chipCountRefusal';
import { rerouteOpenServiceRequestsOnSeatMove } from '../../../src/lib/commander/serviceRequestReroute';

const MAX_CHIPS = 2000000000;
const MAX_CHIP_CORRECTIONS = 20;

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('dealer/session-action');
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

      // Auth: STAFF - requires valid signed staff session (financial/destructive).
      const caller = await resolveTableTabletCaller(req, res, getSupabase(), { allowDevice: false });
      if (!caller.ok) return;
      if (caller.access === 'staff' && denyTableStaff(res, caller.staff)) return;

      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const { table_number, seat_number, action: rawAction, target_seat, target_table, venue_id } = body;
      const action = rawAction === 'missed_blind' ? 'missed_blinds' : rawAction === 'move_seat' ? 'move' : rawAction;

      if (action === 'add_time' && denyTableAddTime(req, res, caller)) return;
      if (!table_number && action !== 'tournament_chip_update') {
          return res.status(400).json({ success: false, error: 'Table Number Is Required' });
      }
      if (!action) {
          return res.status(400).json({ success: false, error: 'Action Is Required' });
      }

      // Fail-closed tenant isolation: if caller passed venue_id it MUST match caller.venueId;
      // otherwise always scope every lookup/mutation strictly to caller.venueId.
      const resolvedVenueId = venue_id !== undefined && venue_id !== null && venue_id !== ''
          ? venue_id
          : caller.venueId;
      if (denyCrossVenue(res, { venue_id: caller.venueId }, { venue_id: resolvedVenueId }, 'Session Action')) return;

      // ── Tournament chip update - staff-only (table staff roles), live tournament & live entry, audited ──
      if (action === 'tournament_chip_update') {
          if (caller.access === 'device') {
              return res.status(403).json({
                  success: false,
                  error: { code: 'FORBIDDEN', message: 'Staff Session Required For Tournament Chip Updates' },
              });
          }
          if (denyTableStaff(res, caller.staff)) return;

          const { tournament_id, entry_id, chip_count, override_reason } = body;
          const parsedChips = (typeof chip_count === 'number' || typeof chip_count === 'string')
              ? Number(chip_count)
              : NaN;
          if (!tournament_id || !entry_id || chip_count === undefined || chip_count === null
              || !Number.isFinite(parsedChips) || !Number.isInteger(parsedChips)
              || parsedChips < 0 || parsedChips > MAX_CHIPS) {
              return res.status(400).json({ success: false, error: 'Tournament ID, Entry ID, And Valid Non-Negative Chip Count Are Required' });
          }
          try {
              const { data: tourney, error: tErr } = await getSupabase()
                  .from('commander_tournaments')
                  .select('id, venue_id, status, name')
                  .eq('id', tournament_id)
                  .maybeSingle();
              if (tErr) throw tErr;
              if (!tourney) {
                  return res.status(404).json({ success: false, error: 'Tournament Not Found' });
              }
              if (denyCrossVenue(res, { venue_id: caller.venueId }, tourney, 'Tournament')) return;
              if (['completed', 'cancelled'].includes(tourney.status)) {
                  return res.status(409).json({
                      success: false,
                      error: { code: 'TOURNAMENT_CLOSED', message: 'Cannot Update Chips In A Completed Or Cancelled Tournament' },
                  });
              }

              const { data: targetEntry, error: targetEntryErr } = await getSupabase()
                  .from('commander_tournament_entries')
                  .select('id, player_name, current_chips, status, table_number, seat_number, metadata')
                  .eq('id', entry_id)
                  .eq('tournament_id', tournament_id)
                  .maybeSingle();
              if (targetEntryErr) throw targetEntryErr;
              if (!targetEntry) {
                  return res.status(404).json({ success: false, error: 'Tournament Entry Not Found' });
              }
              if (!LIVE_SEAT_STATUSES.includes(targetEntry.status)) {
                  return res.status(409).json({
                      success: false,
                      error: { code: 'ENTRY_NOT_ACTIVE', message: `Cannot Update Chips For Entry With Status ${targetEntry.status}` },
                  });
              }

              const previousChips = targetEntry.current_chips || 0;
              const delta = parsedChips - previousChips;
              const correctedAt = new Date().toISOString();
              const priorMeta = targetEntry.metadata && typeof targetEntry.metadata === 'object' ? targetEntry.metadata : {};
              const priorCorrections = Array.isArray(priorMeta.chip_corrections) ? priorMeta.chip_corrections : [];
              const override = overrideMarker(override_reason, caller.staffId || caller.staff?.id);
              const correction = {
                  from: previousChips,
                  to: parsedChips,
                  delta,
                  by: caller.staffId || caller.staff?.id || null,
                  at: correctedAt,
                  ...(override.chip_override ? { reason: override.chip_override.reason } : {}),
              };
              const chipCorrections = [...priorCorrections, correction].slice(-MAX_CHIP_CORRECTIONS);

              const { data: entry, error: eErr } = await getSupabase()
                  .from('commander_tournament_entries')
                  .update({
                      current_chips: parsedChips,
                      metadata: {
                          ...priorMeta,
                          chip_updated_at: correctedAt,
                          previous_chips: previousChips,
                          updated_by: caller.staffId || caller.staff?.id || null,
                          chip_corrections: chipCorrections,
                          ...override,
                      },
                  })
                  .eq('id', entry_id)
                  .eq('tournament_id', tournament_id)
                  .select('id, player_name, current_chips, table_number')
                  .maybeSingle();
              const refusal = eErr && chipCountRefusal(eErr, { mayGiveReason: true });
              if (refusal) return res.status(409).json(refusal);
              if (eErr) throw eErr;
              if (!entry) {
                  return res.status(404).json({ success: false, error: 'Tournament Entry Not Found' });
              }

              // Immutable audit trail (matching entries/[entryId]/chips.js)
              try {
                  let safeStaffId = null;
                  let safeUserId = caller.staff?.user_id || caller.staff?.linked_user_id || null;
                  if (caller.staffId) {
                      const { data: staffRow, error: staffLookupErr } = await getSupabase()
                          .from('commander_staff')
                          .select('id')
                          .eq('id', caller.staffId)
                          .maybeSingle();
                      if (!staffLookupErr && staffRow?.id) safeStaffId = staffRow.id;
                      else if (!safeUserId) safeUserId = caller.staffId;
                  }
                  const { error: auditErr } = await getSupabase().from('commander_audit_logs').insert({
                      venue_id: tourney.venue_id,
                      staff_id: safeStaffId,
                      user_id: safeUserId,
                      actor_type: 'staff',
                      actor_name: caller.label,
                      action: 'correct_chip_count',
                      action_category: 'tournament',
                      target_type: 'commander_tournament_entries',
                      target_id: String(entry_id),
                      target_name: entry.player_name || 'Player',
                      changes: { current_chips: { old: previousChips, new: parsedChips } },
                      metadata: {
                          tournament_id,
                          entry_id,
                          player_name: entry.player_name || null,
                          previous_chips: previousChips,
                          new_chips: parsedChips,
                          delta,
                          ...(override.chip_override ? { override_reason: override.chip_override.reason } : {}),
                          entry_status: targetEntry.status,
                          source: 'dealer_session_action',
                      },
                  });
                  if (auditErr) {
                      console.warn('[dealer/session-action] chip correction audit warning:', auditErr.message || auditErr);
                  }
              } catch (auditThrown) {
                  console.warn('[dealer/session-action] chip correction audit exception:', auditThrown?.message || auditThrown);
              }

              broadcastTableSync({
                  venueId: tourney.venue_id,
                  tournamentId: tournament_id,
                  tableNumber: entry.table_number ?? null,
                  reason: 'tournament_chip_update',
              });
              return res.status(200).json({
                  success: true,
                  data: {
                      action: 'tournament_chip_update',
                      coverage: await publishTournamentCoverage(getSupabase(), tournament_id, tourney.venue_id),
                      player_name: entry.player_name,
                      entry_id: entry.id,
                      previous_chips: previousChips,
                      chip_count: entry.current_chips,
                      delta,
                      correction_count: chipCorrections.length,
                  }
              });
          } catch (err) {
              console.warn('Tournament chip update error:', err?.message || err);
              return res.status(500).json({ success: false, error: 'Failed To Update Tournament Chips' });
          }
      }

      if (!seat_number) {
          return res.status(400).json({ success: false, error: 'Seat Number Is Required' });
      }

      const tableNum = parseInt(table_number, 10);
      const seatNum = parseInt(seat_number, 10);
      if (!Number.isInteger(tableNum) || tableNum < 1 || !Number.isInteger(seatNum) || seatNum < 1) {
          return res.status(400).json({ success: false, error: 'Valid Table Number And Seat Number Are Required' });
      }
      if (denyWrongDeviceTable(res, caller, tableNum)) return;

      try {
          if (action === 'cash_chip_update') {
              return await updateCashChipCount(req, res, getSupabase(), { body, caller, venueId: resolvedVenueId, tableNum, seatNum });
          }
          const expectedSession = body.expected_session_id || null;
          const expectedOccupancy = body.expected_occupancy_id || null;
          if ((expectedSession && !CASH_COUNT_UUID_RE.test(String(expectedSession)))
              || (expectedOccupancy && !CASH_COUNT_UUID_RE.test(String(expectedOccupancy)))
              || (expectedSession && expectedOccupancy)) {
              return res.status(400).json({ success: false, error: 'A Valid Current Player Reference Is Required' });
          }
          // Find the active session strictly scoped to staff.venue_id
          const { data: sessions, error: fetchError } = await getSupabase()
              .from('commander_table_sessions')
              .select('*')
              .eq('venue_id', resolvedVenueId)
              .eq('table_number', tableNum)
              .eq('seat_number', seatNum)
              .in('status', ['active', 'paused', 'meal_break'])
              .limit(1);

          if (fetchError) throw fetchError;

          const session = sessions?.[0];
          if ((expectedSession && expectedSession !== session?.id) || (expectedOccupancy && session)) {
              return staleCashPlayer(res);
          }

          if (!session && action === 'move') {
              // Seated from the waitlist desk: the player holds the seat in
              // commander_table_seats / commander_seats but has no time-billing
              // session. Move them seat-to-seat the same way (QA 2026-12-07:
              // every desk-seated player answered 404 to Move / Table Change).
              return await moveSeatOnlyPlayer(res, getSupabase(), {
                  venueId: resolvedVenueId,
                  fromTable: tableNum,
                  fromSeat: seatNum,
                  targetSeat: target_seat,
                  targetTable: target_table,
                  caller,
                  moveOptions: body,
              });
          }

          if (!session && SEAT_ONLY_ACTIONS.has(action)) {
              // Seated from the waitlist desk: no time-billing session, so the
              // away state and missed blinds live on the seat row (QA wave 2
              // A6: Pause / Meal Break / Missed Blind answered 404 for them).
              const { data: tableRow, error: tableErr } = await getSupabase()
                  .from('commander_tables')
                  .select('mode, table_purpose, tournament_id')
                  .eq('table_number', tableNum)
                  .eq('venue_id', resolvedVenueId)
                  .maybeSingle();
              if (tableErr) throw tableErr;
              if (isTournamentTableRow(tableRow)) {
                  return res.status(400).json({ success: false, error: 'Timer Actions Are Not Available For Tournament Sessions' });
              }
              return await seatOnlyAwayAction(res, getSupabase(), {
                  venueId: resolvedVenueId,
                  tableNumber: tableNum,
                  seatNumber: seatNum,
                  action,
                  expectedOccupancyId: expectedOccupancy,
              });
          }

          if (!session && action === 'add_time') {
              return res.status(400).json({ success: false, error: 'This Player Has No Timed Session - Time Is Added Only For Time-Billed Seats' });
          }

          if (!session) {
              return res.status(404).json({ success: false, error: 'No Active Session At This Seat' });
          }

          if (denyCrossVenue(res, { venue_id: caller.venueId }, session, 'Table Session')) return;

          // TOURNAMENT GUARD: Block timer-based actions for tournament sessions
          // Move is still allowed - dealers need to move tournament players between tables
          if (['pause', 'resume', 'meal_break', 'missed_blinds', 'add_time'].includes(action)) {
              const { data: tableRow, error: tableErr } = await getSupabase()
                  .from('commander_tables')
                  .select('mode, table_purpose, tournament_id')
                  .eq('table_number', tableNum)
                  .eq('venue_id', session.venue_id)
                  .maybeSingle();

              if (tableErr) throw tableErr;

              if (isTournamentTableRow(tableRow)) {
                  return res.status(400).json({
                      success: false,
                      error: 'Timer Actions Are Not Available For Tournament Sessions'
                  });
              }
          }

          switch (action) {
              /* ─── PAUSE TIMER ──────────────────────────── */
              case 'pause': {
                  if (session.status === 'paused') {
                      return res.status(200).json({ success: true, data: { action: 'pause', player_name: session.player_name, session_id: session.id, note: 'Already paused' } });
                  }
                  if (session.status === 'meal_break') {
                      return res.status(400).json({ success: false, error: `${session.player_name} Is On Meal Break - Resume First` });
                  }
                  // Stamp paused_at so billing freezes. Preserve an existing stamp if
                  // one somehow survives, so we never restart an in-progress span.
                  const { error } = await getSupabase()
                      .from('commander_table_sessions')
                      .update({ status: 'paused', paused_at: session.paused_at || new Date().toISOString(), updated_at: new Date().toISOString() })
                      .eq('id', session.id);
                  if (error) throw error;
                  broadcastTableSync({ venueId: session.venue_id, tableNumber: tableNum, reason: 'session_pause' });
                  return res.status(200).json({
                      success: true,
                      data: { action: 'pause', player_name: session.player_name, session_id: session.id }
                  });
              }

              /* ─── RESUME TIMER ─────────────────────────── */
              case 'resume': {
                  if (session.status === 'active') {
                      return res.status(200).json({ success: true, data: { action: 'resume', player_name: session.player_name, session_id: session.id, note: 'Already active' } });
                  }
                  // Fold the just-ended paused span into total_paused_minutes and clear
                  // paused_at, so the billing clock (which subtracts paused time) picks
                  // up exactly where it froze.
                  const pausedSpanMinutes = session.paused_at
                      ? Math.max(0, Math.round((Date.now() - new Date(session.paused_at).getTime()) / 60000))
                      : 0;
                  const newTotalPaused = (session.total_paused_minutes || 0) + pausedSpanMinutes;
                  const { error } = await getSupabase()
                      .from('commander_table_sessions')
                      .update({ status: 'active', paused_at: null, total_paused_minutes: newTotalPaused, updated_at: new Date().toISOString() })
                      .eq('id', session.id);
                  if (error) throw error;
                  broadcastTableSync({ venueId: session.venue_id, tableNumber: tableNum, reason: 'session_resume' });
                  return res.status(200).json({
                      success: true,
                      data: { action: 'resume', player_name: session.player_name, session_id: session.id }
                  });
              }

              /* ─── MEAL BREAK (30 min) ──────────────────── */
              case 'meal_break': {
                  if (session.status === 'meal_break') {
                      return res.status(200).json({ success: true, data: { action: 'meal_break', player_name: session.player_name, session_id: session.id, duration_minutes: 30, note: 'Already on meal break' } });
                  }
                  // Meal break freezes billing too. If the seat was already paused,
                  // keep the original paused_at so the running span is not reset.
                  const { error } = await getSupabase()
                      .from('commander_table_sessions')
                      .update({ status: 'meal_break', paused_at: session.paused_at || new Date().toISOString(), updated_at: new Date().toISOString() })
                      .eq('id', session.id);
                  if (error) throw error;
                  broadcastTableSync({ venueId: session.venue_id, tableNumber: tableNum, reason: 'session_meal_break' });
                  return res.status(200).json({
                      success: true,
                      data: {
                          action: 'meal_break',
                          player_name: session.player_name,
                          session_id: session.id,
                          duration_minutes: 30
                      }
                  });
              }

              /* ─── MISSED BLINDS ────────────────────────── */
              case 'missed_blinds': {
                  // Increment missed blinds counter
                  const currentMissed = session.missed_blinds || 0;
                  const { error } = await getSupabase()
                      .from('commander_table_sessions')
                      .update({
                          missed_blinds: currentMissed + 1,
                          updated_at: new Date().toISOString(),
                      })
                      .eq('id', session.id);

                  if (error) throw error;
                  broadcastTableSync({ venueId: session.venue_id, tableNumber: tableNum, reason: 'session_missed_blinds' });

                  return res.status(200).json({
                      success: true,
                      data: {
                          action: 'missed_blinds',
                          player_name: session.player_name,
                          session_id: session.id,
                          missed_blinds_count: currentMissed + 1
                      }
                  });
              }

              /* --- ADD TIME (closed-day guard + idempotency + atomic RPC + member prepaid deduction + rollback on failure + ledger log) --- */
              case 'add_time': {
                  const rawMinutes = Number(body.minutes);
                  if (!Number.isInteger(rawMinutes) || rawMinutes < 1 || rawMinutes > 720) {
                      return res.status(400).json({ success: false, error: 'Minutes Must Be A Positive Integer Between 1 And 720' });
                  }
                  const addMinutes = rawMinutes;

                  if (await refuseIfDayClosed(getSupabase(), res, session.venue_id)) return;
                  await assertCashTimeAllowed(getSupabase(), session);

                  const allowCashAtTable =
                      body.allow_cash_at_table === true || body.payment_method === 'cash_at_table';

                  let idem = { active: false, handled: false, commit: async () => {}, fail: async () => {} };
                  try {
                      idem = await beginPromoIdempotency(getSupabase(), req, res, {
                          venueId: session.venue_id,
                          operation: 'dealer_session_add_time',
                          intent: {
                              session_id: String(session.id),
                              table_number: tableNum,
                              seat_number: seatNum,
                              minutes: addMinutes,
                              allow_cash_at_table: allowCashAtTable,
                          },
                      });
                  } catch (idemErr) {
                      console.warn('[dealer/session-action] add_time idempotency init warning:', idemErr?.message || idemErr);
                  }
                  if (idem.handled) return;

                  try {
                      // Atomic session clock increment (never read-modify-write)
                      const { data: newAddedMinutes, error: rpcErr } = await getSupabase()
                          .rpc('commander_adjust_session_added_minutes', {
                              p_session_id: session.id,
                              p_delta: addMinutes
                          });
                      if (rpcErr) throw rpcErr;

                      // Deduct from member's prepaid balance if available; require explicit staff opt-in for cash_at_table on P0001 and roll back on any failure.
                      const rollbackAddedMinutes = async () => {
                          let rollbackFailed = false;
                          try {
                              const { error: rollbackErr } = await getSupabase()
                                  .rpc('commander_adjust_session_added_minutes', {
                                      p_session_id: session.id,
                                      p_delta: -addMinutes,
                                  });
                              if (rollbackErr) {
                                  rollbackFailed = true;
                                  console.error('[CRITICAL][dealer/session-action] balance deduction failed AND session minutes rollback failed:', {
                                      session_id: session.id,
                                      member_id: session.member_id,
                                      minutes: addMinutes,
                                      rollback_error: rollbackErr.message || rollbackErr,
                                  });
                              }
                          } catch (rbThrown) {
                              rollbackFailed = true;
                              console.error('[CRITICAL][dealer/session-action] session minutes rollback threw:', rbThrown?.message || rbThrown);
                          }
                          return rollbackFailed;
                      };

                      let paymentMethod = 'cash_at_table';
                      if (session.member_id) {
                          let deductError = null;
                          try {
                              const deductRes = await getSupabase()
                                  .rpc('commander_adjust_member_balances', {
                                      p_member_id: session.member_id,
                                      p_comp_delta: 0,
                                      p_time_delta: -addMinutes,
                                      p_earned_delta: 0,
                                      p_redeemed_delta: 0
                                  });
                              deductError = deductRes?.error || null;
                          } catch (thrownDeductErr) {
                              deductError = thrownDeductErr;
                          }

                          if (!deductError) {
                              paymentMethod = 'from_balance';
                          } else if (deductError.code === 'P0001') {
                              if (!allowCashAtTable) {
                                  const rollbackFailed = await rollbackAddedMinutes();
                                  await idem.fail();
                                  return res.status(400).json({
                                      success: false,
                                      code: 'INSUFFICIENT_TIME_BALANCE',
                                      error: 'Insufficient Prepaid Time Balance',
                                      ...(rollbackFailed ? { rollback_failed: true } : {}),
                                  });
                              }
                              paymentMethod = 'cash_at_table';
                              try {
                                  let safeStaffId = null;
                                  let safeUserId = caller.staff?.user_id || caller.staff?.linked_user_id || null;
                                  if (caller.staffId) {
                                      const { data: staffRow, error: staffLookupErr } = await getSupabase()
                                          .from('commander_staff')
                                          .select('id')
                                          .eq('id', caller.staffId)
                                          .maybeSingle();
                                      if (!staffLookupErr && staffRow?.id) safeStaffId = staffRow.id;
                                      else if (!safeUserId) safeUserId = caller.staffId;
                                  }
                                  const { error: auditErr } = await getSupabase().from('commander_audit_logs').insert({
                                      venue_id: session.venue_id,
                                      staff_id: safeStaffId,
                                      user_id: safeUserId,
                                      actor_type: 'staff',
                                      actor_name: caller.label,
                                      action: 'time_added_cash_at_table',
                                      action_category: 'table',
                                      target_type: 'commander_table_sessions',
                                      target_id: String(session.id),
                                      target_name: session.player_name || null,
                                      metadata: {
                                          category_detail: 'billing',
                                          member_id: session.member_id,
                                          minutes: addMinutes,
                                          table_number: session.table_number,
                                          seat_number: session.seat_number,
                                          payment_method: 'cash_at_table',
                                      },
                                  });
                                  if (auditErr) {
                                      console.warn('[dealer/session-action] cash_at_table audit warning:', auditErr.message || auditErr);
                                  }
                              } catch (auditThrown) {
                                  console.warn('[dealer/session-action] cash_at_table audit exception:', auditThrown?.message || auditThrown);
                              }
                          } else if (deductError.code === 'P0002') {
                              const rollbackFailed = await rollbackAddedMinutes();
                              await idem.fail();
                              return res.status(404).json({
                                  success: false,
                                  code: 'MEMBER_NOT_FOUND',
                                  error: 'Member Not Found For Time Deduction',
                                  ...(rollbackFailed ? { rollback_failed: true } : {}),
                              });
                          } else {
                              const rollbackFailed = await rollbackAddedMinutes();
                              await idem.fail();
                              return res.status(500).json({
                                  success: false,
                                  error: 'Failed To Charge Member Balance For Added Time',
                                  ...(rollbackFailed ? { rollback_failed: true } : {}),
                              });
                          }

                          const { error: purchaseLogError } = await getSupabase()
                              .from('commander_time_purchases')
                              .insert({
                                  venue_id: session.venue_id,
                                  member_id: session.member_id,
                                  minutes_purchased: addMinutes,
                                  payment_method: paymentMethod,
                                  purchased_by: 'dealer',
                                  created_at: new Date().toISOString(),
                              });
                          if (purchaseLogError) {
                              console.error('[dealer/session-action] FAILED to record time purchase ledger row:', {
                                  session_id: session.id,
                                  member_id: session.member_id,
                                  minutes_purchased: addMinutes,
                                  error: purchaseLogError.message || purchaseLogError
                              });
                          }
                      }

                      broadcastTableSync({ venueId: session.venue_id, tableNumber: tableNum, reason: 'session_add_time' });

                      const responsePayload = {
                          success: true,
                          data: {
                              action: 'add_time',
                              player_name: session.player_name,
                              session_id: session.id,
                              minutes_added: addMinutes,
                              time_added_minutes: newAddedMinutes,
                              payment_method: paymentMethod
                          }
                      };
                      await idem.commit(200, responsePayload);
                      return res.status(200).json(responsePayload);
                  } catch (addTimeErr) {
                      await idem.fail().catch(() => {});
                      throw addTimeErr;
                  }
              }

              /* ─── MOVE PLAYER (same-table OR cross-table) ─────────────── */
              case 'move': {
                  if (!target_seat) {
                      return res.status(400).json({ success: false, error: 'Target Seat Is Required For Move Action' });
                  }

                  const targetSeatNum = parseInt(target_seat, 10);
                  const fromTableNum = tableNum;
                  const targetTableNum = target_table ? parseInt(target_table, 10) : fromTableNum;

                  if (!Number.isInteger(targetSeatNum) || targetSeatNum < 1) {
                      return res.status(400).json({ success: false, error: 'Valid Target Seat Is Required' });
                  }
                  if (!Number.isInteger(targetTableNum) || targetTableNum < 1) {
                      return res.status(400).json({ success: false, error: 'Valid Target Table Is Required' });
                  }
                  if (denyWrongDeviceTable(res, caller, targetTableNum)) return;

                  // Verify target table belongs to this venue and target seat is in bounds
                  const { data: destTable, error: destTableErr } = await getSupabase()
                      .from('commander_tables')
                      .select('id, venue_id, max_seats')
                      .eq('venue_id', session.venue_id)
                      .eq('table_number', targetTableNum)
                      .maybeSingle();
                  if (destTableErr) throw destTableErr;
                  if (!destTable) {
                      return res.status(404).json({ success: false, error: 'Target Table Not Found At This Venue' });
                  }
                  if (destTable.max_seats && targetSeatNum > destTable.max_seats) {
                      return res.status(400).json({ success: false, error: `Seat Must Be Between 1 And ${destTable.max_seats}` });
                  }

                  // Check target seat is empty across BOTH commander_table_sessions AND commander_table_seats.
                  const [{ data: occupied, error: occErr }, { data: seatOccupied, error: seatOccErr }] = await Promise.all([
                      getSupabase()
                          .from('commander_table_sessions')
                          .select('id, player_name')
                          .eq('venue_id', session.venue_id)
                          .eq('table_number', targetTableNum)
                          .eq('seat_number', targetSeatNum)
                          .in('status', ['active', 'paused', 'meal_break'])
                          .limit(1),
                      getSupabase()
                          .from('commander_table_seats')
                          .select('player_name')
                          .eq('venue_id', session.venue_id)
                          .eq('table_number', targetTableNum)
                          .eq('seat_number', targetSeatNum)
                          .eq('status', 'occupied')
                          .limit(1),
                  ]);
                  if (occErr) throw occErr;
                  if (seatOccErr) throw seatOccErr;

                  const occupant = occupied?.[0] || seatOccupied?.[0] || null;
                  if (occupant) {
                      return res.status(400).json({
                          success: false,
                          error: `Table ${targetTableNum} Seat ${targetSeatNum} Is Occupied By ${occupant.player_name || 'Another Player'}`
                      });
                  }

                  // Move: update session table_number + seat_number
                  const { data: movedSession, error: moveError } = await getSupabase()
                      .from('commander_table_sessions')
                      .update({
                          table_number: targetTableNum,
                          seat_number: targetSeatNum,
                          updated_at: new Date().toISOString(),
                      })
                      .eq('id', session.id)
                      .eq('venue_id', session.venue_id)
                      .eq('table_number', tableNum)
                      .eq('seat_number', seatNum)
                      .in('status', ['active', 'paused', 'meal_break'])
                      .select('id')
                      .maybeSingle();

                  if (moveError) throw moveError;
                  if (!movedSession) return staleCashPlayer(res);

                  const venueIdVal = session.venue_id;
                  // Clear old seat
                  noteWrite(await getSupabase()
                      .from('commander_table_seats')
                      .update({ status: 'empty', player_name: null, member_id: null, seated_at: null })
                      .eq('venue_id', venueIdVal)
                      .eq('table_number', fromTableNum)
                      .eq('seat_number', parseInt(seat_number, 10)), 'dealer/session-action:commander_table_seats.update');
                  const movedOut = await releaseGameSeatForTableSeat(getSupabase(), {
                      venueId: venueIdVal,
                      tableNumber: fromTableNum,
                      seatNumber: parseInt(seat_number, 10),
                      moving: true,
                  });
                  noteWrite(movedOut, 'dealer/session-action:commander_seats.update', { venueId: venueIdVal });
                  // The room's feeder order decides whether the player keeps the time they first sat
                  // in this game (a seat change always does); this move used to restart it every time.
                  const movedSeatedAt = await movedSeatTime(getSupabase(), {
                      venueId: venueIdVal,
                      fromTableNumber: fromTableNum,
                      toTableNumber: targetTableNum,
                      seatedAt: movedOut.previous?.[0]?.seated_at,
                  });
                  if (movedOut.previous?.[0]) {
                      noteWrite(await occupyGameSeatForTableSeat(getSupabase(), {
                          venueId: venueIdVal,
                          tableNumber: targetTableNum,
                          seatNumber: targetSeatNum,
                          player: movedOut.previous[0],
                          seatedAt: movedSeatedAt,
                      }), 'dealer/session-action:commander_seats.occupy', { venueId: venueIdVal });
                  }

                  // Occupy new seat
                  noteWrite(await getSupabase()
                      .from('commander_table_seats')
                      .upsert({
                          venue_id: venueIdVal,
                          table_number: targetTableNum,
                          seat_number: targetSeatNum,
                          status: 'occupied',
                          player_name: session.player_name,
                          member_id: session.member_id,
                          seated_at: movedSeatedAt
                      }, { onConflict: 'venue_id,table_number,seat_number' }), 'dealer/session-action:commander_table_seats.upsert');

                  await rerouteOpenServiceRequestsOnSeatMove(getSupabase(), {
                      venueId: venueIdVal,
                      moves: [{
                          fromTableNumber: fromTableNum,
                          fromSeatNumber: parseInt(seat_number, 10),
                          toTableNumber: targetTableNum,
                          toSeatNumber: targetSeatNum,
                          memberId: session.member_id || null,
                          playerName: session.player_name || null,
                      }],
                      reason: 'dealer_session_move',
                  });

                  broadcastTableSync({ venueId: venueIdVal, tableNumber: targetTableNum, reason: 'session_move' });
                  if (fromTableNum !== targetTableNum) {
                      broadcastTableSync({ venueId: venueIdVal, tableNumber: fromTableNum, reason: 'session_move' });
                  }

                  return res.status(200).json({
                      success: true,
                      data: {
                          action: 'move',
                          player_name: session.player_name,
                          from_table: fromTableNum,
                          to_table: targetTableNum,
                          from_seat: parseInt(seat_number, 10),
                          to_seat: targetSeatNum,
                          session_id: session.id
                      }
                  });
              }

              default:
                  return res.status(400).json({ success: false, error: `Unknown Action: ${action}` });
          }
      } catch (err) {
          const policyError = tablePolicyErrorResponse(err);
          if (policyError) return res.status(policyError.status).json(policyError.body);
          console.warn('Session action error:', err?.message || err);
          return res.status(500).json({ success: false, error: 'Failed To Execute Session Action' });
      }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

const CASH_COUNT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function staleCashPlayer(res) {
    return res.status(409).json({ success: false, code: 'STALE_PLAYER', error: 'This Player Moved Or Left The Seat. Refresh Before Continuing' });
}

/** The RPC compares the exact sitting and previous count while holding row locks. */
async function updateCashChipCount(req, res, supabase, { body, caller, venueId, tableNum, seatNum }) {
    const countValue = body.chip_count;
    const count = (typeof countValue === 'number' || (typeof countValue === 'string' && /^\d+$/.test(countValue.trim())))
        ? Number(countValue) : NaN;
    const previous = body.expected_chip_count;
    const sessionId = body.expected_session_id || null;
    const occupancyId = body.expected_occupancy_id || null;
    if (!Number.isInteger(count) || count < 0 || count > MAX_CHIPS
        || !Object.hasOwn(body, 'expected_chip_count')
        || (previous !== null && (!Number.isInteger(previous) || previous < 0 || previous > MAX_CHIPS))
        || (Boolean(sessionId) === Boolean(occupancyId))
        || (sessionId && !CASH_COUNT_UUID_RE.test(sessionId))
        || (occupancyId && !CASH_COUNT_UUID_RE.test(occupancyId))) {
        return res.status(400).json({ success: false, code: 'INVALID_CHIP_UPDATE', error: 'A Valid Chip Count And Current Player Reference Are Required' });
    }
    const { data, error } = await supabase.rpc('commander_set_cash_chip_count', {
        p_venue_id: Number(venueId), p_table_number: tableNum, p_seat_number: seatNum,
        p_chip_count: count, p_expected_session_id: sessionId,
        p_expected_occupancy_id: occupancyId, p_expected_chip_count: previous,
    });
    if (error || !data) {
        console.warn('[dealer/session-action] cash chip update failed:', error?.message || 'Missing result');
        return res.status(503).json({ success: false, code: 'CHIP_UPDATE_UNAVAILABLE', error: 'Unable To Save Chip Count. Please Try Again' });
    }
    if (!data.ok) {
        const messages = {
            TABLE_NOT_FOUND: 'Table Not Found At This Venue',
            TABLE_MODE_CHANGED: 'Table Mode Changed. Refresh Before Updating Chips',
            STALE_PLAYER: 'This Player Moved Or Left The Seat. Refresh Before Updating Chips',
            CHIP_COUNT_CHANGED: 'Another Staff Member Updated This Count. Refresh Before Saving',
            INVALID_CHIP_UPDATE: 'A Valid Chip Count And Current Player Reference Are Required',
        };
        const status = data.code === 'TABLE_NOT_FOUND' ? 404 : data.code === 'INVALID_CHIP_UPDATE' ? 400 : 409;
        return res.status(status).json({ success: false, code: data.code || 'CHIP_UPDATE_CONFLICT', error: messages[data.code] || 'Refresh The Table Before Updating Chips' });
    }
    const actor = await resolveAuditActor(supabase, caller.staff);
    noteWrite(await supabase.from('commander_audit_logs').insert({
        venue_id: Number(venueId), staff_id: actor.staffId, user_id: actor.userId,
        actor_type: actor.actorType, actor_name: caller.label,
        action: 'correct_cash_chip_count', action_category: 'table',
        target_type: sessionId ? 'commander_table_sessions' : 'commander_table_seats',
        target_id: sessionId || occupancyId, target_name: data.player_name || 'Player',
        changes: { current_chips: { old: data.previous_chips, new: count } },
        metadata: { table_number: tableNum, seat_number: seatNum, observational_only: true, source: 'dealer_session_action' },
    }), 'dealer/session-action:cash-chip-audit', { venueId });
    broadcastTableSync({ venueId, tableNumber: tableNum, reason: 'cash_chip_update' });
    const { ok: _ok, ...result } = data;
    return res.status(200).json({ success: true, data: { action: 'cash_chip_update', ...result } });
}

/**
 * Move a desk-seated player in one transaction. The API snapshot identifies
 * the sitting; only the RPC's locked row supplies the chip count and mirrors.
 */
export async function moveSeatOnlyPlayer(res, supabase, { venueId, fromTable, fromSeat, targetSeat, targetTable, caller = null, moveOptions = {} }) {
  const targetSeatNum = parseInt(targetSeat, 10);
  const targetTableNum = targetTable ? parseInt(targetTable, 10) : fromTable;
  if (!Number.isInteger(targetSeatNum) || targetSeatNum < 1) {
    return res.status(400).json({ success: false, error: 'Valid Target Seat Is Required' });
  }
  if (!Number.isInteger(targetTableNum) || targetTableNum < 1) {
    return res.status(400).json({ success: false, error: 'Valid Target Table Is Required' });
  }
  if (caller && denyWrongDeviceTable(res, caller, targetTableNum)) return;
  if (targetTableNum === fromTable && targetSeatNum === fromSeat) {
    return res.status(400).json({ success: false, error: 'Player Is Already In That Seat' });
  }
  const requestId = moveOptions.request_id || null;
  if (requestId && !isFloorRequestId(requestId)) return invalidRequestId(res);
  const expectedIdentity = moveOptions.expected_occupancy_id;
  const hasExpectedCount = Object.hasOwn(moveOptions, 'expected_chip_count');
  const expectedCount = moveOptions.expected_chip_count;
  if ((expectedIdentity != null && !CASH_COUNT_UUID_RE.test(String(expectedIdentity)))
      || (hasExpectedCount && expectedCount !== null && (!Number.isInteger(expectedCount) || expectedCount < 0 || expectedCount > MAX_CHIPS))) {
    return res.status(400).json({ success: false, error: 'A Valid Current Player Reference And Chip Count Are Required' });
  }

  const { data: held, error: heldErr } = await supabase
    .from('commander_table_seats')
    .select('occupancy_id')
    .eq('venue_id', venueId)
    .eq('table_number', fromTable)
    .eq('seat_number', fromSeat)
    .eq('status', 'occupied')
    .limit(1);
  if (heldErr) throw heldErr;
  const actor = caller?.staffId || caller?.staff?.id;
  const { data, error } = await supabase.rpc('commander_tablet_move_untimed_seat', {
    p_venue: Number(venueId),
    p_key: requestId || randomUUID(),
    p_move: {
      source_table_number: fromTable,
      source_seat_number: fromSeat,
      target_table_number: targetTableNum,
      target_seat_number: targetSeatNum,
      source_occupancy_id: held?.[0]?.occupancy_id || null,
      ...(expectedIdentity != null ? { expected_occupancy_id: expectedIdentity } : {}),
      ...(hasExpectedCount ? { expected_chip_count: expectedCount } : {}),
      ...(actor && CASH_COUNT_UUID_RE.test(String(actor)) ? { actor } : {}),
    },
  });
  if (error) {
    const rejection = floorRejection(error, 'SEAT_MOVE_CONFLICT');
    if (rejection) return res.status(rejection.status).json({ success: false, code: rejection.error.code, error: rejection.error.message });
    console.warn('[dealer/session-action] atomic untimed move failed:', error.message || error);
    return res.status(503).json({ success: false, error: 'Unable To Move This Player. Refresh Before Trying Again' });
  }
  if (!data || data.action !== 'move' || Number(data.from_table) !== Number(fromTable)
      || Number(data.from_seat) !== Number(fromSeat) || Number(data.to_table) !== targetTableNum || Number(data.to_seat) !== targetSeatNum) {
    return res.status(503).json({ success: false, error: 'The Move Could Not Be Confirmed. Refresh The Table Before Trying Again' });
  }
  await rerouteOpenServiceRequestsOnSeatMove(supabase, {
    venueId,
    moves: [{
      fromTableNumber: fromTable,
      fromSeatNumber: fromSeat,
      toTableNumber: targetTableNum,
      toSeatNumber: targetSeatNum,
      playerName: data.player_name || null,
    }],
    reason: 'dealer_untimed_seat_move',
  });
  broadcastTableSync({ venueId, tableNumber: targetTableNum, reason: 'seat_move' });
  if (fromTable !== targetTableNum) broadcastTableSync({ venueId, tableNumber: fromTable, reason: 'seat_move' });
  return res.status(200).json({ success: true, data });
}

/** Timer-style actions a desk-seated (untimed) player can take. */
export const SEAT_ONLY_ACTIONS = new Set(['pause', 'resume', 'meal_break', 'missed_blinds']);

/**
 * The seat-row update for an away/missed-blind action on a seat without a
 * time-billing session. Pure: returns { update, note } or { error }.
 * seat: the current commander_table_seats row.
 */
export function seatOnlyAwayUpdate(seat, action, nowIso) {
  const away = seat?.away_status || null;
  switch (action) {
    case 'pause':
      if (away === 'paused') return { update: null, note: 'Already paused' };
      if (away === 'meal_break') return { error: `${seat.player_name || 'Player'} Is On Meal Break - Resume First` };
      return { update: { away_status: 'paused', away_since: nowIso } };
    case 'meal_break':
      if (away === 'meal_break') return { update: null, note: 'Already on meal break' };
      // Keep the start of an existing pause so the away clock is not reset.
      return { update: { away_status: 'meal_break', away_since: seat?.away_since || nowIso } };
    case 'resume':
      if (!away) return { update: null, note: 'Already active' };
      return { update: { away_status: null, away_since: null } };
    case 'missed_blinds':
      return { update: { missed_blinds: (Number(seat?.missed_blinds) || 0) + 1 } };
    default:
      return { error: `Unknown Action: ${action}` };
  }
}

export async function seatOnlyAwayAction(res, supabase, { venueId, tableNumber, seatNumber, action, expectedOccupancyId = null }) {
  const { data: rows, error: seatErr } = await supabase
    .from('commander_table_seats')
    .select('player_name, member_id, away_status, away_since, missed_blinds, occupancy_id')
    .eq('venue_id', venueId)
    .eq('table_number', tableNumber)
    .eq('seat_number', seatNumber)
    .eq('status', 'occupied')
    .limit(1);
  if (seatErr) throw seatErr;
  const seat = rows?.[0];
  if (expectedOccupancyId && expectedOccupancyId !== seat?.occupancy_id) return staleCashPlayer(res);
  if (!seat) {
    return res.status(404).json({ success: false, error: 'No Player Is Seated At This Seat' });
  }
  const { update, note, error } = seatOnlyAwayUpdate(seat, action, new Date().toISOString());
  if (error) return res.status(400).json({ success: false, error });
  let after = seat;
  if (update) {
    let updateQuery = supabase
      .from('commander_table_seats')
      .update(update)
      .eq('venue_id', venueId)
      .eq('table_number', tableNumber)
      .eq('seat_number', seatNumber)
      .eq('status', 'occupied');
    if (expectedOccupancyId) updateQuery = updateQuery.eq('occupancy_id', expectedOccupancyId);
    const { data: saved, error: updErr } = await updateQuery.select('player_name, away_status, away_since, missed_blinds');
    if (updErr) throw updErr;
    if (!saved || saved.length === 0) {
      return res.status(409).json({ success: false, error: 'The Seat Changed - Refresh And Try Again' });
    }
    after = saved[0];
  }
  broadcastTableSync({ venueId, tableNumber, reason: `seat_${action}` });
  return res.status(200).json({
    success: true,
    data: {
      action,
      player_name: seat.player_name,
      session_id: null,
      seat_status: after.away_status || 'active',
      missed_blinds_count: Number(after.missed_blinds) || 0,
      ...(action === 'meal_break' ? { duration_minutes: 30 } : {}),
      ...(note ? { note } : {}),
    },
  });
}

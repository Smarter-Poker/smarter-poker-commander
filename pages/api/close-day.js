/**
 * Close Day API
 * GET  /api/commander/close-day - Recent close records + optional PIN-safe live Z-Report & readiness summary
 * POST /api/commander/close-day - Atomic force-close, clock-out remaining staff, reopen day, or persist day close
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { hasRecordedRoomOpening, OPEN_DAY_REQUIRED } from '../../src/lib/commander/roomOpening';
import { guardStaff, guardManager, verifyPin } from '../../src/lib/commander/auth';
import { denyCrossVenue } from '../../src/lib/commander/venueScope';
import { openPinGate, sendPinRefusal } from '../../src/lib/commander/pinGuessBudget';
import { logAudit } from '../../src/lib/commander/audit';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { businessDateKey, businessDayRange, isDateKey } from '../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../src/lib/commander/venueTimeZone';
import { parseBreakMeta, encodeNotesWithBreak, computeNetHoursWorked } from './time-clock';
import { releaseAllTableSeatsForVenue } from '../../src/lib/commander/tableSeatMirror';
import { noteWrite } from '../../src/lib/commander/writeGuard';
import { captureRoomSnapshot, findRestorableSnapshot, restoreRoomSnapshot, summarizeSnapshot, SNAPSHOT_ACTION } from '../../src/lib/commander/roomSnapshot';
import { tournamentMoney, TOURNAMENT_MONEY_COLUMNS, TOURNAMENT_ENTRY_MONEY_COLUMNS } from '../../src/lib/commander/tournamentMoney';
import { isCompAwardReversal } from '../../src/lib/commander/compVoids';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../src/lib/commander/roleGuard';
import { PROMO_PAYOUT_PREFIX } from '../../src/lib/commander/cageTags';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import { resolveApprovingStaff } from '../../src/lib/commander/dualCustody';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('close-day');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function classifyCashTxType(tx) {
  if (!tx) return 'buy_in';
  if (tx.type === 'chip_fill' || tx.type === 'table_credit') return tx.type;
  const notes = String(tx.notes || '');
  if (notes.startsWith('[CHIP FILL]')) return 'chip_fill';
  if (notes.startsWith('[TABLE CREDIT]')) return 'table_credit';
  if (notes.startsWith(PROMO_PAYOUT_PREFIX)) return 'promo_payout';
  return tx.type || 'buy_in';
}

export function buildCageZReport(rows, openingBank = 0) {
  const normalized = (rows || []).map((tx) => ({
    ...tx,
    type: classifyCashTxType(tx),
  }));
  const active = normalized.filter((t) => !t.voided_at && t.type !== 'void');
  const voided = normalized.filter((t) => Boolean(t.voided_at) && t.type !== 'void');

  const buyInsOnly = active.filter((t) => t.type === 'buy_in' || t.type === 'add_on');
  const timeSales = active.filter((t) => t.type === 'time_purchase');
  const memberships = active.filter((t) => t.type === 'membership');
  const cashOuts = active.filter((t) => t.type === 'cash_out');
  const chipFills = active.filter((t) => t.type === 'chip_fill');
  const tableCredits = active.filter((t) => t.type === 'table_credit');
  const promoPayouts = active.filter((t) => t.type === 'promo_payout');

  const sum = (list) => roundMoney(list.reduce((s, t) => s + (parseFloat(t.amount) || 0), 0));

  const buyInsOnlyTotal = sum(buyInsOnly);
  const timeSalesTotal = sum(timeSales);
  const membershipsTotal = sum(memberships);
  const totalCashOuts = sum(cashOuts);
  const allMoneyIn = [...buyInsOnly, ...timeSales, ...memberships];
  const totalBuyIns = sum(allMoneyIn);

  let cashIn = 0;
  let cardIn = 0;
  let otherIn = 0;
  for (const t of allMoneyIn) {
    const amt = parseFloat(t.amount) || 0;
    const method = String(t.payment_method || 'cash').toLowerCase();
    if (method === 'cash') cashIn += amt;
    else if (method === 'card' || method === 'credit') cardIn += amt;
    else otherIn += amt;
  }

  let cashOutPaidCash = 0;
  for (const t of cashOuts) {
    const amt = parseFloat(t.amount) || 0;
    const method = String(t.payment_method || 'cash').toLowerCase();
    if (method === 'cash') cashOutPaidCash += amt;
  }

  let promoPayoutCash = 0;
  for (const t of promoPayouts) {
    if (String(t.payment_method || 'cash').toLowerCase() === 'cash') promoPayoutCash += parseFloat(t.amount) || 0;
  }

  cashIn = roundMoney(cashIn);
  cashOutPaidCash = roundMoney(cashOutPaidCash);
  promoPayoutCash = roundMoney(promoPayoutCash);
  const bank = roundMoney(openingBank);
  // The drawer starts the day with the opening bank recorded at Open Day
  // (QA 2026-12-07: the bank was recorded and then never used).
  const expectedCashDrawer = roundMoney(bank + cashIn - cashOutPaidCash - promoPayoutCash);

  return {
    total_buy_ins: totalBuyIns,
    buy_ins_only: buyInsOnlyTotal,
    total_cash_outs: totalCashOuts,
    buy_in_count: allMoneyIn.length,
    cash_out_count: cashOuts.length,
    total_time_sales: timeSalesTotal,
    total_memberships: membershipsTotal,
    total_chip_fills: sum(chipFills),
    total_table_credits: sum(tableCredits),
    net_drop: roundMoney(totalBuyIns - totalCashOuts),
    total_promo_payouts: sum(promoPayouts),
    promo_payout_count: promoPayouts.length,
    promo_payout_cash: promoPayoutCash,
    opening_bank: bank,
    void_count: voided.length,
    void_total: sum(voided),
    expected_cash_drawer: expectedCashDrawer,
    cash_in: cashIn,
    card_in: roundMoney(cardIn),
    other_in: roundMoney(otherIn),
    cash_out_cash: cashOutPaidCash,
  };
}

/**
 * The opening cage bank Open Day recorded for this business day, or null when
 * the day was not opened through Open Day (then the drawer starts at $0).
 */
export const OPEN_GAME_STATUSES = ['running', 'breaking', 'waiting'];

export function openingBankForDay(settingsRow, dayKey) {
  const rec = settingsRow?.desk_customization?.tc_config?.last_open_day;
  if (!rec || rec.business_date !== dayKey) return null;
  const n = Number(rec.opening_bank);
  return Number.isFinite(n) && n >= 0 ? roundMoney(n) : null;
}

// Auth: GET requires any authenticated staff; POST requires manager/owner role.
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    if (req.method === 'GET') {
      const staff = await guardStaff(req, res);
      if (!staff) return;
      // Z-report totals and cage counts: same audience as the cashier ledger.
      if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Close Day Reports')) return;
      return listCloses(req, res, staff);
    }

    if (req.method === 'POST') {
      const staff = await guardManager(req, res);
      if (!staff) return;
      return handlePost(req, res, staff);
    }

    return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

async function handlePost(req, res, staff) {
  const { action } = req.body || {};
  if (action === 'force_close') return forceCloseRoom(req, res, staff);
  if (action === 'clock_out_staff') return clockOutRemainingStaff(req, res, staff);
  if (action === 'reopen_day') return reopenBusinessDay(req, res, staff);
  if (action === 'restore_room') return restoreRoom(req, res, staff);
  return closeDay(req, res, staff);
}

/**
 * Atomic server-side Force Close All:
 * 1. Closes all active games in commander_games
 * 2. Releases all open tables (in_use / reserved) to status='available' with current_game_id=null
 * 3. Ends all active/paused/meal_break table sessions (prepaid refund + post-paid charge calc)
 * 4. Cancels all active waitlist entries (waiting + called)
 * 5. Optionally clocks out remaining staff if clock_out_staff=true
 * 6. Sets commander_venue_settings.room_open = false
 */
async function forceCloseRoom(req, res, staff) {
  const { venue_id, clock_out_staff = false } = req.body || {};
  const venueId = parseInt(venue_id ?? staff.venue_id, 10);
  if (!Number.isInteger(venueId)) {
    return res.status(400).json({ success: false, error: { code: 'MISSING_FIELDS', message: 'Venue ID Required' } });
  }
  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

  const supabase = getSupabase();
  const now = new Date();
  const nowIso = now.toISOString();
  const staffId = staff.id || staff.user_id || staff.linked_user_id || null;

  try {
    const counts = {
      games_closed: 0,
      tables_released: 0,
      sessions_ended: 0,
      waitlist_cleared: 0,
      staff_clocked_out: 0,
      room_open: false,
    };

    // 0. Photograph the room first, so a Close Day pressed by mistake can be
    // put back (src/lib/commander/roomSnapshot.js). Never blocks the close.
    try {
      const snapshot = await captureRoomSnapshot(supabase, venueId, nowIso);
      if (snapshot) {
        noteWrite(await supabase.from('commander_system_log').insert({
          venue_id: venueId,
          action: SNAPSHOT_ACTION,
          details: snapshot,
          performed_by: staffId,
          performed_by_name: staff.display_name || staff.name || 'Staff',
        }), 'close-day:close_day_snapshot.insert', { venueId });
      }
    } catch (snapshotErr) {
      console.warn('[close-day] Room snapshot skipped:', snapshotErr?.message || snapshotErr);
    }

    // 1. Close every open game for this venue: 'running', 'breaking' and
    // 'waiting' (open with a list but not yet dealing). Leaving 'waiting'
    // out reported "0 Games Closed" while a game was still open (QA 2026-12-07).
    const { data: closedGames, error: gamesErr } = await supabase
      .from('commander_games')
      .update({ status: 'closed', closed_at: nowIso })
      .eq('venue_id', venueId)
      .in('status', OPEN_GAME_STATUSES)
      .select('id');
    if (gamesErr) throw gamesErr;
    counts.games_closed = (closedGames || []).length;

    // 2. Release all open/reserved tables to valid status='available' (never invalid 'closed')
    const { data: releasedTables, error: tablesErr } = await supabase
      .from('commander_tables')
      .update({
        status: 'available',
        current_game_id: null,
        mode: 'inactive',
        table_purpose: null,
        game_type: null,
        stakes: null,
      })
      .eq('venue_id', venueId)
      .in('status', ['in_use', 'reserved'])
      .select('id');
    if (tablesErr) throw tablesErr;
    counts.tables_released = (releasedTables || []).length;

    // 3. End all active/paused/meal_break table sessions cleanly
    const { data: openSessions, error: sessionsFetchErr } = await supabase
      .from('commander_table_sessions')
      .select('*')
      .eq('venue_id', venueId)
      .in('status', ['active', 'paused', 'meal_break'])
      .limit(500);
    if (sessionsFetchErr) throw sessionsFetchErr;

    const { data: venueSettings, error: venueSettingsErr } = await supabase
      .from('commander_venue_settings')
      .select('time_billing_rate')
      .eq('venue_id', venueId)
      .maybeSingle();
    if (venueSettingsErr) {
      console.error('[close-day] Venue settings lookup error:', venueSettingsErr.message || venueSettingsErr);
    }
    const defaultHourlyRate = Number.isFinite(Number(venueSettings?.time_billing_rate))
      ? Number(venueSettings.time_billing_rate)
      : 0;

    for (const session of (openSessions || [])) {
      const totalAllocatedMinutes = (Number(session.time_allocated_minutes) || 0) + (Number(session.time_added_minutes) || 0);
      const isPrepaid = totalAllocatedMinutes > 0 && ['active', 'paused', 'meal_break'].includes(session.status);

      const priorPaused = Number(session.total_paused_minutes) || 0;
      const pausedMs = session.paused_at ? new Date(session.paused_at).getTime() : NaN;
      const openPaused = Number.isFinite(pausedMs)
        ? Math.max(0, Math.round((now.getTime() - pausedMs) / 60000))
        : 0;
      const finalPaused = priorPaused + openPaused;

      if (isPrepaid) {
        // Prepaid session (active, paused, or meal_break): refund unused minutes and NEVER bill as post-paid
        const startedMs = session.started_at ? new Date(session.started_at).getTime() : now.getTime();
        const rawElapsedSeconds = Number.isFinite(startedMs)
          ? Math.max(0, Math.floor((now.getTime() - startedMs) / 1000))
          : 0;
        const effectiveElapsedSeconds = Math.max(0, rawElapsedSeconds - finalPaused * 60);
        const unusedMinutes = Math.floor(Math.max(0, totalAllocatedMinutes * 60 - effectiveElapsedSeconds) / 60);

        let endedPrepaid = false;
        const { data: endedSession, error: rpcErr } = await supabase
          .rpc('commander_end_table_session', { p_session_id: session.id, p_ended_by: staffId });

        if (!rpcErr && endedSession && endedSession.id) {
          endedPrepaid = true;
        } else {
          // Direct prepaid completion fallback (e.g. for paused / meal_break sessions not accepted by RPC)
          const { data: updatedPrepaid, error: prepaidErr } = await supabase
            .from('commander_table_sessions')
            .update({
              status: 'ended',
              ended_at: nowIso,
              paused_at: null,
              total_paused_minutes: finalPaused,
              total_charge: 0,
              duration_minutes: Math.round(effectiveElapsedSeconds / 60),
              ended_by: staffId,
            })
            .eq('id', session.id)
            .eq('venue_id', venueId)
            .in('status', ['active', 'paused', 'meal_break'])
            .select('id')
            .maybeSingle();
          if (prepaidErr) throw prepaidErr;
          if (updatedPrepaid?.id) endedPrepaid = true;
        }

        if (endedPrepaid) {
          counts.sessions_ended++;
          if (session.member_id && unusedMinutes > 0) {
            const { error: refundErr } = await supabase.rpc('commander_adjust_member_balances', {
              p_member_id: session.member_id,
              p_comp_delta: 0,
              p_time_delta: unusedMinutes,
              p_earned_delta: 0,
              p_redeemed_delta: 0,
            });
            if (refundErr) {
              console.warn('[close-day/force_close] refund warning:', refundErr.message || refundErr);
            }
          }
        }
        continue;
      }

      // Post-paid session: compute billable duration & mark completed
      const rawRate = session.rate_per_hour;
      const parsedRate = (rawRate !== null && rawRate !== undefined && rawRate !== '') ? Number(rawRate) : NaN;
      const ratePerHour = (Number.isFinite(parsedRate) && parsedRate > 0) ? parsedRate : defaultHourlyRate;
      const startedMs = session.started_at ? new Date(session.started_at).getTime() : now.getTime();
      const billableMs = Math.max(0, Math.max(0, now.getTime() - startedMs) - finalPaused * 60000);
      const halfHours = billableMs > 0 ? Math.ceil((billableMs / 3600000) * 2) : 0;
      const totalCharge = roundMoney((halfHours / 2) * ratePerHour);
      const durationMinutes = Math.round(billableMs / 60000);

      const { data: updatedSess, error: postPaidErr } = await supabase
        .from('commander_table_sessions')
        .update({
          status: 'ended',
          ended_at: nowIso,
          paused_at: null,
          total_paused_minutes: finalPaused,
          rate_per_hour: ratePerHour,
          total_charge: totalCharge,
          duration_minutes: durationMinutes,
          ended_by: staffId,
        })
        .eq('id', session.id)
        .eq('venue_id', venueId)
        .in('status', ['active', 'paused', 'meal_break'])
        .select('id')
        .maybeSingle();
      if (postPaidErr) throw postPaidErr;

      if (updatedSess?.id) counts.sessions_ended++;
    }

    // 4. Clear all active waitlist entries (waiting + called)
    const { data: clearedWaitlist, error: wlErr } = await supabase
      .from('commander_waitlist')
      .update({ status: 'removed' })
      .eq('venue_id', venueId)
      .in('status', ['waiting', 'called'])
      .select('id');
    if (wlErr) throw wlErr;
    counts.waitlist_cleared = (clearedWaitlist || []).length;

    // 4b. Empty every seat on the games just closed. A closed game with an
    // 'occupied' seat reads as a seated player on the next business day.
    const closedGameIds = (closedGames || []).map((g) => g.id);
    if (closedGameIds.length > 0) {
      const { error: seatsErr } = await supabase
        .from('commander_seats')
        .update({ status: 'empty', player_id: null, player_name: null, buyin_amount: null, seated_at: null })
        .in('game_id', closedGameIds)
        .neq('status', 'empty');
      if (seatsErr) throw seatsErr;
    }

    // 4b-2. Empty the table-side record of the same seats. Seating checks both
    // records, so a seat left 'occupied' here is refused as taken tomorrow.
    const { error: tableSeatsErr } = await releaseAllTableSeatsForVenue(supabase, venueId);
    if (tableSeatsErr) throw tableSeatsErr;

    // 4b-3. Resolve floor calls nobody closed. Left open, last night's call
    // greets the morning shift as a day-old priority alert on every screen.
    const { data: resolvedCalls, error: callsErr } = await supabase
      .from('commander_floor_calls')
      .update({ status: 'resolved', resolution: 'Closed With The Business Day' })
      .eq('venue_id', venueId)
      .in('status', ['pending', 'acknowledged', 'en_route'])
      .select('id');
    if (callsErr) throw callsErr;
    counts.floor_calls_resolved = (resolvedCalls || []).length;

    // 4c. End open dealer downs and return those dealers to the string. Left
    // open, a down keeps accruing minutes overnight and the dealer starts the
    // next day shown as dealing at a table with no game.
    const { data: endedDowns, error: downsErr } = await supabase
      .from('commander_dealer_rotations')
      .update({ ended_at: nowIso })
      .eq('venue_id', venueId)
      .is('ended_at', null)
      .select('id');
    if (downsErr) throw downsErr;
    counts.dealer_downs_ended = (endedDowns || []).length;

    const { error: dealersErr } = await supabase
      .from('commander_dealers')
      .update({ current_status: 'available', break_started_at: null })
      .eq('venue_id', venueId)
      .in('current_status', ['dealing', 'on_break']);
    if (dealersErr) throw dealersErr;

    // 5. Optional: clock out remaining open time-clock entries
    if (clock_out_staff) {
      counts.staff_clocked_out = await performClockOutAll(supabase, venueId, now);
    }

    // 6. Set room_open = false in commander_venue_settings
    const { error: roomCloseErr } = await supabase
      .from('commander_venue_settings')
      .upsert({
        venue_id: venueId,
        room_open: false,
        updated_at: nowIso,
        updated_by: staffId,
      }, { onConflict: 'venue_id' });
    if (roomCloseErr) throw roomCloseErr;

    await logAudit({
      venueId,
      staffId,
      actorType: 'staff',
      action: 'force_close_room',
      actionCategory: 'settings',
      targetType: 'venue',
      targetId: venueId,
      changes: counts,
      req,
    });

    return res.status(200).json({ success: true, data: counts });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Force close room error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Force Close Room' } });
  }
}

async function performClockOutAll(supabase, venueId, now) {
  const nowIso = now.toISOString();
  const { data: openEntries, error } = await supabase
    .from('commander_time_clock')
    .select('*')
    .eq('venue_id', venueId)
    .is('clock_out', null)
    .limit(200);
  if (error) throw error;

  let clockedOut = 0;
  for (const entry of (openEntries || [])) {
    const meta = parseBreakMeta(entry);
    let totalBreakMins = meta.break_minutes;
    if (meta.on_break && meta.break_start) {
      const breakStartMs = new Date(meta.break_start).getTime();
      if (Number.isFinite(breakStartMs)) {
        totalBreakMins += Math.max(0, Math.round((now.getTime() - breakStartMs) / 60000));
      }
    }
    const hoursWorked = computeNetHoursWorked(entry.clock_in || nowIso, nowIso, totalBreakMins);

    const { data: updated, error: clockOutErr } = await supabase
      .from('commander_time_clock')
      .update({
        clock_out: nowIso,
        hours_worked: hoursWorked,
      })
      .eq('id', entry.id)
      .eq('venue_id', venueId)
      .is('clock_out', null)
      .select('id')
      .maybeSingle();

    if (clockOutErr) throw clockOutErr;
    if (updated?.id) clockedOut++;
  }
  return clockedOut;
}

async function clockOutRemainingStaff(req, res, staff) {
  const { venue_id } = req.body || {};
  const venueId = parseInt(venue_id ?? staff.venue_id, 10);
  if (!Number.isInteger(venueId)) {
    return res.status(400).json({ success: false, error: { code: 'MISSING_FIELDS', message: 'Venue ID Required' } });
  }
  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

  try {
    const staffClockedOut = await performClockOutAll(getSupabase(), venueId, new Date());
    await logAudit({
      venueId,
      staffId: staff.id || staff.user_id || null,
      actorType: 'staff',
      action: 'clock_out_all_staff',
      actionCategory: 'staff',
      targetType: 'venue',
      targetId: venueId,
      changes: { staff_clocked_out: staffClockedOut },
      req,
    });
    return res.status(200).json({ success: true, data: { staff_clocked_out: staffClockedOut } });
  } catch (error) {
    console.warn('Clock out remaining staff error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Clock Out Remaining Staff' } });
  }
}

async function reopenBusinessDay(req, res, staff) {
  const { venue_id, owner_pin } = req.body || {};
  const venueId = parseInt(venue_id ?? staff.venue_id, 10);
  if (!Number.isInteger(venueId)) {
    return res.status(400).json({ success: false, error: { code: 'MISSING_FIELDS', message: 'Venue ID Required' } });
  }
  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

  try {
    let authorizedOwner = staff.role === 'owner' ? staff : null;
    if (owner_pin) {
      // 2026-12-08 (wave 2): a manager session could try every owner PIN here.
      const pinGate = await openPinGate(getSupabase(), { staff, venueId, tag: 'close-day/reopen' });
      if (pinGate.refusal) return sendPinRefusal(res, pinGate.refusal);
      const pinStaff = await verifyPin(venueId, String(owner_pin));
      if (!pinStaff || pinStaff.role !== 'owner') {
        const down = await pinGate.fail();
        if (down) return sendPinRefusal(res, down);
        return res.status(403).json({
          success: false,
          error: { code: 'OWNER_PIN_REQUIRED', message: 'Valid Owner PIN Required To Reopen Closed Day' },
        });
      }
      authorizedOwner = pinStaff;
    }

    if (!authorizedOwner) {
      return res.status(403).json({
        success: false,
        error: { code: 'OWNER_PIN_REQUIRED', message: 'Owner PIN Required To Reopen Closed Day' },
      });
    }

    const { data: openingSettings, error: openingError } = await getSupabase()
      .from('commander_venue_settings').select('desk_customization').eq('venue_id', venueId).maybeSingle();
    if (openingError) throw openingError;
    if (!hasRecordedRoomOpening(openingSettings)) return res.status(409).json(OPEN_DAY_REQUIRED);

    const nowIso = new Date().toISOString();
    const { error } = await getSupabase()
      .from('commander_venue_settings')
      .upsert({
        venue_id: venueId,
        room_open: true,
        updated_at: nowIso,
        updated_by: authorizedOwner.id || staff.id || null,
      }, { onConflict: 'venue_id' });
    if (error) throw error;

    await logAudit({
      venueId,
      staffId: authorizedOwner.id || staff.id || null,
      actorType: 'staff',
      action: 'reopen_day',
      actionCategory: 'settings',
      targetType: 'venue',
      targetId: venueId,
      changes: { room_open: true, reopened_by: authorizedOwner.display_name || authorizedOwner.name || 'Owner' },
      req,
    });

    // Tell the screen whether the room as it stood before the close can be
    // put back, so it can offer that in the same breath.
    let restoreAvailable = null;
    try {
      const snap = await findRestorableSnapshot(getSupabase(), venueId);
      restoreAvailable = snap ? summarizeSnapshot(snap.details) : null;
    } catch (snapErr) {
      console.warn('[close-day] Snapshot lookup skipped:', snapErr?.message || snapErr);
    }

    return res.status(200).json({
      success: true,
      data: {
        room_open: true,
        reopened_by: authorizedOwner.display_name || authorizedOwner.name || 'Owner',
        restore_available: restoreAvailable,
      },
    });
  } catch (error) {
    console.warn('Reopen day error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Reopen Room' } });
  }
}

/**
 * Put tables, seats and the waitlist back as they were just before the last
 * force close. Only on a room that has been reopened (an owner's decision),
 * and only once per close.
 */
async function restoreRoom(req, res, staff) {
  const venueId = parseInt((req.body || {}).venue_id ?? staff.venue_id, 10);
  if (!Number.isInteger(venueId)) {
    return res.status(400).json({ success: false, error: { code: 'MISSING_FIELDS', message: 'Venue ID Required' } });
  }
  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

  try {
    const supabase = getSupabase();
    const { data: settings, error: settingsErr } = await supabase
      .from('commander_venue_settings').select('room_open').eq('venue_id', venueId).maybeSingle();
    if (settingsErr) throw settingsErr;
    if (!settings?.room_open) {
      return res.status(409).json({
        success: false,
        error: { code: 'ROOM_CLOSED', message: 'Reopen The Room Before Restoring It' },
      });
    }

    const snap = await findRestorableSnapshot(supabase, venueId);
    if (!snap) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOTHING_TO_RESTORE', message: 'There Is No Recent Close To Restore From' },
      });
    }

    const counts = await restoreRoomSnapshot(supabase, venueId, snap);
    await logAudit({
      venueId,
      staffId: staff.id || null,
      actorType: 'staff',
      action: 'restore_room',
      actionCategory: 'settings',
      targetType: 'venue',
      targetId: venueId,
      changes: counts,
      req,
    });
    const restored = { success: true, data: counts };
    return res.status(200).json(restored);
  } catch (error) {
    console.warn('Restore room error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Restore The Room' } });
  }
}

async function closeDay(req, res, staff) {
  const {
    venue_id,
    closed_by_name,
    shift_notes,
    report_snapshot,
    totals,
    actual_cash_count,
    cash_variance,
    override_owner_pin,
  } = req.body || {};

  const venueId = parseInt(venue_id ?? staff.venue_id, 10);
  if (!Number.isInteger(venueId)) {
    return res.status(400).json({ success: false, error: { code: 'MISSING_FIELDS', message: 'Venue ID Required' } });
  }

  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

  try {
    const supabase = getSupabase();
    const staffId = (staff && typeof staff === 'object' && staff.id) ? staff.id : null;

    // The close belongs to the venue's business day, not the UTC date.
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), venueId);
    const todayDateKey = businessDateKey(new Date(), timeZone, rolloverHour);

    // Daily Lock Check: if already closed today, require verified Owner session or verified Owner PIN (NEVER trust req.body.closed_by_role)
    const { data: existingToday, error: existingErr } = await supabase
      .from('commander_day_closes')
      .select('id, close_date, closed_by_name')
      .eq('venue_id', venueId)
      .eq('close_date', todayDateKey)
      .maybeSingle();
    if (existingErr) throw existingErr;

    // 2026-12-10 (lane CMD-C): the close is filed under the person who was
    // verified: the manager PIN the Close Day screen took (sent as a signed
    // override session) or, without one, the session on the device. The
    // request's closed_by_name used to win, so a close could be filed under
    // anybody's name; it is now only a fallback for a session with no name.
    const approving = await resolveApprovingStaff(req, staff);
    if (approving.error) {
      return res.status(approving.error.status).json({
        success: false,
        error: { code: 'INVALID_OVERRIDE', message: approving.error.message },
      });
    }
    const closer = approving.staff && approving.staff !== true ? approving.staff : staff;
    let verifiedCloserRole = closer.role || staff.role || 'manager';
    let verifiedCloserId = closer.id || staffId;
    let verifiedCloserName = closer.display_name || closer.name || closed_by_name || null;

    if (override_owner_pin) {
      // 2026-12-08 (wave 2): a manager session could try every owner PIN here.
      const pinGate = await openPinGate(supabase, { staff, venueId, tag: 'close-day/amend' });
      if (pinGate.refusal) return sendPinRefusal(res, pinGate.refusal);
      const pinStaff = await verifyPin(venueId, String(override_owner_pin));
      if (!pinStaff || pinStaff.role !== 'owner') {
        const down = await pinGate.fail();
        if (down) return sendPinRefusal(res, down);
        return res.status(403).json({
          success: false,
          error: {
            code: 'OWNER_PIN_REQUIRED',
            message: 'Valid Owner PIN Required To Amend Closed Day.',
          },
        });
      }
      verifiedCloserRole = pinStaff.role;
      verifiedCloserId = pinStaff.id || verifiedCloserId;
      verifiedCloserName = pinStaff.display_name || verifiedCloserName;
    }

    if (existingToday && verifiedCloserRole !== 'owner' && staff.role !== 'owner') {
      return res.status(409).json({
        success: false,
        error: {
          code: 'DAY_ALREADY_CLOSED',
          message: 'Business Day Already Closed. Owner PIN Required To Amend.',
        },
      });
    }

    const mergedTotals = {
      ...(totals && typeof totals === 'object' ? totals : {}),
      ...(actual_cash_count !== undefined && actual_cash_count !== null && actual_cash_count !== ''
        ? { actual_cash_count: roundMoney(actual_cash_count) }
        : {}),
      ...(cash_variance !== undefined && cash_variance !== null && cash_variance !== ''
        ? { cash_variance: roundMoney(cash_variance) }
        : {}),
    };

    const mergedSnapshot = {
      ...(report_snapshot && typeof report_snapshot === 'object' ? report_snapshot : {}),
      time_zone: timeZone,
      closed_by_role: verifiedCloserRole,
      amended: Boolean(existingToday),
    };

    const { data: close, error } = await supabase
      .from('commander_day_closes')
      .upsert({
        venue_id: venueId,
        close_date: businessDateKey(new Date(), timeZone, rolloverHour),
        closed_by: verifiedCloserId,
        closed_by_name: verifiedCloserName,
        report_snapshot: mergedSnapshot,
        shift_notes: shift_notes || null,
        totals: mergedTotals,
      }, { onConflict: 'venue_id,close_date' })
      .select()
      .maybeSingle();

    if (error) throw error;

    // CD-P0-7: Always mark the room closed in commander_venue_settings
    const { error: roomCloseErr } = await supabase
      .from('commander_venue_settings')
      .upsert({
        venue_id: venueId,
        room_open: false,
        updated_at: new Date().toISOString(),
        updated_by: verifiedCloserId,
      }, { onConflict: 'venue_id' });
    if (roomCloseErr) throw roomCloseErr;

    await logAudit({
      venueId,
      staffId,
      actorType: 'staff',
      action: existingToday ? 'amend_close_day' : 'close_day',
      actionCategory: 'settings',
      targetType: 'day_close',
      targetId: close?.id || todayDateKey,
      changes: {
        close_date: todayDateKey,
        closed_by_name: close?.closed_by_name || closed_by_name,
        net_drop: mergedTotals.net_drop ?? null,
        actual_cash_count: mergedTotals.actual_cash_count ?? null,
        cash_variance: mergedTotals.cash_variance ?? null,
        room_open: false,
      },
      req,
    });

    return res.status(200).json({ success: true, data: { close, room_open: false } });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Close day error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

async function listCloses(req, res, staff) {
  const { venue_id, date, limit = 14, include_summary } = req.query;

  const venueId = parseInt(venue_id ?? staff.venue_id, 10);
  if (!Number.isInteger(venueId)) {
    return res.status(400).json({ success: false, error: { code: 'MISSING_FIELDS', message: 'Venue ID Required' } });
  }

  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

  try {
    const supabase = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
    const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);

    let query = supabase
      .from('commander_day_closes')
      .select('*')
      .eq('venue_id', venueId)
      .order('close_date', { ascending: false })
      .limit(Math.min(parseInt(limit, 10) || 14, 365));

    if (date && isDateKey(String(date))) query = query.eq('close_date', String(date));

    const { data: closes, error } = await query;
    if (error) throw error;

    const payload = {
      closes: closes || [],
      today_key: todayKey,
      time_zone: timeZone,
    };

    if (include_summary === '1' || include_summary === 'true') {
      const range = businessDayRange(todayKey, timeZone, rolloverHour);
      const [
        cashRes,
        tourneysTodayRes,
        activeTourneysRes,
        compsRes,
        clockOpenRes,
        floorCallsRes,
        handoffsRes,
        settingsRes,
      ] = await Promise.all([
        supabase
          .from('commander_cash_transactions')
          .select('id, type, amount, payment_method, notes, voided_at, created_at')
          .eq('venue_id', venueId)
          .gte('created_at', range.start)
          .lt('created_at', range.end)
          .limit(2000),
        supabase
          .from('commander_tournaments')
          .select(TOURNAMENT_MONEY_COLUMNS)
          .eq('venue_id', venueId)
          .gte('scheduled_start', range.start)
          .lt('scheduled_start', range.end)
          .limit(100),
        supabase
          .from('commander_tournaments')
          .select('id, name, status')
          .eq('venue_id', venueId)
          .in('status', ['registration', 'running', 'paused', 'final_table'])
          .limit(50),
        supabase
          .from('commander_member_comp_log')
          .select('type, amount, created_at')
          .eq('venue_id', venueId)
          .gte('created_at', range.start)
          .lt('created_at', range.end)
          .limit(2000),
        supabase
          .from('commander_time_clock')
          .select('id, staff_id, clock_in')
          .eq('venue_id', venueId)
          .is('clock_out', null)
          .limit(100),
        supabase
          .from('commander_floor_calls')
          .select('id, table_number, reason, status')
          .eq('venue_id', venueId)
          .in('status', ['pending', 'acknowledged', 'en_route'])
          .limit(100),
        supabase
          .from('commander_shift_handoffs')
          .select('id, outgoing_staff_name, created_at')
          .eq('venue_id', venueId)
          .eq('status', 'pending')
          .limit(50),
        supabase
          .from('commander_venue_settings')
          .select('room_open, desk_customization')
          .eq('venue_id', venueId)
          .maybeSingle(),
      ]);

      for (const [label, qRes] of [
        ['cash', cashRes],
        ['tournaments', tourneysTodayRes],
        ['active_tournaments', activeTourneysRes],
        ['comps', compsRes],
        ['time_clock', clockOpenRes],
        ['floor_calls', floorCallsRes],
        ['handoffs', handoffsRes],
        ['settings', settingsRes],
      ]) {
        if (qRes?.error) {
          console.warn(`[close-day] ${label} query error:`, qRes.error.message || qRes.error);
          throw qRes.error;
        }
      }

      const openingBank = openingBankForDay(settingsRes.data, todayKey);
      const cage = buildCageZReport(cashRes.data || [], openingBank ?? 0);
      cage.opening_bank_recorded = openingBank !== null;

      // Tournament fees & buy-ins (PIN-safe)
      const todayTourneys = tourneysTodayRes.data || [];
      let tournamentFees = 0;
      let tournamentBuyins = 0;
      let tournamentEntries = 0;
      // One shared rule for tournament money (src/lib/commander/tournamentMoney.js)
      // so Close Day and every report give the same figure for the same day.
      let tournamentsRun = 0;
      if (todayTourneys.length > 0) {
        const tIds = todayTourneys.map((t) => t.id);
        const { data: entries, error: entriesErr } = await supabase
          .from('commander_tournament_entries')
          .select(TOURNAMENT_ENTRY_MONEY_COLUMNS)
          .in('tournament_id', tIds)
          .limit(5000);
        if (entriesErr) throw entriesErr;
        const tm = tournamentMoney(todayTourneys, entries || []);
        tournamentEntries = tm.entries;
        tournamentBuyins = tm.prize_pools;
        tournamentFees = tm.fees;
        tournamentsRun = tm.events_run;
      }

      const compRows = compsRes.data || [];
      const compAwards = compRows.filter((c) => c.type === 'award' || c.type === 'auto_hourly' || !c.type);
      const compVoids = compRows.filter((c) => isCompAwardReversal(c));
      const compsAwarded = roundMoney(
        Math.max(
          0,
          compAwards.reduce((s, c) => s + Math.abs(Number(c.amount) || 0), 0) -
          compVoids.reduce((s, c) => s + Math.abs(Number(c.amount) || 0), 0)
        )
      );

      // Enrich clocked-in staff names (real column is display_name, not name)
      const openClocks = clockOpenRes.data || [];
      let staffMap = {};
      if (openClocks.length > 0) {
        const sIds = [...new Set(openClocks.map((c) => c.staff_id).filter(Boolean))];
        if (sIds.length > 0) {
          const { data: sRows, error: staffLookupErr } = await supabase
            .from('commander_staff')
            .select('id, display_name, role')
            .in('id', sIds)
            .limit(100);
          if (staffLookupErr) throw staffLookupErr;
          if (Array.isArray(sRows)) {
            staffMap = Object.fromEntries(sRows.map((s) => [s.id, s]));
          }
        }
      }
      const clockedInStaff = openClocks.map((c) => ({
        id: c.id,
        staff_id: c.staff_id,
        clock_in: c.clock_in,
        staff_name: staffMap[c.staff_id]?.display_name || 'Staff Member',
        staff_role: staffMap[c.staff_id]?.role || 'staff',
      }));

      payload.summary = {
        room_open: settingsRes.data?.room_open ?? false,
        cage,
        revenue: {
          time_revenue: cage.total_time_sales,
          membership_revenue: cage.total_memberships,
          tournament_fees: roundMoney(tournamentFees),
          tournament_buyins: roundMoney(tournamentBuyins),
          tournament_entries: tournamentEntries,
          tournaments_run: tournamentsRun,
          comps_awarded: compsAwarded,
          total_revenue: roundMoney(cage.total_time_sales + cage.total_memberships + tournamentFees),
        },
        readiness: {
          active_tournaments: activeTourneysRes.data || [],
          clocked_in_staff: clockedInStaff,
          open_floor_calls: floorCallsRes.data || [],
          pending_handoffs: handoffsRes.data || [],
        },
      };
    }

    return res.status(200).json({ success: true, data: payload });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('[close-day] List closes error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

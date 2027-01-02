/**
 * Close Day API
 * GET  /api/commander/close-day - Recent close records + optional PIN-safe live Z-Report & readiness summary
 * POST /api/commander/close-day - Atomic force-close, clock-out remaining staff, reopen day, or persist day close
 */
import crypto from 'crypto';
import { readAttemptKey } from '../../src/lib/commander/attemptKey';
import { createClient } from '../../src/lib/supabaseServerClient';
import { hasRecordedRoomOpening, OPEN_DAY_REQUIRED } from '../../src/lib/commander/roomOpening';
import { guardStaff, guardManager, verifyPin } from '../../src/lib/commander/auth';
import { denyCrossVenue } from '../../src/lib/commander/venueScope';
import { isForgottenShift } from '../../src/lib/commander/staffShift';
import { openPinGate, sendPinRefusal } from '../../src/lib/commander/pinGuessBudget';
import { logAudit } from '../../src/lib/commander/audit';
import { planSessionSettlement, returnUnusedPrepaidMinutes } from '../../src/lib/commander/sessionSettlement';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { businessDateKey, businessDayRange, isDateKey } from '../../src/lib/commander/businessDate';
import { sweepSessionBonuses } from '../../src/lib/commander/loyaltyAwards';
import { fetchVenueBusinessContext } from '../../src/lib/commander/venueTimeZone';
import { parseBreakMeta, encodeNotesWithBreak, computeNetHoursWorked } from './time-clock';
import { closeAllPlayerSessions } from '../../src/lib/commander/playerSessionClose';
import { releaseAllTableSeatsForVenue } from '../../src/lib/commander/tableSeatMirror';
import { noteWrite } from '../../src/lib/commander/writeGuard';
import { captureRoomSnapshot, findRestorableSnapshot, restoreRoomSnapshot, summarizeSnapshot, SNAPSHOT_ACTION } from '../../src/lib/commander/roomSnapshot';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../src/lib/commander/roleGuard';
import { buildCageZReport, openingBankForDay, roundMoney } from '../../src/lib/commander/cageReport';
export { buildCageZReport, openingBankForDay };
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import { computeDayMoneySummary } from '../../src/lib/commander/dayMoneySummary';
import { resolveApprovingStaff } from '../../src/lib/commander/dualCustody';
import { sendDailyReportsAfterClose } from '../../src/lib/commander/scheduledReports';
import {
  seatRateComps,
  awardSessionRateComp,
  chooseSeatAward,
  computeSessionBillableDuration,
  hasLegacySessionAutoComp,
} from '../../src/lib/commander/compRateEarning';
import { resolveEffectiveMemberPerks } from '../../src/lib/commander/rewardTierEvents';
import { readRoomBlockers, describeRoomBlockers, ROOM_NOT_CLEAR, ROOM_STATE_UNAVAILABLE } from '../../src/lib/commander/roomClear';
import {
  DEFAULT_VARIANCE_THRESHOLD_USD,
  resolveServerVarianceThreshold,
  isUncountedCloseAllowed,
  computeCageReconciliation,
  assertBusinessDateUnlocked,
  validateAdjustingEntry,
  summarizeDayCloseAdjustments,
} from '../../src/lib/commander/accountingPeriodLock';
import { broadcastDealerRotationSync } from '../../src/lib/commander/dealerRotationSync';
import {
  buildCloseDayBalancedJournalPayload,
  buildOwnerExecutiveZBriefing,
} from '../../src/lib/commander/closeDayExecutiveBriefing';
import { dispatchPartnerWebhook } from '../../src/lib/commander/partnerWebhookDispatch';
import { readAllPages, sortRows } from '../../src/lib/commander/pagedRead';
import { isClubJaqkDemoStaff } from '../../src/lib/commander/clubJaqkDemo24x7';

function pagedQuery(buildQuery, opts) {
  return readAllPages(buildQuery, opts).then(
    (r) => ({ data: r.rows, error: null, truncated: r.truncated }),
    (error) => ({ data: null, error, truncated: false }),
  );
}

async function safePagedRows(buildQuery, opts) {
  try {
    const probe = buildQuery();
    if (
      !probe
      || (typeof probe.then !== 'function'
        && typeof probe.limit !== 'function'
        && typeof probe.range !== 'function')
    ) {
      return [];
    }
    const out = await readAllPages(() => buildQuery(), opts);
    return Array.isArray(out?.rows) ? out.rows : [];
  } catch {
    return [];
  }
}

async function runWithConcurrency(items, concurrency, worker) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];
  const limit = Math.max(1, Math.min(concurrency, list.length));
  const results = new Array(list.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: limit }, async () => {
    while (cursor < list.length) {
      const idx = cursor++;
      results[idx] = await worker(list[idx], idx);
    }
  }));
  return results;
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('close-day');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export const OPEN_GAME_STATUSES = ['running', 'breaking', 'waiting'];
const DEFAULT_MANUAL_TIME_MANAGER_THRESHOLD_MINUTES = 240;

function resolveCardTimePricingSettings(settingsRow) {
  const rawRate = Number(settingsRow?.time_billing_rate);
  const hourlyRate = Number.isFinite(rawRate) && rawRate > 0
    ? Math.round((rawRate + Number.EPSILON) * 100) / 100
    : null;
  const tcConfig = settingsRow?.desk_customization?.tc_config;
  const rawThreshold = settingsRow?.manual_time_manager_threshold_minutes
    ?? tcConfig?.manual_time_manager_threshold_minutes
    ?? settingsRow?.desk_customization?.manual_time_manager_threshold_minutes;
  const parsedThreshold = Number(rawThreshold);
  const managerThreshold = Number.isFinite(parsedThreshold) && parsedThreshold > 0
    ? Math.round(parsedThreshold)
    : DEFAULT_MANUAL_TIME_MANAGER_THRESHOLD_MINUTES;
  return { hourlyRate, managerThreshold };
}

async function readBusinessDayCardTimeSummary(supabase, venueId, range, settingsRow) {
  const { hourlyRate, managerThreshold } = resolveCardTimePricingSettings(settingsRow);
  const rows = [];
  if (range?.start && range?.end) {
    try {
      for (let offset = 0; offset < 10000; offset += 500) {
        const res = await supabase
          .from('commander_card_time_receipts')
          .select('id, before_minutes, after_minutes, kind')
          .eq('venue_id', venueId)
          .in('kind', ['manual', 'reversal'])
          .gte('created_at', range.start)
          .lt('created_at', range.end)
          .order('id', { ascending: true })
          .range(offset, offset + 499)
          .then((r) => r, () => ({ data: [], error: null }));
        if (res?.error) {
          console.warn('[close-day] card time adjustments lookup warning:', res.error.message || res.error);
          break;
        }
        const page = Array.isArray(res?.data) ? res.data : [];
        rows.push(...page);
        if (page.length < 500) break;
      }
    } catch (err) {
      console.warn('[close-day] card time adjustments summary warning:', err?.message || err);
    }
  }

  let addedMinutes = 0;
  let deductedMinutes = 0;
  let reversedMinutes = 0;
  let netMinutes = 0;
  let reversalCount = 0;
  let highValueCount = 0;

  for (const row of rows) {
    const beforeMin = Number(row.before_minutes) || 0;
    const afterMin = Number(row.after_minutes) || 0;
    const delta = afterMin - beforeMin;
    netMinutes += delta;
    if (Math.abs(delta) >= managerThreshold) {
      highValueCount += 1;
    }
    if (row.kind === 'reversal') {
      reversalCount += 1;
      reversedMinutes += Math.abs(delta);
    } else if (delta > 0) {
      addedMinutes += delta;
    } else if (delta < 0) {
      deductedMinutes += Math.abs(delta);
    }
  }

  const rawEstimate = hourlyRate > 0
    ? Math.round(((netMinutes / 60) * hourlyRate) * 100) / 100
    : null;
  const estimatedValueNet = rawEstimate === null ? null : (Object.is(rawEstimate, -0) ? 0 : rawEstimate);

  return {
    count: rows.length,
    added_minutes: addedMinutes,
    deducted_minutes: deductedMinutes,
    reversed_minutes: reversedMinutes,
    net_minutes: netMinutes,
    reversal_count: reversalCount,
    high_value_count: highValueCount,
    hourly_rate: hourlyRate,
    manager_threshold_minutes: managerThreshold,
    estimated_value_net: estimatedValueNet,
  };
}

function isWithinIsoWindow(isoValue, dayStartIso, dayEndIso) {
  if (!isoValue || !dayStartIso || !dayEndIso) return false;
  const ts = Date.parse(String(isoValue));
  const startMs = Date.parse(String(dayStartIso));
  const endMs = Date.parse(String(dayEndIso));
  if (!Number.isFinite(ts) || !Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    const s = String(isoValue);
    return s >= String(dayStartIso) && s < String(dayEndIso);
  }
  return ts >= startMs && ts < endMs;
}

/**
 * Fail-safe business-day Freeroll reconciliation summary for Cage Z-Report & Day Close.
 * Aggregates promo fund payouts, completed freeroll count, dealer add-ons collected,
 * and club comp vouchers issued without failing existing close-day mocks when tables are absent.
 */
export async function fetchFreerollDayReconciliation(supabase, venueId, dayStartIso, dayEndIso) {
  const empty = {
    events_completed_count: 0,
    promo_fund_payouts_total: 0,
    dealer_addons_count: 0,
    dealer_addons_collected_total: 0,
    vouchers_issued_count: 0,
    vouchers_issued_total: 0,
  };
  if (!supabase || typeof supabase.from !== 'function' || !venueId || !dayStartIso || !dayEndIso) {
    return empty;
  }

  try {
    const [freerollRows, ledgerRows] = await Promise.all([
      safePagedRows(() => {
        let q = supabase
          .from('commander_freerolls')
          .select('id, venue_id, status, prize_pool, completed_payout_total, settings, updated_at');
        if (typeof q?.eq === 'function') q = q.eq('venue_id', venueId);
        return q;
      }),
      safePagedRows(() => {
        let q = supabase
          .from('commander_jackpot_ledger')
          .select('id, venue_id, entry_type, amount_cents, idempotency_key, created_at');
        if (typeof q?.eq === 'function') q = q.eq('venue_id', venueId);
        if (typeof q?.gte === 'function') q = q.gte('created_at', dayStartIso);
        if (typeof q?.lt === 'function') q = q.lt('created_at', dayEndIso);
        return q;
      }),
    ]);

    const venueFreerolls = freerollRows.filter(
      (fr) => fr && (fr.venue_id === undefined || String(fr.venue_id) === String(venueId))
    );
    const freerollIds = venueFreerolls.map((fr) => fr.id).filter(Boolean);
    const defaultAddonFeeByFreeroll = new Map();
    for (const fr of venueFreerolls) {
      const fee = Number(fr?.settings?.bonus_chips?.dealer_addon_fee) || 0;
      defaultAddonFeeByFreeroll.set(String(fr.id), Math.max(0, fee));
    }

    const completedEventIds = new Set();
    const payoutByEventKey = new Map();

    for (const row of ledgerRows) {
      if (!row || (row.venue_id !== undefined && String(row.venue_id) !== String(venueId))) continue;
      if (row.created_at && !isWithinIsoWindow(row.created_at, dayStartIso, dayEndIso)) continue;
      const idemKey = String(row.idempotency_key || '');
      if (!idemKey.startsWith('freeroll-payout-')) continue;
      const cents = Number(row.amount_cents) || 0;
      if (cents >= 0 && row.entry_type !== 'payout') continue;
      const frId = idemKey.slice('freeroll-payout-'.length) || String(row.id || idemKey);
      completedEventIds.add(frId);
      payoutByEventKey.set(frId, roundMoney(Math.abs(cents) / 100));
    }

    for (const fr of venueFreerolls) {
      if (String(fr.status || '').toLowerCase() !== 'completed') continue;
      if (!isWithinIsoWindow(fr.updated_at, dayStartIso, dayEndIso)) continue;
      const frKey = String(fr.id);
      completedEventIds.add(frKey);
      if (!payoutByEventKey.has(frKey) && Number(fr.completed_payout_total) > 0) {
        payoutByEventKey.set(frKey, roundMoney(Number(fr.completed_payout_total) || 0));
      }
    }

    let promoFundPayoutsTotal = 0;
    for (const val of payoutByEventKey.values()) {
      promoFundPayoutsTotal += val;
    }

    let dealerAddonsCount = 0;
    let dealerAddonsCollectedTotal = 0;
    let vouchersIssuedCount = 0;
    let vouchersIssuedTotal = 0;

    if (freerollIds.length > 0) {
      const qualRows = await safePagedRows(() => {
        let q = supabase
          .from('commander_freeroll_qualifications')
          .select('id, freeroll_id, dealer_addon_paid, dealer_addon_amount, voucher_claimed_amount, updated_at');
        if (typeof q?.in === 'function') q = q.in('freeroll_id', freerollIds);
        if (typeof q?.gte === 'function') q = q.gte('updated_at', dayStartIso);
        if (typeof q?.lt === 'function') q = q.lt('updated_at', dayEndIso);
        return q;
      });

      const allowedFreerollSet = new Set(freerollIds.map((id) => String(id)));
      for (const qRow of qualRows) {
        if (!qRow || !allowedFreerollSet.has(String(qRow.freeroll_id))) continue;
        if (qRow.updated_at && !isWithinIsoWindow(qRow.updated_at, dayStartIso, dayEndIso)) continue;
        if (qRow.dealer_addon_paid === true) {
          dealerAddonsCount += 1;
          const explicitAmt = Number(qRow.dealer_addon_amount);
          const fallbackAmt = defaultAddonFeeByFreeroll.get(String(qRow.freeroll_id)) || 0;
          dealerAddonsCollectedTotal +=
            Number.isFinite(explicitAmt) && explicitAmt > 0 ? explicitAmt : fallbackAmt;
        }
        const voucherAmt = Number(qRow.voucher_claimed_amount) || 0;
        if (voucherAmt > 0) {
          vouchersIssuedCount += 1;
          vouchersIssuedTotal += voucherAmt;
        }
      }
    }

    return {
      events_completed_count: completedEventIds.size,
      promo_fund_payouts_total: roundMoney(promoFundPayoutsTotal),
      dealer_addons_count: dealerAddonsCount,
      dealer_addons_collected_total: roundMoney(dealerAddonsCollectedTotal),
      vouchers_issued_count: vouchersIssuedCount,
      vouchers_issued_total: roundMoney(vouchersIssuedTotal),
    };
  } catch (err) {
    console.warn('[close-day] freeroll reconciliation warning:', err?.message || err);
    return empty;
  }
}

// Auth: GET requires any authenticated staff; POST requires manager/owner role.
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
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
  if (action === 'record_adjustment') return recordAdjustingEntry(req, res, staff);
  return closeDay(req, res, staff);
}

/**
 * Append an immutable Manager/Owner Adjusting Entry onto a locked closed day.
 * Historical cash transactions are never mutated; adjustments are appended to
 * `commander_day_closes.totals.adjustments` and logged to `commander_audit_logs`.
 */
async function recordAdjustingEntry(req, res, staff) {
  const role = String(staff?.role || '').toLowerCase();
  if (!['owner', 'manager', 'admin', 'gm'].includes(role)) {
    return res.status(403).json({
      success: false,
      error: { code: 'FORBIDDEN', message: 'Manager Or Owner Role Required To Post Adjusting Entries' },
    });
  }

  const venueId = parseInt(req.body?.venue_id ?? staff.venue_id, 10);
  if (!Number.isInteger(venueId)) {
    return res.status(400).json({ success: false, error: { code: 'MISSING_FIELDS', message: 'Venue ID Required' } });
  }
  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

  const validated = validateAdjustingEntry(req.body);
  if (validated.error) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: validated.error },
    });
  }
  const { closeDate, category, amountDelta, reason } = validated.value;
  const attemptKey = readAttemptKey(req);

  try {
    const supabase = getSupabase();
    const MAX_CAS_ATTEMPTS = 3;
    let adjustment = null;
    let nextAdjustments = null;
    let adjustmentsNetDelta = 0;
    let updatedClose = null;
    let finalLockState = null;

    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt += 1) {
      const lockState = await assertBusinessDateUnlocked(supabase, venueId, closeDate);
      if (!lockState.locked || !lockState.closeRow) {
        return res.status(404).json({
          success: false,
          error: {
            code: 'CLOSE_NOT_FOUND',
            message: 'No Closed Accounting Period Found For That Date',
          },
        });
      }

      const rawExistingTotals = lockState.closeRow.totals;
      const existingTotals = rawExistingTotals && typeof rawExistingTotals === 'object'
        ? rawExistingTotals
        : {};
      const existingAdjustments = Array.isArray(existingTotals.adjustments)
        ? existingTotals.adjustments
        : [];
      // 2026-12-18: a press whose answer was lost is sent again with the same
      // key, which is the entry's id. It is money: it is never posted twice.
      const posted = attemptKey ? existingAdjustments.find((entry) => entry?.id === attemptKey) : null;
      if (posted) {
        return res.status(200).json({
          success: true,
          replayed: true,
          data: {
            adjustment: posted,
            adjustments: existingAdjustments,
            adjustments_net_delta: existingTotals.adjustments_net_delta ?? null,
            close: lockState.closeRow,
          },
        });
      }
      const expectedVersion = Number.isInteger(existingTotals.adjustments_version)
        ? existingTotals.adjustments_version
        : existingAdjustments.length;

      const nowIso = new Date().toISOString();
      const candidateAdjustment = {
        id: attemptKey || (typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `adj-${Date.now()}-${existingAdjustments.length + 1}`),
        close_date: closeDate,
        category,
        amount_delta: amountDelta,
        reason,
        recorded_by: staff.id != null ? String(staff.id) : null,
        recorded_by_name: staff.display_name || staff.name || 'Manager',
        recorded_by_role: role,
        recorded_at: nowIso,
      };

      const candidateAdjustments = [...existingAdjustments, candidateAdjustment];
      const candidateNetDelta = roundMoney(
        candidateAdjustments.reduce((sum, entry) => sum + (Number(entry.amount_delta) || 0), 0)
      );
      const updatedTotals = {
        ...existingTotals,
        period_locked: true,
        adjustments: candidateAdjustments,
        adjustments_net_delta: candidateNetDelta,
        adjustments_version: expectedVersion + 1,
        adjustments_updated_at: nowIso,
      };

      // Optimistic concurrency / CAS guard: only update if `totals` has not changed since read.
      let casQuery = supabase
        .from('commander_day_closes')
        .update({ totals: updatedTotals })
        .eq('id', lockState.closeId)
        .eq('venue_id', venueId);
      if (rawExistingTotals === null || rawExistingTotals === undefined) {
        casQuery = casQuery.is('totals', null);
      } else {
        // PostgREST requires JSON-encoded strings when comparing jsonb columns via eq.
        casQuery = casQuery.eq('totals', JSON.stringify(rawExistingTotals));
      }
      const { data: casRow, error: updateErr } = await casQuery.select().maybeSingle();
      if (updateErr) throw updateErr;

      if (casRow) {
        adjustment = candidateAdjustment;
        nextAdjustments = candidateAdjustments;
        adjustmentsNetDelta = candidateNetDelta;
        updatedClose = casRow;
        finalLockState = lockState;
        break;
      }
    }

    if (!updatedClose || !adjustment || !finalLockState) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'CONCURRENT_ADJUSTMENT_CONFLICT',
          message: 'Another Adjusting Entry Was Recorded Concurrently. Please Refresh And Try Again.',
        },
      });
    }

    await logAudit({
      venueId,
      staffId: staff.id || null,
      userId: staff.user_id || staff.linked_user_id || null,
      actorType: 'staff',
      action: 'close_day_adjusting_entry',
      actionCategory: 'admin',
      targetType: 'day_close',
      targetId: finalLockState.closeId,
      changes: adjustment,
      metadata: {
        close_date: closeDate,
        adjustments_count: nextAdjustments.length,
        adjustments_net_delta: adjustmentsNetDelta,
        adjustments_version: updatedClose.totals?.adjustments_version ?? nextAdjustments.length,
      },
      req,
    });

    return res.status(201).json({
      success: true,
      data: {
        adjustment,
        adjustments: nextAdjustments,
        adjustments_net_delta: adjustmentsNetDelta,
        close: updatedClose,
      },
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[close-day] Record adjustment error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Record Adjusting Entry' },
    });
  }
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

  if (isClubJaqkDemoStaff(staff)) {
    return res.status(200).json({
      success: true,
      data: {
        dry_run: true,
        sample_mode: true,
        room_open: true,
        games_closed: 0,
        tables_released: 0,
        sessions_ended: 0,
        waitlist_cleared: 0,
        staff_clocked_out: 0,
        message: 'Sample Dry-Run Readiness Verified (24/7 Live Sample Floor Remains Open)',
      },
    });
  }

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

    // Snapshot ALL venue table & open game metadata BEFORE Step 2 clears commander_tables
    // so force-closed cash sessions match Comp Rates and tournament tables (regardless of
    // status='available'|'in_use'|'reserved' or tournament_id link) fail closed cleanly.
    const tableMetaByNumber = new Map();
    const gameMetaById = new Map();
    const [{ data: preCloseTables, error: preTablesErr }, { data: preCloseGames, error: preGamesErr }] = await Promise.all([
      pagedQuery(() =>
        supabase
          .from('commander_tables')
          .select('id, table_number, mode, table_purpose, tournament_id, game_type, stakes, current_game_id')
          .eq('venue_id', venueId),
      ),
      supabase
        .from('commander_games')
        .select('id, game_type, stakes')
        .eq('venue_id', venueId)
        .in('status', OPEN_GAME_STATUSES),
    ]);
    if (preTablesErr) console.warn('[close-day/force_close] table metadata snapshot warning:', preTablesErr.message || preTablesErr);
    if (preGamesErr) console.warn('[close-day/force_close] game metadata snapshot warning:', preGamesErr.message || preGamesErr);
    for (const g of preCloseGames || []) {
      if (g?.id) gameMetaById.set(String(g.id), g);
    }
    for (const t of preCloseTables || []) {
      if (t?.table_number !== null && t?.table_number !== undefined) {
        const linkedGame = t.current_game_id ? gameMetaById.get(String(t.current_game_id)) : null;
        tableMetaByNumber.set(String(t.table_number), {
          mode: t.mode || null,
          table_purpose: t.table_purpose || null,
          tournament_id: t.tournament_id || null,
          game_type: t.game_type || linkedGame?.game_type || null,
          stakes: t.stakes || linkedGame?.stakes || null,
        });
      }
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

    // 1b. End open dealer downs and return those dealers to the string. Left
    // open, a down keeps accruing minutes overnight and the dealer starts the
    // next day shown as dealing at a table with no game. Before the tables are
    // released: releasing a table ends its down too, and this is the count.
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
    const { data: openSessions, error: sessionsFetchErr } = await pagedQuery(() =>
      supabase
        .from('commander_table_sessions')
        .select('*')
        .eq('venue_id', venueId)
        .in('status', ['active', 'paused', 'meal_break']),
    );
    if (sessionsFetchErr) throw sessionsFetchErr;

    const { data: venueSettings, error: venueSettingsErr } = await supabase
      .from('commander_venue_settings')
      .select('time_billing_rate, auto_comp_rate')
      .eq('venue_id', venueId)
      .maybeSingle();
    if (venueSettingsErr) {
      console.error('[close-day] Venue settings lookup error:', venueSettingsErr.message || venueSettingsErr);
    }
    const defaultHourlyRate = Number.isFinite(Number(venueSettings?.time_billing_rate))
      ? Number(venueSettings.time_billing_rate)
      : 0;
    const defaultAutoCompRate = Number.isFinite(Number(venueSettings?.auto_comp_rate))
      ? Number(venueSettings.auto_comp_rate)
      : 0;

    const awardForceClosedSessionComps = async (session, billableMinutes) => {
      if (!session?.member_id || !(billableMinutes > 0)) return;
      // Fail closed if table snapshot failed or session table metadata is missing
      // so tournament seats can never accidentally receive cash hourly comps.
      if (preTablesErr) return;
      const hasTableNumber = session.table_number !== null && session.table_number !== undefined;
      const tableMeta = hasTableNumber
        ? (tableMetaByNumber.get(String(session.table_number)) || null)
        : null;
      if (hasTableNumber && !tableMeta) return;
      const isTournamentTable =
        tableMeta?.mode === 'tournament'
        || tableMeta?.table_purpose === 'tournament'
        || Boolean(tableMeta?.tournament_id);
      if (isTournamentTable) return;

      try {
        const endedSessionForComps = { ...session, ended_at: nowIso };
        const rateComps = await seatRateComps(supabase, endedSessionForComps, billableMinutes, { tableMeta });
        if (rateComps.error) {
          console.error('[close-day/force_close] comp rates lookup failed:', rateComps.error.message || rateComps.error);
        }
        const seatAward = chooseSeatAward(rateComps, defaultAutoCompRate, billableMinutes);
        const hourlyRate = seatAward.hourlyRate;
        if (seatAward.amount > 0) {
          const alreadyAwardedLegacy = await hasLegacySessionAutoComp(supabase, session);
          if (!alreadyAwardedLegacy) {
            const { error: compRpcErr } = await supabase.rpc('commander_txn_award_comp', {
              p_member_id: session.member_id,
              p_venue_id: session.venue_id,
              p_log_amount: seatAward.amount,
              p_comp_delta: seatAward.amount,
              p_time_delta: 0,
              p_earned_delta: seatAward.amount,
              p_redeemed_delta: 0,
              p_type: 'auto_hourly',
              p_reason: hourlyRate
                ? hourlyRate.reason
                : `Seat-Time Auto-Comp (${billableMinutes} Min @ $${defaultAutoCompRate}/Hr)`,
              p_authorized_by: 'Auto-Comp',
              p_authorized_pin: false,
              p_processed_by: staffId,
              p_comp_category: 'auto_hourly',
              p_notes: hourlyRate ? `rate:${hourlyRate.rate.id}` : null,
              p_idempotency_key: `auto-comp:${session.id}`,
            });
            if (compRpcErr) {
              console.warn('[close-day/force_close] auto-comp award warning:', compRpcErr.message || compRpcErr);
            }
          }
        }
        if (!rateComps.error && rateComps.session) {
          await awardSessionRateComp(supabase, endedSessionForComps, rateComps.session, {
            processedBy: staffId,
          });
        }
      } catch (compErr) {
        console.warn('[close-day/force_close] session comp accrual warning:', compErr?.message || compErr);
      }
    };

    const sessionEndResults = await runWithConcurrency(openSessions || [], 8, async (session) => {
      const duration = computeSessionBillableDuration(session, now);
      const finalPaused = duration.totalPausedMinutes;
      const settlement = await planSessionSettlement(supabase, session, duration);
      if (settlement.error) throw settlement.error;

      if (settlement.prepaid) {
        // Prepaid session (active, paused, or meal_break): never billed as
        // post-paid. Whoever moves it to ended returns the unused minutes.
        const { data: endedPrepaid, error: prepaidErr } = await supabase
          .from('commander_table_sessions')
          .update({
            status: 'ended',
            ended_at: nowIso,
            paused_at: null,
            total_paused_minutes: finalPaused,
            total_charge: 0,
            duration_minutes: duration.billableMinutes,
            ended_by: staffId,
          })
          .eq('id', session.id)
          .eq('venue_id', venueId)
          .in('status', ['active', 'paused', 'meal_break'])
          .select('id')
          .maybeSingle();
        if (prepaidErr) throw prepaidErr;
        if (!endedPrepaid?.id) return 0;
        const tableMeta = tableMetaByNumber.get(String(session.table_number)) || null;
        await returnUnusedPrepaidMinutes(supabase, {
          session, plan: settlement, route: 'close-day/force_close', staffId, actorName: staff.display_name || null,
          tableMode: tableMeta?.mode === 'tournament' || tableMeta?.table_purpose === 'tournament' || tableMeta?.tournament_id
            ? 'tournament' : 'cash',
        });
        await awardForceClosedSessionComps(session, duration.billableMinutes);
        return 1;
      }

      // Post-paid session: compute billable duration & mark completed.
      // Preserve an intentional $0/hr rate when the member holds a 100% seat-fee discount perk.
      const rawRate = session.rate_per_hour;
      const parsedRate = (rawRate !== null && rawRate !== undefined && rawRate !== '') ? Number(rawRate) : NaN;
      let intentionalZeroRate = false;
      if (Number.isFinite(parsedRate) && parsedRate === 0 && session.member_id) {
        try {
          const perks = await resolveEffectiveMemberPerks(supabase, {
            venueId: venueId,
            memberId: session.member_id,
          });
          if (perks.seat_fee_discount_pct >= 100) {
            intentionalZeroRate = true;
          }
        } catch { /* fail safe to defaultHourlyRate */ }
      }
      const ratePerHour = (Number.isFinite(parsedRate) && (parsedRate > 0 || intentionalZeroRate))
        ? parsedRate
        : defaultHourlyRate;
      const billableMs = duration.billableMs;
      const halfHours = billableMs > 0 ? Math.ceil((billableMs / 3600000) * 2) : 0;
      const totalCharge = roundMoney((halfHours / 2) * ratePerHour);
      const durationMinutes = duration.billableMinutes;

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

      if (updatedSess?.id) {
        await awardForceClosedSessionComps(session, durationMinutes);
        return 1;
      }
      return 0;
    });
    counts.sessions_ended = sessionEndResults.reduce((sum, n) => sum + (n || 0), 0);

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

    // Everyone has left, so every open visit ends with the day.
    const visits = await closeAllPlayerSessions(supabase, { venueId, nowIso });
    counts.player_visits_closed = visits.closed;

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

    await broadcastDealerRotationSync({ venueId, reason: 'room_closed' });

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

  // A forgotten shift is left for a manager: closing it now would pay for every hour since.
  const working = (openEntries || []).filter((entry) => !isForgottenShift(entry, now.getTime()));
  const results = await runWithConcurrency(working, 8, async (entry) => {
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
    return updated?.id ? 1 : 0;
  });
  return results.reduce((sum, n) => sum + (n || 0), 0);
}

async function clockOutRemainingStaff(req, res, staff) {
  const { venue_id } = req.body || {};
  const venueId = parseInt(venue_id ?? staff.venue_id, 10);
  if (!Number.isInteger(venueId)) {
    return res.status(400).json({ success: false, error: { code: 'MISSING_FIELDS', message: 'Venue ID Required' } });
  }
  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

  if (isClubJaqkDemoStaff(staff)) {
    return res.status(200).json({
      success: true,
      data: {
        dry_run: true,
        sample_mode: true,
        staff_clocked_out: 0,
        message: 'Sample Dry-Run: Active 24/7 Sample Shift Preserved',
      },
    });
  }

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
  // Note: NEVER read `variance_threshold` from req.body — it is derived strictly
  // from server venue settings (or server default $25) below.
  const {
    venue_id,
    close_date,
    closed_by_name,
    shift_notes,
    report_snapshot,
    totals,
    starting_bank,
    counted_cash,
    variance_reason,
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
    const isDemoDryRun = isClubJaqkDemoStaff(staff);

    // The close belongs to the venue's business day, not the UTC date.
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), venueId);
    const todayDateKey = businessDateKey(new Date(), timeZone, rolloverHour);

    // 2026-12-18: the same press sent again because its answer was lost. It is
    // looked up first: by now the day is locked, and every check below would
    // refuse the person who locked it.
    const attemptKey = readAttemptKey(req);
    if (attemptKey) {
      const filed = await findCloseByAttempt(supabase, venueId, attemptKey);
      if (filed) return await answerFiledClose(req, res, { supabase, venueId, staff, close: filed, timeZone, rolloverHour });
    }

    let targetCloseDate = todayDateKey;
    if (close_date !== undefined && close_date !== null && String(close_date).trim() !== '') {
      const requestedCloseDate = String(close_date).trim();
      if (!isDateKey(requestedCloseDate)) {
        return res.status(400).json({
          success: false,
          error: { code: 'BAD_DATE', message: 'Close Date Must Be YYYY-MM-DD' },
        });
      }
      if (requestedCloseDate > todayDateKey) {
        return res.status(400).json({
          success: false,
          error: { code: 'FUTURE_DATE_NOT_ALLOWED', message: 'Cannot Close A Future Business Day' },
        });
      }
      targetCloseDate = requestedCloseDate;
    }

    // Immutable Accounting Period Lock Check: check existing close row for target date.
    const lockState = await assertBusinessDateUnlocked(supabase, venueId, targetCloseDate);
    const existingToday = lockState.locked ? lockState.closeRow : null;

    // Historical / backdated closed periods are strictly immutable — never overwrite.
    if (!isDemoDryRun && existingToday && targetCloseDate !== todayDateKey) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'PERIOD_LOCKED',
          message: 'This Accounting Period Is Locked. Submit A Manager Adjusting Entry Instead.',
          close_date: targetCloseDate,
          closed_by_name: existingToday.closed_by_name || null,
        },
      });
    }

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

    if (!isDemoDryRun && existingToday && !override_owner_pin) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'PERIOD_LOCKED',
          legacy_code: 'DAY_ALREADY_CLOSED',
          message: 'Business Day Already Closed And Period Locked. Submit A Manager Adjusting Entry Instead.',
          close_date: targetCloseDate,
          closed_by_name: existingToday.closed_by_name || null,
        },
      });
    }

    if (!isDemoDryRun && existingToday && verifiedCloserRole !== 'owner' && staff.role !== 'owner') {
      return res.status(409).json({
        success: false,
        error: {
          code: 'DAY_ALREADY_CLOSED',
          message: 'Business Day Already Closed. Owner PIN Required To Amend.',
        },
      });
    }

    const isHistoricalClose = targetCloseDate < todayDateKey;

    // 2026-12-11: the screen refuses sign-off over live room activity; the
    // route now does too (src/lib/commander/roomClear.js). A read that fails
    // refuses the close rather than assuming the room is empty.
    // Historical closes (targetCloseDate < todayDateKey) must NOT check today's live room blockers.
    if (!isHistoricalClose && !isDemoDryRun) {
      const room = await readRoomBlockers(supabase, venueId);
      if (room.error) {
        console.warn('[close-day] room state read failed:', room.error?.message || room.error);
        return res.status(503).json({
          success: false,
          error: { code: ROOM_STATE_UNAVAILABLE, message: 'Could Not Confirm The Room Is Clear. Please Try Again.' },
        });
      }
      if (!room.clear) {
        return res.status(409).json({
          success: false,
          error: { code: ROOM_NOT_CLEAR, message: describeRoomBlockers(room.counts), details: room.counts },
        });
      }
    }

    // Authoritative server-side Cage Reconciliation:
    // 1. Derive variance threshold and uncounted-close policy strictly from venue settings (NEVER req.body).
    // 2. Always compute expected closing cash from the ledger for targetCloseDate.
    // 3. Require counted_cash whenever expected closing cash > 0 (unless venue explicitly configured exemption).
    // 4. Reject POST when |variance| > serverThreshold and variance_reason is blank.
    const [venueSettingsRes, dayMoney] = await Promise.all([
      supabase
        .from('commander_venue_settings')
        .select('room_open, desk_customization')
        .eq('venue_id', venueId)
        .maybeSingle(),
      computeDayMoneySummary(supabase, venueId, targetCloseDate, {
        timeZone,
        rolloverHour,
        includePromotions: true,
      }),
    ]);
    if (venueSettingsRes.error) throw venueSettingsRes.error;
    const venueSettingsRow = venueSettingsRes.data || null;
    const serverVarianceThreshold = resolveServerVarianceThreshold(venueSettingsRow);
    const allowUncountedClose = isUncountedCloseAllowed(venueSettingsRow);

    const parsedStartBank = starting_bank !== undefined && starting_bank !== null && starting_bank !== ''
      ? Number(starting_bank)
      : null;
    if (parsedStartBank !== null && (!Number.isFinite(parsedStartBank) || parsedStartBank < 0)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_STARTING_BANK', message: 'Starting Bank Must Be A Non-Negative Number' },
      });
    }
    // Server-recorded opening bank from Open Day is authoritative and cannot be
    // overridden by client req.body.starting_bank (prevents variance / count bypass).
    const effectiveStartingBank = dayMoney.cage.opening_bank_recorded
      ? dayMoney.cage.opening_bank
      : (parsedStartBank !== null ? parsedStartBank : dayMoney.cage.opening_bank);

    const rawCountedCash = counted_cash !== undefined && counted_cash !== null && counted_cash !== ''
      ? counted_cash
      : (actual_cash_count !== undefined && actual_cash_count !== null && actual_cash_count !== ''
        ? actual_cash_count
        : (isDemoDryRun ? dayMoney.cage.expected_cash_drawer : null));

    const expectedPreview = computeCageReconciliation({
      startingBank: effectiveStartingBank,
      cashIn: dayMoney.cage.cash_in,
      cashOut: dayMoney.cage.cash_out_cash,
      payouts: dayMoney.cage.promo_payout_cash,
      varianceThreshold: serverVarianceThreshold,
    });

    const trimmedVarianceReason = typeof variance_reason === 'string' && variance_reason.trim()
      ? variance_reason.trim()
      : (isDemoDryRun ? 'Sample Sandbox Dry-Run Variance Preview' : '');
    let serverReconciliation = null;

    if (rawCountedCash === null) {
      if (expectedPreview.expected_closing_cash !== 0 && !allowUncountedClose) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'COUNTED_CASH_REQUIRED',
            message: 'Counted Cash Is Required To Reconcile The Cage Before Closing The Day.',
          },
          data: { reconciliation: expectedPreview },
        });
      }
      // If venue explicitly exempted uncounted close or expected closing cash is $0,
      // still validate any client-supplied variance against serverVarianceThreshold.
      const claimedVariance = cash_variance !== undefined && cash_variance !== null && cash_variance !== ''
        ? Number(cash_variance)
        : (totals && typeof totals === 'object' && totals.cash_variance !== undefined && totals.cash_variance !== null && totals.cash_variance !== ''
          ? Number(totals.cash_variance)
          : null);
      if (claimedVariance !== null && Number.isFinite(claimedVariance) && Math.abs(roundMoney(claimedVariance)) > serverVarianceThreshold && !trimmedVarianceReason) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VARIANCE_REASON_REQUIRED',
            message: 'Cash Variance Exceeds Threshold. Enter A Variance Reason Before Closing The Day.',
          },
          data: { reconciliation: expectedPreview },
        });
      }
      serverReconciliation = {
        ...expectedPreview,
        counted_cash: expectedPreview.expected_closing_cash === 0 ? 0 : null,
        variance: expectedPreview.expected_closing_cash === 0 ? 0 : null,
        abs_variance: expectedPreview.expected_closing_cash === 0 ? 0 : null,
        balanced: expectedPreview.expected_closing_cash === 0 ? true : null,
        uncounted_close_exempt: allowUncountedClose && expectedPreview.expected_closing_cash !== 0,
        variance_reason: trimmedVarianceReason || null,
        reconciled_at: new Date().toISOString(),
        reconciled_by: verifiedCloserName,
      };
    } else {
      const parsedCounted = Number(rawCountedCash);
      if (!Number.isFinite(parsedCounted) || parsedCounted < 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_CASH_COUNT', message: 'Counted Cash Must Be A Non-Negative Number' },
        });
      }
      const reconciliation = computeCageReconciliation({
        startingBank: effectiveStartingBank,
        cashIn: dayMoney.cage.cash_in,
        cashOut: dayMoney.cage.cash_out_cash,
        payouts: dayMoney.cage.promo_payout_cash,
        countedCash: parsedCounted,
        varianceThreshold: serverVarianceThreshold,
      });
      if (reconciliation.requires_reason && !trimmedVarianceReason) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VARIANCE_REASON_REQUIRED',
            message: 'Cash Variance Exceeds Threshold. Enter A Variance Reason Before Closing The Day.',
          },
          data: { reconciliation },
        });
      }
      serverReconciliation = {
        ...reconciliation,
        variance_reason: trimmedVarianceReason || null,
        reconciled_at: new Date().toISOString(),
        reconciled_by: verifiedCloserName,
      };
    }

    const existingAdjustments = Array.isArray(existingToday?.totals?.adjustments)
      ? existingToday.totals.adjustments
      : [];
    const existingAdjSummary = summarizeDayCloseAdjustments([
      { close_date: targetCloseDate, totals: { adjustments: existingAdjustments } },
    ]);
    const existingAdjVersion = Number.isInteger(existingToday?.totals?.adjustments_version)
      ? existingToday.totals.adjustments_version
      : existingAdjustments.length;
    const existingAdjUpdatedAt = existingToday?.totals?.adjustments_updated_at || null;

    // Strip server-authoritative adjustment & lock fields from client-supplied `totals`
    // so callers cannot inject unaudited phantom adjustments or corrupt CAS versions.
    const safeClientTotals =
      totals && typeof totals === 'object' && !Array.isArray(totals) ? { ...totals } : {};
    delete safeClientTotals.adjustments;
    delete safeClientTotals.adjustments_net_delta;
    delete safeClientTotals.adjustments_version;
    delete safeClientTotals.adjustments_updated_at;
    delete safeClientTotals.period_locked;
    delete safeClientTotals.period_locked_at;
    delete safeClientTotals.close_attempt_key;

    const mergedTotals = {
      ...safeClientTotals,
      ...(actual_cash_count !== undefined && actual_cash_count !== null && actual_cash_count !== ''
        ? { actual_cash_count: roundMoney(actual_cash_count) }
        : {}),
      ...(cash_variance !== undefined && cash_variance !== null && cash_variance !== ''
        ? { cash_variance: roundMoney(cash_variance) }
        : {}),
      ...(serverReconciliation
        ? {
            expected_cash_drawer: serverReconciliation.expected_closing_cash,
            actual_cash_count: serverReconciliation.counted_cash,
            cash_variance: serverReconciliation.variance,
            reconciliation: serverReconciliation,
          }
        : {}),
      ...(dayMoney?.promotions
        ? { promotions_tie_out: dayMoney.promotions }
        : {}),
      period_locked: true,
      period_locked_at: new Date().toISOString(),
      ...(attemptKey ? { close_attempt_key: attemptKey } : {}),
      adjustments: existingAdjustments,
      adjustments_net_delta: existingAdjSummary.adjustments_net_delta,
      adjustments_version: existingAdjVersion,
      ...(existingAdjUpdatedAt ? { adjustments_updated_at: existingAdjUpdatedAt } : {}),
    };

    const closeRange = businessDayRange(targetCloseDate, timeZone, rolloverHour);
    const freerollReconciliation = await fetchFreerollDayReconciliation(
      supabase,
      venueId,
      closeRange?.start,
      closeRange?.end,
    );

    const mergedSnapshot = {
      ...(report_snapshot && typeof report_snapshot === 'object' && !Array.isArray(report_snapshot) ? report_snapshot : {}),
      ...(dayMoney?.promotions ? { promotions_tie_out: dayMoney.promotions } : {}),
      freeroll_reconciliation: freerollReconciliation,
      time_zone: timeZone,
      closed_by_role: verifiedCloserRole,
      amended: Boolean(existingToday),
      period_locked: true,
    };

    const closeRowToWrite = {
      venue_id: venueId,
      close_date: targetCloseDate,
      closed_by: verifiedCloserId,
      closed_by_name: verifiedCloserName,
      report_snapshot: mergedSnapshot,
      shift_notes: shift_notes || null,
      totals: mergedTotals,
    };

    if (isDemoDryRun) {
      const [{ balancedJournalPreview, executiveBriefing }, auditChainAnchor] = await Promise.all([
        computeCloseDayBriefingAndJournal(supabase, {
          venueId,
          targetCloseDate,
          closedByName: verifiedCloserName,
          mergedTotals,
          dayMoney,
          logToSystemFeed: false,
          staffId,
        }),
        computeBusinessDayAuditChainAnchor(supabase, {
          venueId,
          targetCloseDate,
          timeZone,
          rolloverHour,
          runNightlyAnchorRpc: false,
        }),
      ]);
      return res.status(200).json({
        success: true,
        data: {
          dry_run: true,
          sample_mode: true,
          message: 'Sample Dry-Run Z-Report Generated (24/7 Live Sample Floor Remains Open)',
          close: {
            id: `jaqk-dry-run-${targetCloseDate}`,
            venue_id: venueId,
            close_date: targetCloseDate,
            closed_by: verifiedCloserId,
            closed_by_name: verifiedCloserName,
            report_snapshot: { ...mergedSnapshot, dry_run: true, period_locked: false },
            shift_notes: shift_notes || 'Sample Dry-Run Z-Report (24/7 Live Sample Floor Remains Open)',
            totals: { ...mergedTotals, period_locked: false },
            dry_run: true,
            created_at: new Date().toISOString(),
          },
          reconciliation: serverReconciliation,
          freeroll_reconciliation: freerollReconciliation,
          executive_briefing: executiveBriefing,
          balanced_journal_preview: balancedJournalPreview,
          audit_chain_anchor: auditChainAnchor,
          period_locked: false,
          room_open: true,
          historical_close: false,
        },
      });
    }

    let close = null;
    if (existingToday && lockState.closeId) {
      // Optimistic concurrency / CAS guard on amend_close_day: only overwrite if
      // `totals` has not changed since read (prevents clobbering concurrent adjustments
      // or simultaneous amendments).
      const rawExistingTotals = existingToday.totals;
      let casQuery = supabase
        .from('commander_day_closes')
        .update(closeRowToWrite)
        .eq('id', lockState.closeId)
        .eq('venue_id', venueId);
      if (rawExistingTotals === null || rawExistingTotals === undefined) {
        casQuery = casQuery.is('totals', null);
      } else {
        // PostgREST requires JSON-encoded strings when comparing jsonb columns via eq.
        casQuery = casQuery.eq('totals', JSON.stringify(rawExistingTotals));
      }
      const { data: casRow, error: casErr } = await casQuery.select().maybeSingle();
      if (casErr) throw casErr;
      if (!casRow) {
        const filed = attemptKey ? await findCloseByAttempt(supabase, venueId, attemptKey) : null;
        if (filed) return await answerFiledClose(req, res, { supabase, venueId, staff, close: filed, timeZone, rolloverHour });
        return res.status(409).json({
          success: false,
          error: {
            code: 'CONCURRENT_AMENDMENT_CONFLICT',
            message: 'Close Day Record Changed Concurrently. Please Refresh And Try Again.',
          },
        });
      }
      close = casRow;
    } else {
      const { data: upsertedClose, error } = await supabase
        .from('commander_day_closes')
        // The first close of a day wins. Two closes sent together (two devices,
        // or a retry while the first still runs) both read "not closed" above;
        // the second used to overwrite the first without a word.
        .upsert(closeRowToWrite, { onConflict: 'venue_id,close_date', ignoreDuplicates: true })
        .select()
        .maybeSingle();

      if (error) throw error;
      if (!upsertedClose) {
        const filed = attemptKey ? await findCloseByAttempt(supabase, venueId, attemptKey) : null;
        if (filed) return await answerFiledClose(req, res, { supabase, venueId, staff, close: filed, timeZone, rolloverHour });
        return res.status(409).json({
          success: false,
          error: {
            code: 'PERIOD_LOCKED',
            legacy_code: 'DAY_ALREADY_CLOSED',
            message: 'Business Day Already Closed And Period Locked. Submit A Manager Adjusting Entry Instead.',
            close_date: targetCloseDate,
          },
        });
      }
      close = upsertedClose;
    }

    return await finishClose(req, res, {
      supabase, venueId, staffId, close, targetCloseDate, timeZone, rolloverHour, isHistoricalClose,
      amended: Boolean(existingToday), closedByName: verifiedCloserName, verifiedCloserId,
      roomOpen: venueSettingsRow?.room_open ?? false, mergedTotals, serverReconciliation, freerollReconciliation,
      dayMoney,
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Close day error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

async function computeCloseDayBriefingAndJournal(supabase, {
  venueId, targetCloseDate, closedByName, mergedTotals, dayMoney = null, logToSystemFeed = false, staffId = null,
}) {
  let venueName = 'Club Commander Poker Room';
  let promoEscrowBalanceCents = 0;
  let ledgerInvariants = null;

  try {
    const vRes = await supabase
      .from('poker_venues')
      .select('name')
      .eq('id', venueId)
      .maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (vRes?.data?.name) venueName = String(vRes.data.name).trim();
  } catch { /* non-fatal */ }

  try {
    const escRows = await safePagedRows(() =>
      supabase
        .from('commander_jackpot_ledger')
        .select('pool_key, balance_after_cents, created_at, id')
        .eq('venue_id', Number(venueId)),
    );
    const orderedEscRows = sortRows(escRows, [['created_at', 'desc'], ['id', 'desc']]);
    const seen = new Set();
    for (const row of orderedEscRows) {
      const pk = String(row?.pool_key || 'main_jackpot');
      if (seen.has(pk)) continue;
      seen.add(pk);
      const bal = Math.round(Number(row?.balance_after_cents) || 0);
      if (bal > 0) promoEscrowBalanceCents += bal;
    }
  } catch { /* non-fatal */ }

  try {
    if (typeof supabase.rpc === 'function') {
      const invRes = await Promise.resolve(
        supabase.rpc('commander_verify_venue_ledger_invariants', { p_venue: Number(venueId) }),
      ).catch(() => ({ data: null }));
      if (!invRes?.error && invRes?.data) ledgerInvariants = invRes.data;
    }
  } catch { /* non-fatal */ }

  const balancedJournalPreview = buildCloseDayBalancedJournalPayload({
    venueId,
    venueName,
    businessDate: targetCloseDate,
    dayMoney,
    totals: mergedTotals,
    cashVariance: mergedTotals?.cash_variance ?? 0,
    adjustmentsNetDelta: mergedTotals?.adjustments_net_delta,
  });

  const executiveBriefing = buildOwnerExecutiveZBriefing({
    venueId,
    venueName,
    businessDate: targetCloseDate,
    closedByName: closedByName || 'Manager',
    dayMoney,
    totals: mergedTotals,
    promoEscrowBalanceCents,
    ledgerInvariants,
    balancedJournal: balancedJournalPreview,
  });

  if (logToSystemFeed) {
    try {
      const { error: briefInsertErr } = await supabase.from('commander_system_log').insert({
        venue_id: venueId,
        action: 'close_day_executive_z_briefing',
        details: {
          business_date: targetCloseDate,
          verification_code: executiveBriefing.verification_code,
          briefing: executiveBriefing,
          journal_debits_cents: balancedJournalPreview.debits_cents,
          journal_credits_cents: balancedJournalPreview.credits_cents,
          journal_balanced: balancedJournalPreview.balanced,
        },
        performed_by: staffId || null,
        performed_by_name: closedByName || 'Manager',
      });
      if (briefInsertErr) console.warn('[close-day] executive briefing log warning:', briefInsertErr.message);
    } catch (briefLogErr) {
      console.warn('[close-day] executive briefing log warning:', briefLogErr?.message || briefLogErr);
    }
  }

  return { balancedJournalPreview, executiveBriefing };
}

/**
 * P2-20: Compute deterministic SHA-256 root hash over the venue's business-day
 * `commander_audit_logs` `entry_hash` chain, trigger nightly anchor verification RPC,
 * and read back `commander_audit_chain_anchors` (`venue_key`, `anchor_date`, `head_hash`, `head_seq`, `verified`).
 */
export async function computeBusinessDayAuditChainAnchor(supabase, {
  venueId,
  targetCloseDate,
  timeZone = 'America/Chicago',
  rolloverHour = 0,
  runNightlyAnchorRpc = false,
} = {}) {
  const fallback = {
    root_hash: crypto.createHash('sha256').update(`GENESIS|venue:${venueId}|date:${targetCloseDate}`, 'utf8').digest('hex'),
    head_hash: null,
    head_seq: null,
    entry_count: 0,
    verified: true,
    anchor_date: targetCloseDate,
    anchor_email_queued: false,
  };
  if (!supabase || typeof supabase.from !== 'function' || !venueId || !targetCloseDate) {
    return fallback;
  }

  try {
    const range = businessDayRange(targetCloseDate, timeZone, rolloverHour);
    const entryHashes = [];
    let latestHeadHash = null;
    let latestHeadSeq = null;

    if (range?.start && range?.end) {
      const rawRows = await safePagedRows(() =>
        supabase
          .from('commander_audit_logs')
          .select('id, chain_seq, entry_hash, created_at')
          .eq('venue_id', venueId)
          .gte('created_at', range.start)
          .lt('created_at', range.end),
      );
      const rows = sortRows(rawRows, [['chain_seq', 'asc'], ['created_at', 'asc']]);
      for (const r of rows) {
        const h = r?.entry_hash ? String(r.entry_hash) : crypto.createHash('sha256').update(String(r?.id || ''), 'utf8').digest('hex');
        entryHashes.push(h);
        if (r?.entry_hash) latestHeadHash = String(r.entry_hash);
        if (r?.chain_seq !== null && r?.chain_seq !== undefined) latestHeadSeq = Number(r.chain_seq);
      }
    }

    const digestInput = entryHashes.length > 0
      ? `venue:${venueId}|date:${targetCloseDate}|${entryHashes.join('|')}`
      : `GENESIS|venue:${venueId}|date:${targetCloseDate}`;
    const rootHash = crypto.createHash('sha256').update(digestInput, 'utf8').digest('hex');

    if (runNightlyAnchorRpc && typeof supabase.rpc === 'function') {
      try {
        const { error: nightlyErr } = await supabase.rpc('commander_audit_chain_nightly');
        if (nightlyErr) { /* non-fatal in isolated mocks */ }
      } catch { /* non-fatal in isolated mocks */ }
    }

    let verified = true;
    try {
      let aq = supabase
        .from('commander_audit_chain_anchors')
        .select('id, venue_key, anchor_date, head_seq, head_hash, verified, anchored_at')
        .eq('venue_key', Number(venueId))
        .eq('anchor_date', targetCloseDate);
      const anchorRes = typeof aq?.maybeSingle === 'function'
        ? await Promise.resolve(aq.maybeSingle()).catch(() => ({ data: null }))
        : { data: null };
      if (!anchorRes?.error && anchorRes?.data) {
        if (anchorRes.data.head_hash) latestHeadHash = anchorRes.data.head_hash;
        if (anchorRes.data.head_seq !== null && anchorRes.data.head_seq !== undefined) {
          latestHeadSeq = Number(anchorRes.data.head_seq);
        }
        verified = anchorRes.data.verified !== false;
      }
    } catch { /* non-fatal */ }

    let anchorEmailQueued = false;
    if (runNightlyAnchorRpc) {
      try {
        const setRes = await Promise.resolve(
          supabase
            .from('commander_venue_settings')
            .select('audit_anchor_email')
            .eq('venue_id', venueId)
            .maybeSingle(),
        ).catch(() => ({ data: null }));
        const anchorEmail = setRes?.data?.audit_anchor_email ? String(setRes.data.audit_anchor_email).trim() : '';
        if (anchorEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(anchorEmail)) {
          const { error: notifErr } = await supabase.from('commander_notifications').insert({
            venue_id: Number(venueId),
            channel: 'email',
            notification_type: 'custom',
            title: `Nightly Audit-Chain SHA-256 Receipt (${targetCloseDate})`,
            message: `Business Date ${targetCloseDate} Audit-Chain Root SHA-256: ${rootHash} (${entryHashes.length} Chained Entries).`,
            status: 'pending',
            metadata: {
              alert_kind: 'audit_chain_anchor_receipt',
              recipient_email: anchorEmail,
              business_date: targetCloseDate,
              root_hash: rootHash,
              head_hash: latestHeadHash,
              head_seq: latestHeadSeq,
              entry_count: entryHashes.length,
            },
          });
          anchorEmailQueued = !notifErr;
        }
      } catch { /* non-fatal */ }
    }

    return {
      root_hash: rootHash,
      head_hash: latestHeadHash,
      head_seq: latestHeadSeq,
      entry_count: entryHashes.length,
      verified,
      anchor_date: targetCloseDate,
      anchor_email_queued: anchorEmailQueued,
    };
  } catch {
    return fallback;
  }
}

/** Everything a close does after its row is written. */
async function finishClose(req, res, {
  supabase, venueId, staffId, close, targetCloseDate, timeZone, rolloverHour, isHistoricalClose, amended, closedByName,
  verifiedCloserId, roomOpen, mergedTotals, serverReconciliation, freerollReconciliation, dayMoney = null, replayed = false,
}) {
  // Loyalty catch-up: session bonuses for every member session that ended this
  // business day by any route (stop, seat-hold, must-move, expiry). Idempotent.
  try {
    const loyaltyRange = businessDayRange(targetCloseDate, timeZone, rolloverHour);
    if (loyaltyRange) await sweepSessionBonuses(supabase, venueId, { sinceIso: loyaltyRange.start, untilIso: loyaltyRange.end });
  } catch (loyaltyErr) {
    console.warn('[close-day] loyalty sweep skipped:', loyaltyErr?.message || loyaltyErr);
  }

  // CD-P0-7: Mark the room closed in commander_venue_settings ONLY when closing today's live business day.
  // Closing an unlocked historical day (targetCloseDate < todayDateKey) must NEVER close today's live room.
  let resultingRoomOpen = roomOpen;
  if (!isHistoricalClose) {
    // Visits first: an open room is what tells a retry that the close did not finish.
    await closeAllPlayerSessions(supabase, { venueId });
    const { error: roomCloseErr } = await supabase
      .from('commander_venue_settings')
      .upsert({
        venue_id: venueId,
        room_open: false,
        updated_at: new Date().toISOString(),
        updated_by: verifiedCloserId,
      }, { onConflict: 'venue_id' });
    if (roomCloseErr) throw roomCloseErr;
    resultingRoomOpen = false;
  }

  await logAudit({
    venueId,
    staffId,
    actorType: 'staff',
    action: amended ? 'amend_close_day' : 'close_day',
    actionCategory: 'settings',
    targetType: 'day_close',
    targetId: close?.id || targetCloseDate,
    changes: {
      close_date: targetCloseDate,
      historical_close: isHistoricalClose,
      closed_by_name: close?.closed_by_name || closedByName,
      net_drop: mergedTotals.net_drop ?? null,
      actual_cash_count: mergedTotals.actual_cash_count ?? null,
      cash_variance: mergedTotals.cash_variance ?? null,
      reconciliation: serverReconciliation,
      period_locked: true,
      room_open: resultingRoomOpen,
      ...(replayed ? { finished_on_retry: true } : {}),
    },
    req,
  });

  // Daily scheduled owner reports (Settings > Notifications) go out once the
  // day is closed. Bounded and never fails the close; each day is sent once
  // (src/lib/commander/scheduledReports.js). Always pass targetCloseDate.
  let scheduledReports = null;
  try {
    const sent = await sendDailyReportsAfterClose(supabase, venueId, targetCloseDate);
    scheduledReports = { sent: sent.sent || 0, skipped: sent.skipped || null };
  } catch (reportErr) {
    console.warn('[close-day] scheduled reports failed:', reportErr?.message || reportErr);
  }

  // Phase 6: Auto-refund expired unhonored kiosk vouchers (>24h) and archive
  // the previous season if a cadence boundary rolled over (best-effort, never blocks close).
  let rewardsMaintenance = null;
  try {
    if (typeof supabase.rpc === 'function') {
      const [vRes, aRes] = await Promise.all([
        supabase.rpc('commander_refund_expired_kiosk_vouchers', { p_venue: Number(venueId), p_max_age_hours: 24 }),
        supabase.rpc('commander_archive_previous_season', { p_venue: Number(venueId) }),
      ]);
      rewardsMaintenance = {
        expired_vouchers_refunded: vRes?.data?.refunded_count || 0,
        season_archived: aRes?.data?.archived || 0,
      };
    }
  } catch (maintErr) {
    console.warn('[close-day] rewards maintenance warning:', maintErr?.message || maintErr);
  }

  const [{ balancedJournalPreview, executiveBriefing }, auditChainAnchor] = await Promise.all([
    computeCloseDayBriefingAndJournal(supabase, {
      venueId,
      targetCloseDate,
      closedByName: close?.closed_by_name || closedByName,
      mergedTotals,
      dayMoney,
      logToSystemFeed: !replayed,
      staffId,
    }),
    computeBusinessDayAuditChainAnchor(supabase, {
      venueId,
      targetCloseDate,
      timeZone,
      rolloverHour,
      runNightlyAnchorRpc: !replayed,
    }),
  ]);

  if (!replayed) {
    await dispatchPartnerWebhook(supabase, {
      venueId,
      eventType: 'day.closed',
      payload: {
        close_date: targetCloseDate,
        close_id: close?.id || null,
        closed_by_name: close?.closed_by_name || closedByName || null,
        period_locked: true,
      },
    });
  }

  return res.status(200).json({
    success: true,
    ...(replayed ? { replayed: true } : {}),
    data: {
      close,
      reconciliation: serverReconciliation,
      freeroll_reconciliation: freerollReconciliation,
      executive_briefing: executiveBriefing,
      balanced_journal_preview: balancedJournalPreview,
      audit_chain_anchor: auditChainAnchor,
      period_locked: true,
      room_open: resultingRoomOpen,
      historical_close: isHistoricalClose,
      scheduled_reports: scheduledReports,
      ...(rewardsMaintenance ? { rewards_maintenance: rewardsMaintenance } : {}),
    },
  });
}

/** The close one press filed, by that press's own key, or null. */
async function findCloseByAttempt(supabase, venueId, attemptKey) {
  const { data, error } = await supabase
    .from('commander_day_closes')
    .select('*')
    .eq('venue_id', venueId)
    .eq('totals->>close_attempt_key', attemptKey)
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

/**
 * Did the close stop between writing its row and closing the room? Only while
 * nobody has touched the room's settings since: a room an owner reopened
 * afterwards is open on purpose.
 */
async function readCloseProgress(supabase, venueId, close, { timeZone, rolloverHour }) {
  const { data: settings, error } = await supabase
    .from('commander_venue_settings').select('room_open, updated_at').eq('venue_id', venueId).maybeSingle();
  if (error) throw error;
  const lockedAt = Date.parse(close.totals?.period_locked_at || close.created_at || '');
  const isHistoricalClose = close.close_date < businessDateKey(new Date(lockedAt || Date.now()), timeZone, rolloverHour);
  const touchedAt = Date.parse(settings?.updated_at || '');
  return {
    isHistoricalClose,
    roomOpen: Boolean(settings?.room_open),
    unfinished: Boolean(settings?.room_open) && !isHistoricalClose && !(touchedAt > lockedAt),
  };
}

/** The answer to a close that is already filed: the same one, never a second. */
async function answerFiledClose(req, res, { supabase, venueId, staff, close, timeZone, rolloverHour }) {
  const progress = await readCloseProgress(supabase, venueId, close, { timeZone, rolloverHour });
  const reconciliation = close.totals?.reconciliation || null;
  const freerolls = close.report_snapshot?.freeroll_reconciliation || null;
  if (progress.unfinished) {
    return await finishClose(req, res, {
      supabase, venueId, staffId: staff?.id || null, close, targetCloseDate: close.close_date, timeZone, rolloverHour,
      isHistoricalClose: false, amended: Boolean(close.report_snapshot?.amended), closedByName: close.closed_by_name,
      verifiedCloserId: close.closed_by, roomOpen: true, mergedTotals: close.totals || {}, serverReconciliation: reconciliation,
      freerollReconciliation: freerolls, replayed: true,
    });
  }
  const [{ balancedJournalPreview, executiveBriefing }, auditChainAnchor] = await Promise.all([
    computeCloseDayBriefingAndJournal(supabase, {
      venueId,
      targetCloseDate: close.close_date,
      closedByName: close.closed_by_name,
      mergedTotals: close.totals || {},
      dayMoney: null,
      logToSystemFeed: false,
      staffId: staff?.id || null,
    }),
    computeBusinessDayAuditChainAnchor(supabase, {
      venueId,
      targetCloseDate: close.close_date,
      timeZone,
      rolloverHour,
      runNightlyAnchorRpc: false,
    }),
  ]);

  return res.status(200).json({
    success: true,
    replayed: true,
    data: {
      close,
      reconciliation,
      freeroll_reconciliation: freerolls,
      executive_briefing: executiveBriefing,
      balanced_journal_preview: balancedJournalPreview,
      audit_chain_anchor: auditChainAnchor,
      period_locked: true,
      room_open: progress.roomOpen,
      historical_close: progress.isHistoricalClose,
      scheduled_reports: null,
    },
  });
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

    // "Was it recorded?" (2026-12-18): one press, close or adjusting entry,
    // asked about by its own key when its answer never arrived.
    if (req.query.attempt_key !== undefined) {
      const attemptKey = readAttemptKey({ body: { idempotency_key: req.query.attempt_key } });
      if (!attemptKey) return res.status(400).json({ success: false, error: { code: 'INVALID_ATTEMPT_KEY', message: 'Invalid Attempt Key' } });
      const filed = await findCloseByAttempt(supabase, venueId, attemptKey);
      if (filed) {
        // A close that stopped before the room was closed is finished by confirming it again.
        const { unfinished, roomOpen } = await readCloseProgress(supabase, venueId, filed, { timeZone, rolloverHour });
        return res.status(200).json({ success: true, data: { recorded: !unfinished, close: filed, room_open: roomOpen } });
      }
      const { data: adjusted, error: adjustedErr } = await supabase
        .from('commander_day_closes')
        .select('id, close_date')
        .eq('venue_id', venueId)
        .contains('totals', { adjustments: [{ id: attemptKey }] })
        .limit(1)
        .maybeSingle();
      if (adjustedErr) throw adjustedErr;
      return res.status(200).json({ success: true, data: { recorded: Boolean(adjusted), close: null } });
    }

    let query = supabase
      .from('commander_day_closes')
      .select('*')
      .eq('venue_id', venueId)
      .order('close_date', { ascending: false })
      .limit(Math.min(parseInt(limit, 10) || 14, 365));

    if (date && isDateKey(String(date))) query = query.eq('close_date', String(date));

    const { data: closes, error } = await query;
    if (error) throw error;

    const targetDateKey = date && isDateKey(String(date)) ? String(date) : todayKey;
    const targetClose = (closes || []).find((c) => c.close_date === targetDateKey) || null;
    const targetLock = targetClose
      ? {
          locked: true,
          close_id: targetClose.id,
          close_date: targetClose.close_date,
          closed_at: targetClose.created_at || null,
          closed_by_name: targetClose.closed_by_name || null,
          adjustments_count: Array.isArray(targetClose.totals?.adjustments) ? targetClose.totals.adjustments.length : 0,
        }
      : {
          locked: false,
          close_id: null,
          close_date: targetDateKey,
          closed_at: null,
          closed_by_name: null,
          adjustments_count: 0,
        };
    const targetAdjustments = Array.isArray(targetClose?.totals?.adjustments)
      ? targetClose.totals.adjustments
      : [];

    const payload = {
      closes: closes || [],
      today_key: todayKey,
      target_date: targetDateKey,
      time_zone: timeZone,
      period_lock: targetLock,
      adjustments: targetAdjustments,
    };

    if (include_summary === '1' || include_summary === 'true') {
      // The money half (cage, tournament fees, comps net of reversals) is the
      // shared src/lib/commander/dayMoneySummary.js, which the accounting
      // journal post route also uses, so both read one figure for one day.
      const [
        money,
        venueSettingsRes,
        activeTourneysRes,
        clockOpenRes,
        floorCallsRes,
        handoffsRes,
      ] = await Promise.all([
        computeDayMoneySummary(supabase, venueId, targetDateKey, { timeZone, rolloverHour, includePromotions: true }),
        supabase
          .from('commander_venue_settings')
          .select('*')
          .eq('venue_id', venueId)
          .maybeSingle(),
        supabase
          .from('commander_tournaments')
          .select('id, name, status')
          .eq('venue_id', venueId)
          .in('status', ['registration', 'running', 'paused', 'final_table'])
          .limit(50),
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
      ]);

      for (const [label, qRes] of [
        ['venue_settings', venueSettingsRes],
        ['active_tournaments', activeTourneysRes],
        ['time_clock', clockOpenRes],
        ['floor_calls', floorCallsRes],
        ['handoffs', handoffsRes],
      ]) {
        if (qRes?.error) {
          console.warn(`[close-day] ${label} query error:`, qRes.error.message || qRes.error);
          throw qRes.error;
        }
      }

      const serverVarianceThreshold = resolveServerVarianceThreshold(venueSettingsRes.data || null);

      // Enrich clocked-in staff names (real column is display_name, not name)
      const openClocks = (clockOpenRes.data || []).filter((c) => !isForgottenShift(c));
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

      const reconciliationPreview = computeCageReconciliation({
        startingBank: money.cage.opening_bank,
        cashIn: money.cage.cash_in,
        cashOut: money.cage.cash_out_cash,
        payouts: money.cage.promo_payout_cash,
        varianceThreshold: serverVarianceThreshold,
      });

      const targetRange = businessDayRange(targetDateKey, timeZone, rolloverHour);
      const [cardTimeAdjustments, freerollReconciliation, ledgerInvRes] = await Promise.all([
        readBusinessDayCardTimeSummary(
          supabase,
          venueId,
          targetRange,
          venueSettingsRes.data || null,
        ),
        fetchFreerollDayReconciliation(
          supabase,
          venueId,
          targetRange?.start,
          targetRange?.end,
        ),
        typeof supabase.rpc === 'function'
          ? Promise.resolve(supabase.rpc('commander_verify_venue_ledger_invariants', { p_venue: venueId })).catch(
              () => ({ data: null, error: null })
            )
          : Promise.resolve({ data: null, error: null }),
      ]);
      const ledgerInvariants = !ledgerInvRes?.error ? ledgerInvRes?.data || null : null;
      const auditChainAnchor = await computeBusinessDayAuditChainAnchor(supabase, {
        venueId,
        targetCloseDate: targetDateKey,
        timeZone,
        rolloverHour,
        runNightlyAnchorRpc: false,
      });

      payload.variance_threshold = serverVarianceThreshold;
      payload.reconciliation_preview = reconciliationPreview;
      payload.card_time_adjustments = cardTimeAdjustments;
      payload.freeroll_reconciliation = freerollReconciliation;
      payload.audit_chain_anchor = auditChainAnchor;
      if (ledgerInvariants) payload.ledger_invariants = ledgerInvariants;
      payload.summary = {
        room_open: money.room_open,
        cage: money.cage,
        revenue: money.revenue,
        promotions: money.promotions,
        freeroll_reconciliation: freerollReconciliation,
        card_time_adjustments: cardTimeAdjustments,
        ...(ledgerInvariants ? { ledger_invariants: ledgerInvariants } : {}),
        ...(money.adjustments_net_delta !== undefined
          ? { adjustments_net_delta: money.adjustments_net_delta, manager_adjustments: money.manager_adjustments }
          : {}),
        reconciliation_preview: reconciliationPreview,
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

// @ts-check
/**
 * Cashier Loss-Prevention, FinCEN Title 31 24h CTR/Structuring Radar & ADP/Gusto Payroll Export API
 * GET /api/commander/reports/loss-prevention?venue_id=X&days=7&format=json|payroll_csv
 *
 * Security & Compliance:
 *  - Strictly Manager / Owner gated (`guardManager` + `denyCrossVenue`).
 *  - FinCEN Title 31 Rolling 24-Hour Cash Aggregation:
 *      • Flags patrons crossing >= $10,000.00 in cash-in or cash-out within any rolling 24h window (Mandatory CTR).
 *      • Flags patrons between $8,000.00 and $9,999.99 or >= 3 split cash transactions >= $2,500 (Structuring Watch).
 *  - Internal Cashier Loss-Prevention Radar:
 *      • High void volume / void ratio per staff member.
 *      • Manual comp issuance velocity outliers.
 *      • High-value manual card-time adjustments & live ledger invariant verification.
 *  - `?format=payroll_csv`:
 *      • Formula-safe UTF-8 BOM (`\uFEFF`) ADP / Gusto payroll CSV combining `commander_staff_shifts`
 *        (regular + >40h weekly overtime) and `commander_dealer_rotations` downs / reported tips.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { csvSafeCell as escapeCsvCell } from '../../../src/lib/commander/csvSafe';
import { logAudit } from '../../../src/lib/commander/audit';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { addDaysToKey, businessDateKey, businessDayRange } from '../../../src/lib/commander/businessDate';

export const FINCEN_CTR_THRESHOLD_USD = 10_000;
export const FINCEN_STRUCTURING_MIN_USD = 8_000;
const CASH_IN_TYPES = new Set(['buy_in', 'time_purchase', 'membership', 'marker_repayment', 'deposit']);
const CASH_OUT_TYPES = new Set(['cash_out', 'payout', 'tournament_payout', 'jackpot_payout', 'withdrawal']);
const ROLLING_24H_MS = 24 * 60 * 60 * 1000;

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/loss-prevention');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function roundCents(n) {
  return Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;
}

/**
 * Pure FinCEN 24-hour rolling window evaluator over cash transactions.
 */
export function evaluateRolling24hCashThresholds(transactions = []) {
  const cashOnly = (Array.isArray(transactions) ? transactions : []).filter((tx) => {
    if (!tx || tx.voided_at || String(tx.type || '').toLowerCase() === 'void') return false;
    const method = String(tx.payment_method || 'cash').trim().toLowerCase();
    return method === 'cash' || method === 'currency' || method === '';
  });

  const byPatron = new Map();
  for (const tx of cashOnly) {
    const noteMemberMatch = !tx.member_id && typeof tx.notes === 'string'
      ? tx.notes.match(/\[MEMBER:([0-9a-f-]{36})\]/i)
      : null;
    const resolvedMemberId = tx.member_id || (noteMemberMatch ? noteMemberMatch[1] : null);
    const key = resolvedMemberId
      ? `m:${resolvedMemberId}`
      : tx.player_id
        ? `p:${tx.player_id}`
        : tx.player_name
          ? `n:${String(tx.player_name).trim().toLowerCase()}`
          : null;
    if (!key) continue;
    const ts = new Date(tx.created_at).getTime();
    if (!Number.isFinite(ts)) continue;
    const amt = Math.abs(Number(tx.amount) || 0);
    if (!amt || amt <= 0) continue;
    const typeLower = String(tx.type || '').trim().toLowerCase();
    const direction = CASH_OUT_TYPES.has(typeLower)
      ? 'cash_out'
      : CASH_IN_TYPES.has(typeLower)
        ? 'cash_in'
        : 'other';
    if (direction === 'other') continue;

    if (!byPatron.has(key)) {
      byPatron.set(key, {
        patron_key: key,
        member_id: resolvedMemberId || null,
        player_name: tx.player_name || 'Patron',
        events: [],
      });
    }
    byPatron.get(key).events.push({
      id: tx.id,
      ts,
      created_at: tx.created_at,
      amount: amt,
      direction,
      type: typeLower,
    });
  }

  const ctrRequired = [];
  const structuringWatch = [];
  const splitCashOutFlags = [];

  for (const patron of byPatron.values()) {
    patron.events.sort((a, b) => a.ts - b.ts);
    let maxCashIn24h = 0;
    let maxCashOut24h = 0;
    let maxCashInCount24h = 0;
    let maxCashOutCount24h = 0;
    let peakWindowEndIso = null;

    for (let i = 0; i < patron.events.length; i += 1) {
      const windowStart = patron.events[i].ts;
      const windowEnd = windowStart + ROLLING_24H_MS;
      let inSum = 0;
      let outSum = 0;
      let inCnt = 0;
      let outCnt = 0;
      let lastIso = patron.events[i].created_at;

      for (let j = i; j < patron.events.length && patron.events[j].ts <= windowEnd; j += 1) {
        const ev = patron.events[j];
        lastIso = ev.created_at;
        if (ev.direction === 'cash_in') {
          inSum += ev.amount;
          inCnt += 1;
        } else {
          outSum += ev.amount;
          outCnt += 1;
        }
      }

      if (inSum > maxCashIn24h) {
        maxCashIn24h = inSum;
        maxCashInCount24h = inCnt;
        peakWindowEndIso = lastIso;
      }
      if (outSum > maxCashOut24h || (outSum === maxCashOut24h && outCnt > maxCashOutCount24h)) {
        maxCashOut24h = outSum;
        maxCashOutCount24h = outCnt;
        if (!peakWindowEndIso) peakWindowEndIso = lastIso;
      }
    }

    const peakIn = roundCents(maxCashIn24h);
    const peakOut = roundCents(maxCashOut24h);
    const maxEither = Math.max(peakIn, peakOut);

    if (maxCashOutCount24h >= 2 && peakOut >= 5_000) {
      splitCashOutFlags.push({
        patron_key: patron.patron_key,
        member_id: patron.member_id,
        player_name: patron.player_name,
        rolling_24h_cash_out: peakOut,
        cash_out_count_24h: maxCashOutCount24h,
        window_end_at: peakWindowEndIso,
      });
    }

    if (maxEither >= FINCEN_CTR_THRESHOLD_USD) {
      ctrRequired.push({
        patron_key: patron.patron_key,
        member_id: patron.member_id,
        player_name: patron.player_name,
        rolling_24h_cash_in: peakIn,
        rolling_24h_cash_out: peakOut,
        tx_count_24h: peakIn >= peakOut ? maxCashInCount24h : maxCashOutCount24h,
        trigger_direction: peakIn >= FINCEN_CTR_THRESHOLD_USD && peakOut >= FINCEN_CTR_THRESHOLD_USD
          ? 'both'
          : peakIn >= FINCEN_CTR_THRESHOLD_USD
            ? 'cash_in'
            : 'cash_out',
        window_end_at: peakWindowEndIso,
      });
    } else if (
      maxEither >= FINCEN_STRUCTURING_MIN_USD ||
      (maxEither >= 6_000 && Math.max(maxCashInCount24h, maxCashOutCount24h) >= 3)
    ) {
      structuringWatch.push({
        patron_key: patron.patron_key,
        member_id: patron.member_id,
        player_name: patron.player_name,
        rolling_24h_cash_in: peakIn,
        rolling_24h_cash_out: peakOut,
        tx_count_24h: Math.max(maxCashInCount24h, maxCashOutCount24h),
        window_end_at: peakWindowEndIso,
      });
    }
  }

  ctrRequired.sort((a, b) => Math.max(b.rolling_24h_cash_in, b.rolling_24h_cash_out) - Math.max(a.rolling_24h_cash_in, a.rolling_24h_cash_out));
  structuringWatch.sort((a, b) => Math.max(b.rolling_24h_cash_in, b.rolling_24h_cash_out) - Math.max(a.rolling_24h_cash_in, a.rolling_24h_cash_out));
  splitCashOutFlags.sort((a, b) => b.rolling_24h_cash_out - a.rolling_24h_cash_out);

  return { ctr_required: ctrRequired, structuring_watch: structuringWatch, split_cash_out_flags: splitCashOutFlags };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardManager(req, res);
    if (!staff) return;

    const venueId = Number(req.query?.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({ success: false, error: 'Valid Venue ID Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Loss Prevention & Compliance')) return;

    const days = Math.min(90, Math.max(1, parseInt(String(req.query?.days || '7'), 10) || 7));
    const format = String(req.query?.format || 'json').trim().toLowerCase();
    const sb = getSupabase();

    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, venueId);
    const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);
    const startKey = addDaysToKey(todayKey, -(days - 1));
    const sinceIso =
      businessDayRange(startKey, timeZone, rolloverHour)?.start ||
      new Date(Date.now() - days * ROLLING_24H_MS).toISOString();

    if (format === 'payroll_csv') {
      const [shiftsRead, staffRes, rotationsRead] = await Promise.all([
        readAllPages(
          () =>
            sb
              .from('commander_time_clock')
              .select('id, staff_id, clock_in, clock_out, hours_worked')
              .eq('venue_id', venueId)
              .gte('clock_in', sinceIso),
          { maxRows: 25000 }
        ).catch(() => ({ rows: [] })),
        sb.from('commander_staff').select('id, display_name, role').eq('venue_id', venueId).limit(500),
        readAllPages(
          () =>
            sb
              .from('commander_dealer_rotations')
              .select('id, dealer_id, dealer_name, started_at, ended_at, tips_reported')
              .eq('venue_id', venueId)
              .gte('started_at', sinceIso),
          { maxRows: 25000 }
        ).catch(() => ({ rows: [] })),
      ]);

      if (staffRes.error) {
        console.warn('[reports/loss-prevention] staff lookup warning:', staffRes.error.message || staffRes.error);
      }
      const staffMap = new Map((staffRes.data || []).map((s) => [String(s.id), s]));
      const byEmployee = new Map();
      const ensureEmp = (key, name, role) => {
        if (!byEmployee.has(key)) {
          byEmployee.set(key, {
            employee_id: key,
            name: name || 'Staff Member',
            role: role || 'staff',
            shifts: 0,
            total_hours: 0,
            dealer_downs: 0,
            tips_reported: 0,
          });
        }
        return byEmployee.get(key);
      };

      for (const sh of shiftsRead.rows || []) {
        const st = sh.staff_id ? staffMap.get(String(sh.staff_id)) : null;
        const key = String(sh.staff_id || sh.id);
        const emp = ensureEmp(key, st?.display_name, st?.role);
        let hrs = Number(sh.hours_worked) || 0;
        if (hrs <= 0 && sh.clock_in && sh.clock_out) {
          const diff = (new Date(sh.clock_out).getTime() - new Date(sh.clock_in).getTime()) / 3600000;
          if (Number.isFinite(diff) && diff > 0) hrs = diff;
        }
        emp.shifts += 1;
        emp.total_hours += Math.max(0, hrs);
      }

      for (const rot of rotationsRead.rows || []) {
        const key = String(rot.dealer_id || rot.dealer_name || rot.id);
        const emp = ensureEmp(key, rot.dealer_name || 'Dealer', 'dealer');
        emp.dealer_downs += 1;
        emp.tips_reported += Math.max(0, Number(rot.tips_reported) || 0);
      }

      const weeklyCap = Math.max(1, Math.ceil(days / 7)) * 40;
      const csvRows = [
        [
          'Employee ID',
          'Employee Name',
          'Role',
          'Period Start',
          'Period End',
          'Shifts',
          'Regular Hours',
          'Overtime Hours',
          'Total Hours',
          'Dealer Downs',
          'Reported Tips ($)',
        ],
      ];
      for (const emp of [...byEmployee.values()].sort((a, b) => a.name.localeCompare(b.name))) {
        const totalHrs = roundCents(emp.total_hours);
        const regHrs = roundCents(Math.min(totalHrs, weeklyCap));
        const otHrs = roundCents(Math.max(0, totalHrs - weeklyCap));
        csvRows.push([
          emp.employee_id,
          emp.name,
          emp.role,
          startKey,
          todayKey,
          emp.shifts,
          regHrs.toFixed(2),
          otHrs.toFixed(2),
          totalHrs.toFixed(2),
          emp.dealer_downs,
          roundCents(emp.tips_reported).toFixed(2),
        ]);
      }

      await logAudit({
        venueId,
        staffId: staff.id || null,
        userId: staff.user_id || staff.linked_user_id || null,
        actorType: 'staff',
        action: 'export_loss_prevention_payroll_csv',
        actionCategory: 'export',
        targetType: 'commander_time_clock',
        targetId: `${startKey}..${todayKey}`,
        changes: {
          days,
          employee_count: byEmployee.size,
        },
        req,
      });

      const csv = `\uFEFF${csvRows.map((r) => r.map(escapeCsvCell).join(',')).join('\n')}`;
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="commander-payroll-${venueId}-${startKey}-to-${todayKey}.csv"`);
      return res.status(200).send(csv);
    }

    const [cashRead, compLogRead, cardTimeRead, drawersRead, staffLookupRes, venueSettingsRes, invRes] = await Promise.all([
      readAllPages(
        () =>
          sb
            .from('commander_cash_transactions')
            .select('id, venue_id, player_name, table_number, type, amount, payment_method, processed_by, notes, session_id, voided_at, voided_by, void_reason, created_at')
            .eq('venue_id', venueId)
            .gte('created_at', sinceIso),
        { maxRows: 50000 }
      ),
      readAllPages(
        () =>
          sb
            .from('commander_member_comp_log')
            .select('id, member_id, amount, type, reason, authorized_by, processed_by, created_at')
            .eq('venue_id', venueId)
            .gte('created_at', sinceIso),
        { maxRows: 25000 }
      ),
      readAllPages(
        () =>
          sb
            .from('commander_card_time_receipts')
            .select('id, member_id, before_minutes, after_minutes, actor_id, actor_name, kind, reason, created_at')
            .eq('venue_id', venueId)
            .gte('created_at', sinceIso),
        { maxRows: 25000 }
      ).catch(() => ({ rows: [] })),
      readAllPages(
        () =>
          sb
            .from('commander_cashier_drawers')
            .select('id, business_date, staff_name, status, opening_cash, expected_cash, counted_cash, variance, variance_note, opened_at, closed_at')
            .eq('venue_id', venueId)
            .gte('business_date', startKey),
        { maxRows: 2000 }
      ).catch(() => ({ rows: [] })),
      sb.from('commander_staff').select('id, display_name, role').eq('venue_id', venueId).limit(500),
      sb.from('commander_venue_settings').select('nvr_camera_map').eq('venue_id', venueId).maybeSingle(),
      typeof sb.rpc === 'function'
        ? sb.rpc('commander_verify_venue_ledger_invariants', { p_venue: venueId })
        : Promise.resolve({ data: null, error: null }),
    ]);

    if (staffLookupRes?.error) {
      console.warn('[reports/loss-prevention] staff lookup warning:', staffLookupRes.error.message || staffLookupRes.error);
    }
    if (venueSettingsRes?.error && !['42P01', 'PGRST205'].includes(String(venueSettingsRes.error.code || ''))) {
      console.warn('[reports/loss-prevention] venue settings lookup warning:', venueSettingsRes.error.message || venueSettingsRes.error);
    }
    const staffNameById = new Map((staffLookupRes?.data || []).map((s) => [String(s.id), s.display_name || String(s.id)]));
    const cashRows = cashRead.rows || [];
    const compRows = compLogRead.rows || [];
    const timeRows = cardTimeRead.rows || [];

    // 1. FinCEN Title 31 24h Rolling CTR & Structuring Evaluation
    const fincen = evaluateRolling24hCashThresholds(cashRows);

    // 2. Cashier Void & Manual Comp Loss-Prevention Anomalies
    const voidsByStaff = new Map();
    for (const tx of cashRows) {
      if (!tx.voided_at && String(tx.type || '').toLowerCase() !== 'void') continue;
      const rawActor = tx.voided_by || tx.processed_by;
      const actor = rawActor ? (staffNameById.get(String(rawActor)) || String(rawActor)) : 'Unknown Staff';
      const cur = voidsByStaff.get(actor) || { actor, void_count: 0, void_amount_usd: 0, latest_at: null, table_number: null };
      cur.void_count += 1;
      cur.void_amount_usd = roundCents(cur.void_amount_usd + Math.abs(Number(tx.amount) || 0));
      const eventAt = tx.voided_at || tx.created_at || null;
      if (eventAt && (!cur.latest_at || String(eventAt) > String(cur.latest_at))) {
        cur.latest_at = eventAt;
        if (tx.table_number != null) cur.table_number = tx.table_number;
      }
      voidsByStaff.set(actor, cur);
    }

    const compsByStaff = new Map();
    for (const c of compRows) {
      if (String(c.type || 'award').toLowerCase() !== 'award') continue;
      const actor = String(c.authorized_by || c.processed_by || 'Unknown Staff');
      const cur = compsByStaff.get(actor) || { actor, award_count: 0, award_amount_usd: 0, latest_at: null };
      cur.award_count += 1;
      cur.award_amount_usd = roundCents(cur.award_amount_usd + Math.abs(Number(c.amount) || 0));
      if (c.created_at && (!cur.latest_at || String(c.created_at) > String(cur.latest_at))) {
        cur.latest_at = c.created_at;
      }
      compsByStaff.set(actor, cur);
    }

    const highTimeAdjustments = timeRows
      .map((r) => ({
        id: r.id,
        member_id: r.member_id,
        delta_minutes: (Number(r.after_minutes) || 0) - (Number(r.before_minutes) || 0),
        actor_name: r.actor_name || 'Staff',
        kind: r.kind || 'manual',
        reason: r.reason || '',
        created_at: r.created_at,
      }))
      .filter((r) => r.kind === 'manual' && Math.abs(r.delta_minutes) >= 180)
      .slice(0, 50);

    const staffVoidFlags = [...voidsByStaff.values()]
      .filter((v) => v.void_count >= 3 || v.void_amount_usd >= 1000)
      .sort((a, b) => b.void_amount_usd - a.void_amount_usd);

    const staffCompFlags = [...compsByStaff.values()]
      .filter((c) => c.award_amount_usd >= 250)
      .sort((a, b) => b.award_amount_usd - a.award_amount_usd);

    const drawerRows = Array.isArray(drawersRead?.rows) ? drawersRead.rows : [];
    const closedDrawers = drawerRows.filter((d) => String(d?.status || '').toLowerCase() === 'closed');
    const varianceFlags = closedDrawers
      .filter((d) => Math.abs(Number(d?.variance) || 0) >= 5)
      .map((d) => ({
        id: d.id,
        business_date: d.business_date,
        staff_name: d.staff_name || 'Cashier',
        expected_cash: roundCents(d.expected_cash),
        counted_cash: roundCents(d.counted_cash),
        variance: roundCents(d.variance),
        variance_note: d.variance_note || '',
        closed_at: d.closed_at || null,
      }))
      .sort((a, b) => Math.abs(b.variance) - Math.abs(a.variance));
    const drawerVarianceSummary = {
      total_drawers: drawerRows.length,
      open_drawers: drawerRows.filter((d) => String(d?.status || '').toLowerCase() === 'open').length,
      closed_drawers: closedDrawers.length,
      net_variance_usd: roundCents(closedDrawers.reduce((s, d) => s + (Number(d?.variance) || 0), 0)),
      abs_variance_usd: roundCents(closedDrawers.reduce((s, d) => s + Math.abs(Number(d?.variance) || 0), 0)),
      flagged_drawers_count: varianceFlags.length,
      flagged_drawers: varianceFlags.slice(0, 25),
    };

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        timezone: timeZone,
        window_days: days,
        period_start: startKey,
        period_end: todayKey,
        fincen_title31: {
          ctr_threshold_usd: FINCEN_CTR_THRESHOLD_USD,
          structuring_watch_min_usd: FINCEN_STRUCTURING_MIN_USD,
          ctr_required_count: fincen.ctr_required.length,
          structuring_watch_count: fincen.structuring_watch.length,
          split_cash_out_count: fincen.split_cash_out_flags.length,
          ctr_required: fincen.ctr_required,
          structuring_watch: fincen.structuring_watch,
          split_cash_out_flags: fincen.split_cash_out_flags,
        },
        loss_prevention: {
          staff_void_flags: staffVoidFlags,
          staff_comp_flags: staffCompFlags,
          high_manual_time_adjustments: highTimeAdjustments,
          split_cash_out_flags: fincen.split_cash_out_flags,
          drawer_variance_summary: drawerVarianceSummary,
        },
        drawer_variance_summary: drawerVarianceSummary,
        nvr_camera_map: !venueSettingsRes?.error ? (venueSettingsRes?.data?.nvr_camera_map || null) : null,
        ledger_invariants: !invRes?.error ? invRes?.data || null : null,
        generated_at: new Date().toISOString(),
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch { /* ignore */ }
    console.warn('[reports/loss-prevention] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}

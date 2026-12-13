/**
 * Authenticated Venue Financial & Table Audit Ledger API
 * GET /api/commander/arena-ledger
 *
 * Unifies venue-scoped immutable operational records:
 *  - commander_cash_transactions (cage buy-ins, cash-outs, time, memberships, voids)
 *  - commander_table_sessions    (time billing table sessions)
 *  - commander_member_comp_log   (comp awards, redemptions, voids)
 *  - commander_audit_logs        (staff & system audit events)
 *
 * Replaces insecure direct browser queries against club_arena_* tables (AL-P0-1/AL-P0-2).
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { guardStaff } from '../../src/lib/commander/auth';
import { denyCrossVenue } from '../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { businessDateKey, businessDayRange, isDateKey } from '../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../src/lib/commander/venueTimeZone';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../src/lib/commander/roleGuard';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('arena-ledger');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const VALID_CATEGORIES = new Set(['all', 'cashier', 'time_billing', 'comps', 'audit']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Decode legacy CHECK-constraint fallback prefixes written by /api/cashier (S2-P1-01)
function classifyCashTxType(row) {
  const rawType = String(row?.type || 'buy_in').toLowerCase();
  const notes = String(row?.notes || '');
  if (rawType === 'chip_fill' || notes.startsWith('[CHIP FILL]')) return 'chip_fill';
  if (rawType === 'table_credit' || notes.startsWith('[TABLE CREDIT]')) return 'table_credit';
  return rawType;
}

function parseStartIso(raw, timeZone, rolloverHour = 0) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (s.toLowerCase() === 'today') {
    const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);
    const range = todayKey ? businessDayRange(todayKey, timeZone, rolloverHour) : null;
    return range ? range.start : null;
  }
  if (isDateKey(s)) {
    const range = businessDayRange(s, timeZone, rolloverHour);
    return range ? range.start : null;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function parseEndIso(raw, timeZone, rolloverHour = 0) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (s.toLowerCase() === 'today') {
    const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);
    const range = todayKey ? businessDayRange(todayKey, timeZone, rolloverHour) : null;
    return range ? range.end : null;
  }
  if (isDateKey(s)) {
    const range = businessDayRange(s, timeZone, rolloverHour);
    return range ? range.end : null;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function titleCaseToken(value) {
  if (!value) return 'Event';
  return String(value)
    .replace(/[_-]+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

async function safeQuery(label, runQuery) {
  try {
    const result = await runQuery();
    if (result && result.error) {
      return { data: [], warning: `${label} Stream Unavailable` };
    }
    return { data: Array.isArray(result?.data) ? result.data : [], warning: null };
  } catch {
    return { data: [], warning: `${label} Stream Unavailable` };
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    // The money ledger follows the cashier ledger's audience (pages/api/cashier.js):
    // a dealer, brush or security session must not read cage totals here either.
    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Arena Ledger')) return;

    if (req.method !== 'GET') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Allowed' }
      });
    }

    const staffVenueId = (staff && staff !== true && staff.venue_id !== undefined && staff.venue_id !== null)
      ? staff.venue_id
      : null;

    if (req.query.venue_id && denyCrossVenue(res, staff, { venue_id: req.query.venue_id }, 'Venue Ledger')) {
      return;
    }

    const venueId = staffVenueId !== null ? staffVenueId : req.query.venue_id || null;
    if (venueId === null || venueId === undefined || venueId === '') {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_VENUE_ID', message: 'Venue ID Required' }
      });
    }

    const supabase = getSupabase();
    const { timeZone: venueTimeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
    const businessDate = businessDateKey(new Date(), venueTimeZone, rolloverHour);

    const rawCategory = String(req.query.category || 'all').toLowerCase();
    const category = VALID_CATEGORIES.has(rawCategory) ? rawCategory : 'all';
    const typeFilter = String(req.query.type || '').trim().toLowerCase();
    const search = String(req.query.search || '').trim().toLowerCase();
    const rawFrom = req.query.from || req.query.date_from || req.query.date;
    const rawTo = req.query.to || req.query.date_to || req.query.date;
    const fromIso = parseStartIso(rawFrom, venueTimeZone, rolloverHour);
    const toIso = parseEndIso(rawTo, venueTimeZone, rolloverHour);
    const toIsExclusive = Boolean(rawTo) && (
      isDateKey(String(rawTo).trim()) || String(rawTo).trim().toLowerCase() === 'today'
    );

    if (rawFrom && !fromIso) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_DATE', message: 'Invalid Start Date Format' }
      });
    }
    if (rawTo && !toIso) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_DATE', message: 'Invalid End Date Format' }
      });
    }

    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 200, 1), 500);
    const perSourceLimit = 500;

    // Fetch all four venue streams in parallel so KPIs stay accurate regardless of active category tab.
    const [cashierRes, sessionsRes, compsRes, auditsRes] = await Promise.all([
      safeQuery('Cashier', () => {
        let q = supabase
          .from('commander_cash_transactions')
          .select('*')
          .eq('venue_id', venueId)
          .order('created_at', { ascending: false })
          .limit(perSourceLimit);
        if (fromIso) q = q.gte('created_at', fromIso);
        if (toIso) q = toIsExclusive ? q.lt('created_at', toIso) : q.lte('created_at', toIso);
        return q;
      }),
      safeQuery('Time Billing', () => {
        let q = supabase
          .from('commander_table_sessions')
          .select('*')
          .eq('venue_id', venueId)
          .order('started_at', { ascending: false })
          .limit(perSourceLimit);
        if (fromIso) q = q.gte('started_at', fromIso);
        if (toIso) q = toIsExclusive ? q.lt('started_at', toIso) : q.lte('started_at', toIso);
        return q;
      }),
      safeQuery('Comps', () => {
        let q = supabase
          .from('commander_member_comp_log')
          .select('*')
          .eq('venue_id', venueId)
          .order('created_at', { ascending: false })
          .limit(perSourceLimit);
        if (fromIso) q = q.gte('created_at', fromIso);
        if (toIso) q = toIsExclusive ? q.lt('created_at', toIso) : q.lte('created_at', toIso);
        return q;
      }),
      safeQuery('Audit Logs', () => {
        let q = supabase
          .from('commander_audit_logs')
          .select('*')
          .eq('venue_id', venueId)
          .order('created_at', { ascending: false })
          .limit(perSourceLimit);
        if (fromIso) q = q.gte('created_at', fromIso);
        if (toIso) q = toIsExclusive ? q.lt('created_at', toIso) : q.lte('created_at', toIso);
        return q;
      })
    ]);

    const warnings = [
      cashierRes.warning,
      sessionsRes.warning,
      compsRes.warning,
      auditsRes.warning
    ].filter(Boolean);

    // Enrich comp entries with member names and resolve staff names from UUID-validated processed_by / staff_id columns
    // (authorized_by on commander_member_comp_log holds free-text labels like 'Auto-Comp' or 'Kiosk Self-Service').
    const compMemberIds = Array.from(
      new Set((compsRes.data || []).map((c) => c.member_id).filter(Boolean).map(String))
    );
    const staffIds = Array.from(
      new Set([
        ...(cashierRes.data || []).map((r) => r.processed_by),
        ...(compsRes.data || []).map((r) => r.processed_by),
        ...(auditsRes.data || []).map((r) => r.staff_id)
      ].filter((id) => typeof id === 'string' && UUID_RE.test(id)))
    );
    const memberNameMap = {};
    const staffNameMap = {};

    const [membersRes, staffRes] = await Promise.all([
      compMemberIds.length > 0
        ? safeQuery('Members', () =>
            supabase
              .from('commander_members')
              .select('id, first_name, last_name, member_number')
              .eq('venue_id', venueId)
              .in('id', compMemberIds)
              .limit(500)
          )
        : Promise.resolve({ data: [] }),
      staffIds.length > 0
        ? safeQuery('Staff', () =>
            supabase
              .from('commander_staff')
              .select('id, display_name, role')
              .eq('venue_id', venueId)
              .in('id', staffIds)
              .limit(500)
          )
        : Promise.resolve({ data: [] })
    ]);

    for (const m of membersRes.data || []) {
      const full = `${m.first_name || ''} ${m.last_name || ''}`.trim();
      memberNameMap[String(m.id)] = full || (m.member_number ? `Member #${m.member_number}` : 'Club Member');
    }
    for (const s of staffRes.data || []) {
      const label = s.display_name || null;
      if (label && s.id) staffNameMap[String(s.id)] = label;
    }

    // Collect comp awards that have been voided via VOID-REF:<original_id> reversal rows (S2-P1-14)
    const voidedCompIds = new Set();
    for (const row of compsRes.data || []) {
      const notes = String(row.notes || '');
      const match = notes.match(/VOID-REF:([a-zA-Z0-9_-]+)/);
      if (match && match[1]) {
        voidedCompIds.add(String(match[1]));
      }
    }

    // Normalize Cashier transactions (decoding [CHIP FILL] / [TABLE CREDIT] prefixes)
    const cashierEntries = (cashierRes.data || []).map((row) => {
      const actionType = classifyCashTxType(row);
      const amount = Number(row.amount);
      const safeAmount = Number.isFinite(amount) ? amount : 0;
      const isVoided = Boolean(row.voided_at) || actionType === 'void';
      const direction = (actionType === 'cash_out' || actionType === 'chip_fill')
        ? 'out'
        : (isVoided || actionType === 'table_credit')
          ? 'neutral'
          : 'in';

      return {
        id: `cash-${row.id}`,
        source_id: String(row.id || ''),
        category: 'cashier',
        action_type: actionType,
        action_label: titleCaseToken(actionType),
        created_at: row.created_at || null,
        actor_name: row.player_name || 'Guest',
        staff_name: row.processed_by ? (staffNameMap[String(row.processed_by)] || String(row.processed_by)) : null,
        table_label: row.table_number != null ? `Table ${row.table_number}` : 'Cage',
        seat_number: row.seat_number ?? null,
        amount: safeAmount,
        direction,
        voided: isVoided,
        payment_method: row.payment_method ? titleCaseToken(row.payment_method) : null,
        details: {
          payment_method: row.payment_method ? titleCaseToken(row.payment_method) : null,
          chip_count: row.chip_count ?? null,
          notes: row.notes || null,
          void_reason: row.void_reason || null
        }
      };
    });

    // Normalize Time Billing table sessions
    const sessionEntries = (sessionsRes.data || []).map((row) => {
      const status = String(row.status || 'active').toLowerCase();
      const actionType = status === 'completed'
        ? 'session_completed'
        : status === 'paused'
          ? 'session_paused'
          : status === 'meal_break'
            ? 'meal_break'
            : 'session_started';
      const paid = Number(row.amount_paid);
      const totalCharge = Number(row.total_charge);
      const amount = Number.isFinite(paid) && paid > 0
        ? paid
        : Number.isFinite(totalCharge)
          ? totalCharge
          : 0;

      return {
        id: `sess-${row.id}`,
        source_id: String(row.id || ''),
        category: 'time_billing',
        action_type: actionType,
        action_label: titleCaseToken(actionType),
        created_at: row.ended_at || row.started_at || row.created_at || null,
        actor_name: row.player_name || 'Guest',
        staff_name: null,
        table_label: row.table_number != null ? `Table ${row.table_number}` : 'Floor',
        seat_number: row.seat_number ?? null,
        amount,
        direction: amount > 0 ? 'in' : 'neutral',
        voided: false,
        payment_method: row.payment_method ? titleCaseToken(row.payment_method) : null,
        details: {
          status: titleCaseToken(status),
          duration_minutes: row.duration_minutes ?? null,
          rate_per_hour: row.rate_per_hour ?? null,
          total_charge: Number.isFinite(totalCharge) ? totalCharge : 0,
          amount_paid: Number.isFinite(paid) ? paid : 0
        }
      };
    });

    // Normalize Comp Ledger entries
    const compEntries = (compsRes.data || []).map((row) => {
      const compType = String(row.type || 'award').toLowerCase();
      const isExpired = compType === 'expired' || compType === 'expire';
      const actionType = compType === 'void'
        ? 'comp_void'
        : compType === 'redeem'
          ? 'comp_redeem'
          : isExpired
            ? 'comp_expired'
            : compType === 'auto_hourly'
              ? 'comp_auto_hourly'
              : 'comp_award';
      const rawAmt = Number(row.amount);
      const amount = Number.isFinite(rawAmt) ? Math.abs(rawAmt) : 0;
      const isVoided = compType === 'void' || voidedCompIds.has(String(row.id));
      const resolvedStaffName = (row.processed_by && staffNameMap[String(row.processed_by)])
        ? staffNameMap[String(row.processed_by)]
        : (row.authorized_by ? (staffNameMap[String(row.authorized_by)] || String(row.authorized_by)) : null);

      return {
        id: `comp-${row.id}`,
        source_id: String(row.id || ''),
        category: 'comps',
        action_type: actionType,
        action_label: titleCaseToken(actionType),
        created_at: row.created_at || null,
        actor_name: memberNameMap[String(row.member_id)] || 'Club Member',
        staff_name: resolvedStaffName,
        table_label: 'Comps Desk',
        seat_number: null,
        amount,
        direction: isVoided ? 'neutral' : (compType === 'redeem' || isExpired) ? 'out' : 'in',
        voided: isVoided,
        payment_method: row.comp_category ? titleCaseToken(row.comp_category) : 'Comp',
        details: {
          comp_category: row.comp_category ? titleCaseToken(row.comp_category) : 'General',
          notes: row.notes || null
        }
      };
    });

    // Normalize Audit Logs
    const auditEntries = (auditsRes.data || []).map((row) => {
      const actionType = String(row.action || 'audit_event').toLowerCase();
      return {
        id: `audit-${row.id}`,
        source_id: String(row.id || ''),
        category: 'audit',
        action_type: actionType,
        action_label: titleCaseToken(actionType),
        created_at: row.created_at || null,
        actor_name: row.actor_name || row.target_name || titleCaseToken(row.actor_type || 'Staff'),
        staff_name: row.staff_id ? (staffNameMap[String(row.staff_id)] || String(row.staff_id)) : null,
        table_label: row.target_type ? titleCaseToken(row.target_type) : 'Venue',
        seat_number: null,
        amount: null,
        direction: 'neutral',
        voided: false,
        payment_method: null,
        details: {
          action_category: row.action_category ? titleCaseToken(row.action_category) : null,
          target_type: row.target_type ? titleCaseToken(row.target_type) : null,
          target_id: row.target_id ? String(row.target_id) : null
        }
      };
    });

    // Compute accurate KPI summary across active non-voided venue records (excluding chip_fill / table_credit & voided comps)
    const activeCashier = cashierEntries.filter((e) => !e.voided && e.action_type !== 'void');
    const totalBuyIns = activeCashier
      .filter((e) => ['buy_in', 'add_on', 'time_purchase', 'membership'].includes(e.action_type))
      .reduce((sum, e) => sum + e.amount, 0);
    const totalCashOuts = activeCashier
      .filter((e) => e.action_type === 'cash_out')
      .reduce((sum, e) => sum + e.amount, 0);
    const totalChipFills = activeCashier
      .filter((e) => e.action_type === 'chip_fill')
      .reduce((sum, e) => sum + e.amount, 0);
    const totalTableCredits = activeCashier
      .filter((e) => e.action_type === 'table_credit')
      .reduce((sum, e) => sum + e.amount, 0);
    const timeBillingCollected = sessionEntries.reduce(
      (sum, e) => sum + (Number(e.details?.amount_paid) || 0),
      0
    );
    const compsIssued = compEntries
      .filter((e) => !e.voided && e.action_type !== 'comp_redeem' && e.action_type !== 'comp_void' && e.action_type !== 'comp_expired')
      .reduce((sum, e) => sum + e.amount, 0);

    // Combine, deduplicate, sort newest-first, and filter
    const allCombined = [...cashierEntries, ...sessionEntries, ...compEntries, ...auditEntries];
    const deduped = [];
    const seen = new Set();
    for (const entry of allCombined) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      deduped.push(entry);
    }

    deduped.sort((a, b) => {
      const tA = a.created_at ? new Date(a.created_at).getTime() : 0;
      const tB = b.created_at ? new Date(b.created_at).getTime() : 0;
      return tB - tA;
    });

    const filtered = deduped.filter((entry) => {
      if (category !== 'all' && entry.category !== category) return false;
      if (typeFilter && entry.action_type !== typeFilter) return false;
      if (search) {
        const haystack = [
          entry.actor_name,
          entry.staff_name,
          entry.table_label,
          entry.action_label,
          entry.action_type,
          entry.payment_method,
          entry.source_id,
          entry.details?.notes,
          entry.details?.comp_category,
          entry.details?.action_category
        ].filter(Boolean).join(' ').toLowerCase();
        if (!haystack.includes(search)) return false;
      }
      return true;
    });

    const summary = {
      total_entries: filtered.length,
      total_buy_ins: Math.round(totalBuyIns * 100) / 100,
      total_cash_outs: Math.round(totalCashOuts * 100) / 100,
      total_chip_fills: Math.round(totalChipFills * 100) / 100,
      total_table_credits: Math.round(totalTableCredits * 100) / 100,
      net_drop: Math.round((totalBuyIns - totalCashOuts) * 100) / 100,
      time_billing_collected: Math.round(timeBillingCollected * 100) / 100,
      comps_issued: Math.round(compsIssued * 100) / 100,
      audit_events_count: auditEntries.length,
      category_counts: {
        all: deduped.length,
        cashier: cashierEntries.length,
        time_billing: sessionEntries.length,
        comps: compEntries.length,
        audit: auditEntries.length
      }
    };

    return res.status(200).json({
      success: true,
      data: {
        business_date: businessDate,
        rollover_hour: rolloverHour,
        time_zone: venueTimeZone,
        entries: filtered.slice(0, limit),
        summary,
        warnings,
        filters: {
          venue_id: venueId,
          category,
          type: typeFilter || null,
          from: fromIso,
          to: toIso,
          business_date: businessDate,
          rollover_hour: rolloverHour
        }
      }
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[Arena Ledger API Error]', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Load Arena Ledger' }
      });
    }
  }
}

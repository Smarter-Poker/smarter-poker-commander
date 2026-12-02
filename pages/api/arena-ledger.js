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
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { businessDayRange, isDateKey } from '../../src/lib/commander/businessDate';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const VALID_CATEGORIES = new Set(['all', 'cashier', 'time_billing', 'comps', 'audit']);

function parseStartIso(raw, timeZone) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (isDateKey(s)) {
    const range = businessDayRange(s, timeZone);
    return range ? range.start : null;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function parseEndIso(raw, timeZone) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (isDateKey(s)) {
    const range = businessDayRange(s, timeZone);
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

    if (req.method !== 'GET') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Allowed' }
      });
    }

    const staffVenueId = (staff && staff !== true && staff.venue_id !== undefined && staff.venue_id !== null)
      ? staff.venue_id
      : null;

    if (req.query.venue_id && staffVenueId !== null && String(req.query.venue_id) !== String(staffVenueId)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Not Authorized For This Venue' }
      });
    }

    const venueId = staffVenueId !== null ? staffVenueId : req.query.venue_id || null;
    if (venueId === null || venueId === undefined || venueId === '') {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_VENUE_ID', message: 'Venue ID Required' }
      });
    }

    const rawCategory = String(req.query.category || 'all').toLowerCase();
    const category = VALID_CATEGORIES.has(rawCategory) ? rawCategory : 'all';
    const typeFilter = String(req.query.type || '').trim().toLowerCase();
    const search = String(req.query.search || '').trim().toLowerCase();
    const fromIso = parseStartIso(req.query.from || req.query.date_from);
    const toIso = parseEndIso(req.query.to || req.query.date_to);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 200, 1), 500);
    const perSourceLimit = Math.min(limit, 250);

    const supabase = getSupabase();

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
        if (toIso) q = q.lte('created_at', toIso);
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
        if (toIso) q = q.lte('started_at', toIso);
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
        if (toIso) q = q.lte('created_at', toIso);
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
        if (toIso) q = q.lte('created_at', toIso);
        return q;
      })
    ]);

    const warnings = [
      cashierRes.warning,
      sessionsRes.warning,
      compsRes.warning,
      auditsRes.warning
    ].filter(Boolean);

    // Enrich comp entries with member names in a single batch query
    const compMemberIds = Array.from(
      new Set((compsRes.data || []).map((c) => c.member_id).filter(Boolean).map(String))
    );
    const memberNameMap = {};
    if (compMemberIds.length > 0) {
      const membersRes = await safeQuery('Members', () =>
        supabase
          .from('commander_members')
          .select('id, first_name, last_name, member_number')
          .eq('venue_id', venueId)
          .in('id', compMemberIds)
          .limit(500)
      );
      for (const m of membersRes.data || []) {
        const full = `${m.first_name || ''} ${m.last_name || ''}`.trim();
        memberNameMap[String(m.id)] = full || (m.member_number ? `Member #${m.member_number}` : 'Club Member');
      }
    }

    // Normalize Cashier transactions
    const cashierEntries = (cashierRes.data || []).map((row) => {
      const actionType = String(row.type || 'buy_in').toLowerCase();
      const amount = Number(row.amount);
      const safeAmount = Number.isFinite(amount) ? amount : 0;
      const isVoided = Boolean(row.voided_at) || actionType === 'void';
      const direction = actionType === 'cash_out' ? 'out' : isVoided ? 'neutral' : 'in';

      return {
        id: `cash-${row.id}`,
        source_id: String(row.id || ''),
        category: 'cashier',
        action_type: actionType,
        action_label: titleCaseToken(actionType),
        created_at: row.created_at || null,
        actor_name: row.player_name || 'Guest',
        staff_name: row.staff_name || row.pin_verified_by || null,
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
      const actionType = compType === 'void'
        ? 'comp_void'
        : compType === 'redeem'
          ? 'comp_redeem'
          : compType === 'auto_hourly'
            ? 'comp_auto_hourly'
            : 'comp_award';
      const rawAmt = Number(row.amount);
      const amount = Number.isFinite(rawAmt) ? Math.abs(rawAmt) : 0;

      return {
        id: `comp-${row.id}`,
        source_id: String(row.id || ''),
        category: 'comps',
        action_type: actionType,
        action_label: titleCaseToken(actionType),
        created_at: row.created_at || null,
        actor_name: memberNameMap[String(row.member_id)] || 'Club Member',
        staff_name: null,
        table_label: 'Comps Desk',
        seat_number: null,
        amount,
        direction: compType === 'void' ? 'neutral' : compType === 'redeem' ? 'out' : 'in',
        voided: compType === 'void',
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
        staff_name: row.staff_id ? String(row.staff_id) : null,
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

    // Compute accurate KPI summary across active non-voided venue records
    const activeCashier = cashierEntries.filter((e) => !e.voided && e.action_type !== 'void');
    const totalBuyIns = activeCashier
      .filter((e) => ['buy_in', 'add_on', 'time_purchase', 'membership'].includes(e.action_type))
      .reduce((sum, e) => sum + e.amount, 0);
    const totalCashOuts = activeCashier
      .filter((e) => e.action_type === 'cash_out')
      .reduce((sum, e) => sum + e.amount, 0);
    const timeBillingCollected = sessionEntries.reduce(
      (sum, e) => sum + (Number(e.details?.amount_paid) || 0),
      0
    );
    const compsIssued = compEntries
      .filter((e) => !e.voided && e.action_type !== 'comp_redeem')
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
        entries: filtered.slice(0, limit),
        summary,
        warnings,
        filters: {
          venue_id: venueId,
          category,
          type: typeFilter || null,
          from: fromIso,
          to: toIso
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

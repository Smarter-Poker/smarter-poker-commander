/**
 * Venue-Scoped Staff Activity & Audit Logs API
 * GET /api/commander/reports/audit-logs?venue_id=X&view=audit|shifts&category=&search=&staff_id=&date_from=&date_to=&page=1&limit=50
 *
 * Lives under /api/commander/reports/* (outside platform Admin PIN middleware!)
 * so venue owners and managers can audit staff activity with real actor names,
 * working server-side category/search/date filters, pagination, and shift summaries.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import {
  addDaysToKey,
  businessDateKey,
  businessDayRange,
  isDateKey,
} from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/audit-logs');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function round1(n) {
  return Math.round((Number(n) || 0) * 10) / 10;
}

function roundMoney(n) {
  return Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;
}

function escapeIlike(value) {
  return String(value || '').replace(/[%_,()]/g, ' ').trim();
}

async function handleAuditLogs(req, res, venueId) {
  const {
    category,
    action,
    staff_id,
    search,
    date_from,
    date_to,
    page: rawPage = '1',
    limit: rawLimit = '50',
  } = req.query;

  const page = Math.max(parseInt(rawPage, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(rawLimit, 10) || 50, 1), 200);
  const offset = (page - 1) * limit;

  // Date filters are venue business days, rollover hour included (r3 sweep
  // 2026-12-11; they ran midnight to midnight).
  const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), venueId);

  let query = getSupabase()
    .from('commander_audit_logs')
    .select('*', { count: 'exact' })
    .eq('venue_id', venueId)
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (category && String(category).trim()) {
    query = query.eq('action_category', String(category).trim());
  }
  if (action && String(action).trim()) {
    query = query.eq('action', String(action).trim());
  }
  if (staff_id && String(staff_id).trim()) {
    query = query.eq('staff_id', String(staff_id).trim());
  }
  if (date_from && isDateKey(String(date_from))) {
    const r = businessDayRange(String(date_from), timeZone, rolloverHour);
    if (r) query = query.gte('created_at', r.start);
  }
  if (date_to && isDateKey(String(date_to))) {
    const r = businessDayRange(String(date_to), timeZone, rolloverHour);
    if (r) query = query.lt('created_at', r.end);
  }
  if (search && String(search).trim()) {
    const term = escapeIlike(search);
    if (term) {
      // Search only real text columns on commander_audit_logs (target_name/actor_name do not exist)
      query = query.or(
        `action.ilike.%${term}%,action_category.ilike.%${term}%,target_type.ilike.%${term}%,actor_type.ilike.%${term}%`
      );
    }
  }

  const { data: rows, error, count } = await query;
  if (error) throw error;

  const logs = Array.isArray(rows) ? rows : [];

  // Enrich with real staff names from commander_staff & profiles
  const staffIds = [...new Set(logs.map((l) => l.staff_id).filter(Boolean))];
  const actorUserIds = [...new Set(logs.map((l) => l.actor_id || l.user_id).filter(Boolean))];

  const staffMap = {};
  const profileMap = {};

  if (staffIds.length > 0) {
    const { data: staffRows, error: staffRowsErr } = await getSupabase()
      .from('commander_staff')
      .select('id, display_name, role')
      .eq('venue_id', venueId)
      .in('id', staffIds);
    if (staffRowsErr) console.error('[reports/audit-logs] staff enrichment lookup failed:', staffRowsErr.message || staffRowsErr);
    (staffRows || []).forEach((s) => {
      staffMap[String(s.id)] = s;
    });
  }

  if (actorUserIds.length > 0) {
    const { data: profiles, error: profilesErr } = await getSupabase()
      .from('profiles')
      .select('id, display_name, full_name')
      .in('id', actorUserIds);
    if (profilesErr) console.error('[reports/audit-logs] profiles enrichment lookup failed:', profilesErr.message || profilesErr);
    (profiles || []).forEach((p) => {
      profileMap[String(p.id)] = p.display_name || p.full_name || '';
    });
  }

  const enriched = logs.map((log) => {
    const staffRec = log.staff_id ? staffMap[String(log.staff_id)] : null;
    const profileName = (log.actor_id && profileMap[String(log.actor_id)])
      || (log.user_id && profileMap[String(log.user_id)])
      || '';
    const resolvedName = staffRec?.display_name
      || profileName
      || log.metadata?.staff_name
      || log.metadata?.actor_name
      || null;

    return {
      ...log,
      commander_staff: staffRec ? { id: staffRec.id, display_name: staffRec.display_name, role: staffRec.role } : null,
      staff_name: resolvedName,
      actor_name: resolvedName || log.actor_type || 'System',
    };
  });

  const total = Number.isFinite(count) ? count : enriched.length;

  return res.status(200).json({
    success: true,
    data: {
      logs: enriched,
      total,
      page,
      limit,
      hasMore: offset + enriched.length < total,
      timezone: timeZone,
    },
  });
}

async function handleShiftSummary(req, res, venueId) {
  const { date_from, date_to } = req.query;
  const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), venueId);
  const today = businessDateKey(new Date(), timeZone, rolloverHour);
  const startKey = isDateKey(String(date_from || '')) ? String(date_from) : addDaysToKey(today, -6);
  const endKey = isDateKey(String(date_to || '')) ? String(date_to) : today;

  const startRange = businessDayRange(startKey, timeZone, rolloverHour);
  const endRange = businessDayRange(endKey, timeZone, rolloverHour);
  const startIso = startRange.start;
  const endIso = endRange.end;

  // Every row of the range, 1,000 a page (r3 sweep 2026-12-11): one
  // .limit(5000) request each was cut to 1,000 rows by PostgREST, so a busy
  // week's shift summary undercounted transactions, voids and hours.
  const paged = (buildQuery) => readAllPages(buildQuery)
    .then((r) => ({ data: r.rows, error: null }), (error) => ({ data: null, error }));
  const [staffRes, clockRes, cashRes, incidentsRes] = await Promise.all([
    getSupabase()
      .from('commander_staff')
      .select('id, display_name, role, is_active, user_id, linked_user_id')
      .eq('venue_id', venueId)
      .order('display_name'),
    paged(() => getSupabase()
      .from('commander_time_clock')
      .select('id, staff_id, clock_in, clock_out, hours_worked')
      .eq('venue_id', venueId)
      .gte('clock_in', startIso)
      .lt('clock_in', endIso)),
    paged(() => getSupabase()
      .from('commander_cash_transactions')
      .select('id, type, amount, processed_by, voided_by, voided_at, created_at')
      .eq('venue_id', venueId)
      .gte('created_at', startIso)
      .lt('created_at', endIso)),
    paged(() => getSupabase()
      .from('commander_incidents')
      .select('id, incident_status, reported_by, resolved_by, created_at')
      .eq('venue_id', venueId)
      .gte('created_at', startIso)
      .lt('created_at', endIso)),
  ]);

  if (staffRes.error) throw staffRes.error;
  if (clockRes.error) throw clockRes.error;
  if (cashRes.error) throw cashRes.error;
  if (incidentsRes.error) throw incidentsRes.error;

  const staffList = staffRes.data || [];
  const clockEntries = Array.isArray(clockRes.data) ? clockRes.data : [];
  const cashTxns = Array.isArray(cashRes.data) ? cashRes.data : [];
  const incidents = Array.isArray(incidentsRes.data) ? incidentsRes.data : [];

  const byStaffId = new Map();
  const idLookup = new Map();

  staffList.forEach((s) => {
    const rec = {
      staff_id: s.id,
      display_name: s.display_name || 'Staff Member',
      role: s.role || 'staff',
      is_active: s.is_active !== false,
      shifts_count: 0,
      hours_clocked: 0,
      last_clock_in: null,
      transactions_processed: 0,
      volume_processed: 0,
      voids_processed: 0,
      incidents_resolved: 0,
      incidents_reported: 0,
    };
    byStaffId.set(String(s.id), rec);
    idLookup.set(String(s.id), rec);
    if (s.user_id) idLookup.set(String(s.user_id), rec);
    if (s.linked_user_id) idLookup.set(String(s.linked_user_id), rec);
  });

  const nowMs = Date.now();
  clockEntries.forEach((c) => {
    const rec = byStaffId.get(String(c.staff_id));
    if (!rec) return;
    rec.shifts_count++;
    let hrs = parseFloat(c.hours_worked);
    if (!Number.isFinite(hrs) && c.clock_in) {
      const sMs = new Date(c.clock_in).getTime();
      const eMs = c.clock_out ? new Date(c.clock_out).getTime() : nowMs;
      hrs = Number.isFinite(sMs) && Number.isFinite(eMs) && eMs > sMs ? (eMs - sMs) / 3600000 : 0;
    }
    rec.hours_clocked = round1(rec.hours_clocked + Math.max(0, hrs || 0));
    if (c.clock_in && (!rec.last_clock_in || c.clock_in > rec.last_clock_in)) {
      rec.last_clock_in = c.clock_in;
    }
  });

  cashTxns.forEach((t) => {
    const proc = t.processed_by ? idLookup.get(String(t.processed_by)) : null;
    if (proc) {
      proc.transactions_processed++;
      if (!t.voided_at && t.type !== 'void') {
        proc.volume_processed = roundMoney(proc.volume_processed + (parseFloat(t.amount) || 0));
      }
    }
    if (t.voided_by) {
      const voider = idLookup.get(String(t.voided_by));
      if (voider) voider.voids_processed++;
    }
  });

  incidents.forEach((inc) => {
    if (inc.resolved_by) {
      const resolver = idLookup.get(String(inc.resolved_by));
      if (resolver) resolver.incidents_resolved++;
    }
    if (inc.reported_by) {
      const reporter = idLookup.get(String(inc.reported_by));
      if (reporter) reporter.incidents_reported++;
    }
  });

  const staffSummary = [...byStaffId.values()].sort(
    (a, b) => (b.hours_clocked + b.transactions_processed) - (a.hours_clocked + a.transactions_processed)
  );

  return res.status(200).json({
    success: true,
    data: {
      date_from: startKey,
      date_to: endKey,
      timezone: timeZone,
      staff: staffSummary,
      totals: {
        staff_count: staffSummary.length,
        total_hours: round1(staffSummary.reduce((s, r) => s + r.hours_clocked, 0)),
        total_transactions: staffSummary.reduce((s, r) => s + r.transactions_processed, 0),
        total_volume: roundMoney(staffSummary.reduce((s, r) => s + r.volume_processed, 0)),
        total_voids: staffSummary.reduce((s, r) => s + r.voids_processed, 0),
        total_incidents_resolved: staffSummary.reduce((s, r) => s + r.incidents_resolved, 0),
      },
    },
  });
}

export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardManager(req, res, req.query.venue_id || null);
    if (!staff) return;

    const venueId = req.query.venue_id || staff.venue_id;
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Audit Logs')) return;

    if (req.query.view === 'shifts') {
      return await handleShiftSummary(req, res, venueId);
    }
    return await handleAuditLogs(req, res, venueId);
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] reports/audit-logs:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}

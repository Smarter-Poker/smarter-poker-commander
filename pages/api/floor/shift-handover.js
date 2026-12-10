/**
 * Shift Handover Brief & Floor Incident Log API
 * GET  /api/commander/floor/shift-handover - Live shift brief (tables, waitlist, calls, compliance, high hand, incidents)
 * POST /api/commander/floor/shift-handover - Log a new floor ruling/incident into `commander_audit_logs`
 *
 * Uses strictly REAL `commander_audit_logs` columns (`target_type: 'shift_incident'`,
 * `actor_type: 'staff'`, `staff_id`, `venue_id`, `metadata`).
 *
 * Auth: STAFF (`guardStaff` + venue scoping)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { hasRole, CASHIER_VIEW_ROLES, INCIDENT_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { createServerTimer } from '../../../src/lib/commander/concurrencyAndSchema';
import { redactPlayerNameForSocial } from '../../../src/lib/commander/socialAutoPost';
import { normalizeAuditCategory } from '../../../src/lib/commander/auditCategory';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

const VALID_CATEGORIES = new Set(['ruling', 'dispute', 'cage', 'equipment', 'security', 'handover_note']);
const VALID_SEVERITIES = new Set(['low', 'normal', 'high', 'urgent']);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('floor/shift-handover');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export function buildShiftHandoverBrief({
  tables = [],
  waitlist = [],
  floorCalls = [],
  taxEvents = [],
  highHands = [],
  incidentLogs = [],
} = {}) {
  const openTables = (tables || []).filter((t) => String(t?.status || '').toLowerCase() === 'in_use');
  const activeWaitlist = (waitlist || []).filter((w) => ['waiting', 'called'].includes(String(w?.status || '').toLowerCase()));
  const unresolvedCalls = (floorCalls || []).filter((c) =>
    ['pending', 'acknowledged', 'en_route'].includes(String(c?.status || '').toLowerCase())
  );
  const pendingComplianceFlags = (taxEvents || []).filter((e) => !e?.w2g_generated || e?.withholding_required);

  const leaderRow = (highHands || []).find((h) => Number(h?.prize_amount) > 0 || h?.hand_rank) || null;
  const currentHighHand = leaderRow
    ? {
        id: leaderRow.id || null,
        player_display: redactPlayerNameForSocial(leaderRow.player_name),
        hand_rank: leaderRow.hand_rank || 'Qualifying High Hand',
        prize_amount: Number(leaderRow.prize_amount) || 0,
        table_number: leaderRow.table_number ?? null,
        created_at: leaderRow.created_at || null,
      }
    : null;

  const incidents = (incidentLogs || []).map((row) => {
    const meta = row?.metadata && typeof row.metadata === 'object' ? row.metadata : {};
    return {
      id: row.id || null,
      summary: meta.summary || row.target_name || 'Floor Incident',
      details: meta.details || '',
      category: meta.category || 'ruling',
      severity: meta.severity || 'normal',
      table_number: meta.table_number ?? null,
      logged_by: row.actor_name || 'Floor Staff',
      staff_id: row.staff_id || null,
      created_at: row.created_at || null,
    };
  });

  return {
    open_tables_count: openTables.length,
    open_tables: openTables.map((t) => ({
      id: t.id,
      table_number: t.table_number,
      game_type: t.game_type || 'NLH',
      stakes: t.stakes || '',
      player_count: Number(t.player_count) || 0,
      max_seats: Number(t.max_seats) || 9,
    })),
    active_waitlist_count: activeWaitlist.length,
    unresolved_calls_count: unresolvedCalls.length,
    unresolved_calls: unresolvedCalls.slice(0, 20),
    pending_compliance_count: pendingComplianceFlags.length,
    pending_compliance_flags: pendingComplianceFlags.slice(0, 15).map((e) => ({
      id: e.id,
      event_type: e.event_type || 'w2g',
      gross_amount: Number(e.gross_amount) || 0,
      net_amount: Number(e.net_amount) || 0,
      w2g_generated: Boolean(e.w2g_generated),
      withholding_required: Boolean(e.withholding_required),
      created_at: e.created_at,
    })),
    current_high_hand: currentHighHand,
    shift_incidents: incidents,
  };
}

// Auth: STAFF - requires valid staff session scoped to venue
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const timer = createServerTimer(res);

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      timer.flush();
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (!applyRateLimit(req, res, LIMITS.write)) {
      return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const rawVenueId =
      req.method === 'GET' ? (req.query?.venue_id ?? staff.venue_id) : (req.body?.venue_id ?? staff.venue_id);
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const since24hIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

      // Seated counts come from the seat rows. commander_tables.player_count is a
      // dead column nothing maintains (see pages/api/tables/index.js); the brief
      // read it and showed 0 seated at every table (2026-12-08).
      const [tablesRes, waitlistRes, callsRes, taxRes, hhRes, incidentsRes, seatsRes] = await Promise.all([
        supabase
          .from('commander_tables')
          .select('id, table_number, game_type, stakes, status, max_seats')
          .eq('venue_id', venueId)
          .eq('status', 'in_use')
          .order('table_number', { ascending: true })
          .limit(100),
        supabase
          .from('commander_waitlist')
          .select('id, game_type, stakes, status, signup_method')
          .eq('venue_id', venueId)
          .in('status', ['waiting', 'called'])
          .limit(300),
        supabase
          .from('commander_floor_calls')
          .select('id, table_number, reason, description, priority, status, created_at')
          .eq('venue_id', venueId)
          .in('status', ['pending', 'acknowledged', 'en_route'])
          .order('created_at', { ascending: false })
          .limit(50),
        supabase
          .from('commander_tax_events')
          .select('id, event_type, gross_amount, net_amount, w2g_generated, withholding_required, created_at')
          .eq('venue_id', venueId)
          .gte('created_at', since24hIso)
          .order('created_at', { ascending: false })
          .limit(30),
        supabase
          .from('commander_high_hands')
          .select('id, player_name, hand_rank, prize_amount, table_number, status, created_at')
          .eq('venue_id', venueId)
          .gte('created_at', since24hIso)
          .order('created_at', { ascending: false })
          .limit(5),
        supabase
          .from('commander_audit_logs')
          .select('id, action, target_type, target_id, target_name, actor_name, actor_type, staff_id, metadata, created_at')
          .eq('venue_id', venueId)
          .eq('target_type', 'shift_incident')
          .order('created_at', { ascending: false })
          .limit(25),
        supabase
          .from('commander_table_seats')
          .select('table_number')
          .eq('venue_id', venueId)
          .eq('status', 'occupied'),
      ]);

      if (tablesRes.error) {
        console.error('[floor/shift-handover] Tables query error:', tablesRes.error.message);
        timer.flush();
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Shift Handover Brief' },
        });
      }
      if (waitlistRes.error) console.warn('[floor/shift-handover] Waitlist warning:', waitlistRes.error.message);
      if (callsRes.error) console.warn('[floor/shift-handover] Calls warning:', callsRes.error.message);
      if (taxRes.error) console.warn('[floor/shift-handover] Tax warning:', taxRes.error.message);
      if (hhRes.error) console.warn('[floor/shift-handover] High hand warning:', hhRes.error.message);
      if (incidentsRes.error) console.warn('[floor/shift-handover] Incidents warning:', incidentsRes.error.message);
      if (seatsRes.error) console.warn('[floor/shift-handover] Seats warning:', seatsRes.error.message);
      const seatedByTable = {};
      for (const seat of seatsRes.data || []) {
        seatedByTable[seat.table_number] = (seatedByTable[seat.table_number] || 0) + 1;
      }

      // 2026-12-10 route audit (CMD-J): the brief went to any staff session,
      // tax events (W-2G amounts) and the floor's incident log included. Tax
      // events go to the roles that read cage records (CASHIER_VIEW_ROLES:
      // the Floor Calls page's floor and dual rate keep them), incident logs
      // to the incident roles (security keeps them). Others get the room
      // counts, calls and high hand only.
      const mayReadTax = hasRole(staff, CASHIER_VIEW_ROLES);
      const mayReadIncidents = hasRole(staff, INCIDENT_ROLES);
      const brief = buildShiftHandoverBrief({
        tables: (tablesRes.data || []).map((t) => ({ ...t, player_count: seatedByTable[t.table_number] || 0 })),
        waitlist: waitlistRes.data || [],
        floorCalls: callsRes.data || [],
        taxEvents: mayReadTax ? (taxRes.data || []) : [],
        highHands: hhRes.data || [],
        incidentLogs: mayReadIncidents ? (incidentsRes.data || []) : [],
      });

      timer.flush();
      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          generated_at: new Date().toISOString(),
          ...brief,
        },
      });
    }

    // POST — log a floor ruling / incident into commander_audit_logs
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const summary = String(body.summary || body.title || '').trim().slice(0, 140);
    if (!summary) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Incident Summary Is Required' },
      });
    }

    const rawCategory = String(body.category || 'ruling').trim().toLowerCase();
    const category = VALID_CATEGORIES.has(rawCategory) ? rawCategory : 'ruling';
    const rawSeverity = String(body.severity || 'normal').trim().toLowerCase();
    const severity = VALID_SEVERITIES.has(rawSeverity) ? rawSeverity : 'normal';
    const details = String(body.details || '').trim().slice(0, 600);
    const tableNumber =
      body.table_number != null && body.table_number !== ''
        ? Math.max(0, parseInt(body.table_number, 10) || 0)
        : null;

    // Resolve optional real staff_id (avoid FK issues on synthetic owner sessions)
    let resolvedStaffId = null;
    if (staff.id) {
      const { data: staffRow, error: staffLookupErr } = await supabase
        .from('commander_staff')
        .select('id')
        .eq('id', staff.id)
        .maybeSingle();
      if (staffLookupErr) {
        console.warn('[floor/shift-handover] Staff lookup warning:', staffLookupErr.message);
      } else if (staffRow?.id) {
        resolvedStaffId = staffRow.id;
      }
    }

    const nowIso = new Date().toISOString();
    const { data: created, error: insErr } = await supabase
      .from('commander_audit_logs')
      .insert({
        venue_id: venueId,
        action: 'shift_incident_logged',
        action_category: normalizeAuditCategory('floor'),
        target_type: 'shift_incident',
        target_id: tableNumber ? `table-${tableNumber}` : `venue-${venueId}`,
        target_name: summary,
        actor_type: 'staff',
        actor_name: staff.display_name || staff.name || 'Floor Staff',
        staff_id: resolvedStaffId,
        status: 'success',
        metadata: {
          category_detail: 'floor',
          category,
          severity,
          table_number: tableNumber,
          summary,
          details,
          logged_at: nowIso,
        },
      })
      .select('id, action, target_type, target_id, target_name, actor_name, actor_type, staff_id, metadata, created_at')
      .maybeSingle();

    if (insErr || !created) {
      console.error('[floor/shift-handover] Insert incident error:', insErr?.message);
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Log Floor Incident' },
      });
    }

    timer.flush();
    return res.status(201).json({
      success: true,
      data: {
        incident: {
          id: created.id,
          summary,
          details,
          category,
          severity,
          table_number: tableNumber,
          logged_by: created.actor_name,
          staff_id: created.staff_id,
          created_at: created.created_at,
        },
      },
      message: 'Shift Floor Incident Logged',
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[floor/shift-handover] Error reporting failed:', _loggingErr?.message || _loggingErr);
    }
    timer.flush();
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}

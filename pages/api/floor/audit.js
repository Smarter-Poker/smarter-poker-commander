/**
 * Room-Wide Floor Audit Trail API + CSV Export
 * GET /api/commander/floor/audit?venue_id=...&staff_id=...&table_number=...&action_type=...&since=...&limit=...&format=json|csv
 *
 * Aggregates floor-operational records from `commander_audit_logs` and
 * `commander_activity_log` for a single venue, filtered by staff member,
 * table number, allowlisted floor action type, and time window.
 * Supports formula-injection-safe RFC 4180 CSV download (`?format=csv`).
 *
 * Auth: STAFF (`guardStaff` + venue scoping + supervisor/floor report access)
 */
import { CASHIER_FAILURE_EVENT } from '../../../src/lib/commander/cashierFailureLog';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import {
  SUPERVISOR_ROLES,
  denyUnlessRole,
  denyUnlessAnyPermission,
} from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { csvSafeCell } from '../../../src/lib/commander/csvSafe';

export const MAX_FLOOR_AUDIT_LIMIT = 200;
export const DEFAULT_FLOOR_AUDIT_LIMIT = 100;
const DEFAULT_LOOKBACK_MS = 24 * 60 * 60 * 1000;
const MAX_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const FLOOR_AUDIT_ACTION_TYPES = Object.freeze([
  'all',
  'dealer_scan',
  'dealer_swap',
  'dealer_undo_push',
  'dealer_push_string',
  'must_move_transfer',
  'table_change_queue',
  'tablet_revoked',
  'floor_directive',
  'table_maintenance',
  'seat_hold',
  'permission_edit',
]);

export const FLOOR_AUDIT_ACTION_LABELS = Object.freeze({
  all: 'All Floor Actions',
  dealer_scan: 'Dealer Badge Scan',
  dealer_swap: 'Dealer Swap',
  dealer_undo_push: 'Dealer Undo Push',
  dealer_push_string: 'Dealer Push String',
  must_move_transfer: 'Must-Move Transfer',
  table_change_queue: 'Table-Change Queue',
  tablet_revoked: 'Tablet Revoked',
  floor_directive: 'Floor Directive',
  table_maintenance: 'Table Maintenance',
  seat_hold: 'Seat Hold',
  permission_edit: 'Permission Edit',
});

const ACTION_TYPE_SET = new Set(FLOOR_AUDIT_ACTION_TYPES);

const FLOOR_CATEGORIES = new Set([
  'floor',
  'table',
  'tables',
  'game',
  'games',
  'dealer',
  'dealers',
  'waitlist',
  'device',
  'devices',
  'staff',
  'settings',
  'security',
]);

const ACTION_MATCHERS = [
  { type: 'dealer_scan', re: /^dealer_scan_(?:in|refused)$/i },
  { type: 'dealer_swap', re: /dealer[_-]?swap|swap[_-]?dealer/i },
  { type: 'dealer_undo_push', re: /dealer[_-]?undo[_-]?push|undo[_-]?push|push[_-]?undo/i },
  { type: 'dealer_push_string', re: /dealer[_-]?push|push[_-]?string|rotation[_-]?push|dealer[_-]?assign|dealer[_-]?rotate/i },
  { type: 'must_move_transfer', re: /must[_-]?move|feeder[_-]?transfer/i },
  { type: 'table_change_queue', re: /table[_-]?change|seat[_-]?change/i },
  { type: 'tablet_revoked', re: /tablet[_-]?revok|device[_-]?revok|tablet[_-]?unpair|device[_-]?unpair/i },
  { type: 'table_maintenance', re: /maintenance/i },
  { type: 'seat_hold', re: /seat[_-]?hold|hold[_-]?seat|seat[_-]?held/i },
  { type: 'permission_edit', re: /permission[_-]?edit|floor[_-]?permission|role[_-]?permission|staff[_-]?permission/i },
  { type: 'floor_directive', re: /floor[_-]?directive|floor[_-]?call|shift[_-]?incident|floor[_-]?preset|floor[_-]?layout|table[_-]?open|table[_-]?clos|interest[_-]?list|waitlist[_-]?seat|waitlist[_-]?call/i },
];

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('floor/audit');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export function classifyFloorAuditAction(rawAction, rawCategory = '') {
  const action = String(rawAction || '').trim().toLowerCase();
  const category = String(rawCategory || '').trim().toLowerCase();
  for (const matcher of ACTION_MATCHERS) {
    if (matcher.re.test(action)) return matcher.type;
  }
  if (FLOOR_CATEGORIES.has(category)) {
    return 'floor_directive';
  }
  return null;
}

function extractTableNumber(row) {
  if (row?.table_number !== undefined && row?.table_number !== null && row?.table_number !== '') {
    const n = Number(row.table_number);
    if (Number.isInteger(n) && n > 0) return n;
  }
  const meta = row?.metadata && typeof row.metadata === 'object' ? row.metadata : null;
  if (meta) {
    for (const key of ['table_number', 'to_table', 'from_table', 'table']) {
      const n = Number(meta[key]);
      if (Number.isInteger(n) && n > 0) return n;
    }
  }
  const targetStr = String(row?.target_id || row?.target_name || '');
  const m = targetStr.match(/table[\s#-]*(\d{1,3})/i);
  if (m) {
    const n = Number(m[1]);
    if (Number.isInteger(n) && n > 0) return n;
  }
  return null;
}

function humanizeRawAction(raw) {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return 'Floor Action';
  return cleaned
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function summarizeMetadata(meta) {
  if (!meta || typeof meta !== 'object') return '';
  const parts = [];
  if (meta.summary) parts.push(String(meta.summary));
  if (meta.details) parts.push(String(meta.details));
  if (meta.reason) parts.push(`Reason: ${String(meta.reason)}`);
  if (meta.note) parts.push(String(meta.note));
  if (meta.resolution_note) parts.push(`Resolution: ${String(meta.resolution_note)}`);
  if (meta.dealer_name) parts.push(`Dealer: ${String(meta.dealer_name)}`);
  if (meta.player_name) parts.push(`Player: ${String(meta.player_name)}`);
  if (meta.from_table && meta.to_table) parts.push(`Table ${meta.from_table} -> Table ${meta.to_table}`);
  if (meta.seat_number) parts.push(`Seat ${meta.seat_number}`);
  return parts.join(' | ').slice(0, 320);
}

export function mergeAndFilterFloorAuditEntries({
  auditLogs = [],
  activityLogs = [],
  staffMap = {},
  staffId = null,
  tableNumber = null,
  actionType = 'all',
  limit = DEFAULT_FLOOR_AUDIT_LIMIT,
} = {}) {
  const normalized = [];

  for (const row of Array.isArray(auditLogs) ? auditLogs : []) {
    if (!row || typeof row !== 'object') continue;
    const classified = classifyFloorAuditAction(row.action, row.action_category);
    if (!classified) continue;

    const resolvedTable = extractTableNumber(row);
    const resolvedStaffId = row.staff_id || null;
    const staffRec = resolvedStaffId ? staffMap[String(resolvedStaffId)] : null;
    const actorName = row.actor_name
      || staffRec?.display_name
      || row.metadata?.actor_name
      || row.metadata?.staff_name
      || (row.actor_type === 'staff' ? 'Floor Staff' : 'System');

    normalized.push({
      id: `audit:${row.id || ''}`,
      source: 'audit',
      created_at: row.created_at || null,
      action_type: classified,
      action_label: FLOOR_AUDIT_ACTION_LABELS[classified] || 'Floor Directive',
      raw_action: String(row.action || ''),
      category: String(row.action_category || 'floor'),
      table_number: resolvedTable,
      staff_id: resolvedStaffId,
      actor_name: String(actorName),
      summary: String(row.target_name || humanizeRawAction(row.action)),
      details: summarizeMetadata(row.metadata),
      status: String(row.status || 'success'),
    });
  }

  for (const row of Array.isArray(activityLogs) ? activityLogs : []) {
    if (!row || typeof row !== 'object') continue;
    const classified = classifyFloorAuditAction(row.event_type, 'floor');
    if (!classified) continue;

    const resolvedTable = extractTableNumber(row);
    const resolvedStaffId = row.actor_id || null;
    const staffRec = resolvedStaffId ? staffMap[String(resolvedStaffId)] : null;
    const actorName = row.actor_name || staffRec?.display_name || 'Floor Staff';

    normalized.push({
      id: `activity:${row.id || ''}`,
      source: 'activity',
      created_at: row.created_at || null,
      action_type: classified,
      action_label: FLOOR_AUDIT_ACTION_LABELS[classified] || 'Floor Directive',
      raw_action: String(row.event_type || ''),
      category: 'floor',
      table_number: resolvedTable,
      staff_id: resolvedStaffId,
      actor_name: String(actorName),
      summary: String(row.message || humanizeRawAction(row.event_type)),
      details: String(row.detail || summarizeMetadata(row.metadata) || ''),
      status: 'recorded',
    });
  }

  const filtered = normalized.filter((entry) => {
    if (staffId && String(entry.staff_id || '') !== String(staffId)) return false;
    if (tableNumber !== null && entry.table_number !== tableNumber) return false;
    if (actionType && actionType !== 'all' && entry.action_type !== actionType) return false;
    return true;
  });

  filtered.sort((a, b) => {
    const ta = a.created_at ? Date.parse(a.created_at) : 0;
    const tb = b.created_at ? Date.parse(b.created_at) : 0;
    return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
  });

  const safeLimit = Math.min(MAX_FLOOR_AUDIT_LIMIT, Math.max(1, Number(limit) || DEFAULT_FLOOR_AUDIT_LIMIT));
  return filtered.slice(0, safeLimit);
}

export function buildFloorAuditCsv(entries = []) {
  const headers = ['Timestamp', 'Action Type', 'Action', 'Table', 'Staff', 'Summary', 'Details', 'Source'];
  const rows = (Array.isArray(entries) ? entries : []).map((e) => [
    e.created_at || '',
    e.action_label || e.action_type || '',
    e.raw_action || '',
    e.table_number !== null && e.table_number !== undefined ? `Table ${e.table_number}` : '',
    e.actor_name || '',
    e.summary || '',
    e.details || '',
    e.source || '',
  ]);
  return [headers.map(csvSafeCell).join(','), ...rows.map((r) => r.map(csvSafeCell).join(','))].join('\n');
}

// Auth: STAFF - requires floor supervisor or report permission scoped to venue
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const rawVenueId = req.query?.venue_id ?? staff.venue_id;
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Floor Audit Trail')) return;
    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'The Floor Audit Trail')) return;
    if (denyUnlessAnyPermission(res, staff, ['view_reports', 'manage_games'], 'The Floor Audit Trail')) return;

    // Validate optional filters
    const rawStaffId = typeof req.query?.staff_id === 'string' ? req.query.staff_id.trim() : '';
    if (rawStaffId && !UUID_RE.test(rawStaffId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Staff ID Must Be A Valid UUID' },
      });
    }
    const staffId = rawStaffId || null;

    const rawTableNumber = req.query?.table_number !== undefined ? String(req.query.table_number).trim() : '';
    let tableNumber = null;
    if (rawTableNumber !== '') {
      const parsedTable = Number(rawTableNumber);
      if (!Number.isInteger(parsedTable) || parsedTable <= 0 || parsedTable > 999) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Table Number Must Be A Positive Whole Number' },
        });
      }
      tableNumber = parsedTable;
    }

    const rawActionType = typeof req.query?.action_type === 'string' && req.query.action_type.trim()
      ? req.query.action_type.trim().toLowerCase()
      : 'all';
    if (!ACTION_TYPE_SET.has(rawActionType)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid Floor Audit Action Filter' },
      });
    }

    const rawFormat = typeof req.query?.format === 'string' && req.query.format.trim()
      ? req.query.format.trim().toLowerCase()
      : 'json';
    if (rawFormat !== 'json' && rawFormat !== 'csv') {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Format Must Be JSON Or CSV' },
      });
    }

    const nowMs = Date.now();
    let sinceMs = nowMs - DEFAULT_LOOKBACK_MS;
    if (typeof req.query?.since === 'string' && req.query.since.trim()) {
      const parsedSince = Date.parse(req.query.since.trim());
      if (!Number.isFinite(parsedSince)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Since Filter Must Be A Valid Timestamp' },
        });
      }
      sinceMs = Math.max(nowMs - MAX_LOOKBACK_MS, Math.min(nowMs, parsedSince));
    }
    const sinceIso = new Date(sinceMs).toISOString();

    const parsedLimit = req.query?.limit !== undefined && String(req.query.limit).trim() !== ''
      ? parseInt(String(req.query.limit), 10)
      : DEFAULT_FLOOR_AUDIT_LIMIT;
    const limit = Number.isInteger(parsedLimit)
      ? Math.min(MAX_FLOOR_AUDIT_LIMIT, Math.max(1, parsedLimit))
      : DEFAULT_FLOOR_AUDIT_LIMIT;

    const sb = getSupabase();

    let auditQuery = sb
      .from('commander_audit_logs')
      .select('id, venue_id, action, action_category, actor_name, actor_type, staff_id, target_type, target_id, target_name, status, metadata, created_at')
      .eq('venue_id', venueId)
      .gte('created_at', sinceIso)
      .order('created_at', { ascending: false })
      .limit(MAX_FLOOR_AUDIT_LIMIT);
    if (staffId) auditQuery = auditQuery.eq('staff_id', staffId);

    let activityQuery = sb
      .from('commander_activity_log')
      .select('id, venue_id, event_type, message, detail, actor_id, actor_name, table_number, metadata, created_at')
      .eq('venue_id', venueId)
      .neq('event_type', CASHIER_FAILURE_EVENT)
      .gte('created_at', sinceIso)
      .order('created_at', { ascending: false })
      .limit(MAX_FLOOR_AUDIT_LIMIT);
    if (staffId) activityQuery = activityQuery.eq('actor_id', staffId);
    if (tableNumber !== null) activityQuery = activityQuery.eq('table_number', tableNumber);

    const staffQuery = sb
      .from('commander_staff')
      .select('id, display_name, role')
      .eq('venue_id', venueId)
      .limit(200);

    const [auditRes, activityRes, staffRes] = await Promise.all([auditQuery, activityQuery, staffQuery]);

    if (auditRes.error && activityRes.error) {
      console.error('[floor/audit] Both audit and activity queries failed:', auditRes.error.message, activityRes.error.message);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Floor Audit Trail' },
      });
    }

    const partialSources = [];
    if (auditRes.error) {
      console.error('[floor/audit] Audit logs query error:', auditRes.error.message);
      partialSources.push('commander_audit_logs');
    }
    if (activityRes.error) {
      console.error('[floor/audit] Activity log query error:', activityRes.error.message);
      partialSources.push('commander_activity_log');
    }
    if (staffRes.error) {
      console.warn('[floor/audit] Staff lookup warning:', staffRes.error.message);
    }

    const staffMap = {};
    const staffOptions = [];
    for (const s of Array.isArray(staffRes.data) ? staffRes.data : []) {
      if (!s?.id) continue;
      staffMap[String(s.id)] = s;
      staffOptions.push({
        id: String(s.id),
        name: String(s.display_name || 'Staff Member'),
        role: String(s.role || ''),
      });
    }

    const entries = mergeAndFilterFloorAuditEntries({
      auditLogs: auditRes.error ? [] : (auditRes.data || []),
      activityLogs: activityRes.error ? [] : (activityRes.data || []),
      staffMap,
      staffId,
      tableNumber,
      actionType: rawActionType,
      limit,
    });

    if (rawFormat === 'csv') {
      const csv = buildFloorAuditCsv(entries);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="floor-audit-venue-${venueId}.csv"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.status(200).send(`\uFEFF${csv}`);
    }

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        since: sinceIso,
        limit,
        filters: {
          staff_id: staffId,
          table_number: tableNumber,
          action_type: rawActionType,
        },
        action_types: FLOOR_AUDIT_ACTION_TYPES,
        action_labels: FLOOR_AUDIT_ACTION_LABELS,
        staff_options: staffOptions,
        partial_sources: partialSources,
        total: entries.length,
        entries,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[floor/audit] Error report failed:', _loggingErr?.message || _loggingErr); }
    console.error('[floor/audit] Unexpected error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}

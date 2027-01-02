/**
 * Table Maintenance & Equipment Log API
 * GET   /api/commander/tables/maintenance[?table_id=<uuid>]
 * POST  /api/commander/tables/maintenance  { table_id, category, note }
 * PATCH /api/commander/tables/maintenance  { table_id, action: 'resolve', resolution_note }
 *
 * Manages per-table hardware/felt/shuffler maintenance state inside
 * `commander_tables.features` (`maintenance_issue` + bounded `maintenance_history`
 * max 10 entries) while enforcing a 409 conflict guard whenever a table has an
 * active game or occupied seats, and recording every transition to
 * `commander_audit_logs`.
 *
 * Auth: STAFF (`guardStaff` + session venue scoping); writes require
 * manager / floor / dualrate (`SUPERVISOR_ROLES`).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { enforceVenueFloorPermission } from '../../../src/lib/commander/floorPermissions';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { noteWrite } from '../../../src/lib/commander/writeGuard';
import {
  JAQK_SANDBOX_DRY_RUN_MESSAGE,
  isClubJaqkProtectedDemoMutation,
} from '../../../src/lib/commander/clubJaqkDemo24x7';

export const MAX_MAINTENANCE_HISTORY = 10;

export const MAINTENANCE_CATEGORIES = Object.freeze({
  shuffler_jam: 'Shuffler Jam',
  felt_damage: 'Felt Damage',
  tablet_mount: 'Tablet Mount',
  power_usb: 'Power / USB',
  chip_tray: 'Chip Tray',
  lighting: 'Lighting',
  other: 'Other',
});

export const MAINTENANCE_CATEGORY_KEYS = Object.freeze(Object.keys(MAINTENANCE_CATEGORIES));

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tables/maintenance');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export function isValidMaintenanceCategory(category) {
  return typeof category === 'string' && Object.prototype.hasOwnProperty.call(MAINTENANCE_CATEGORIES, category);
}

export function maintenanceCategoryLabel(category) {
  return isValidMaintenanceCategory(category) ? MAINTENANCE_CATEGORIES[category] : 'Other';
}

export function extractOpenMaintenanceIssue(table) {
  const features = table?.features && typeof table.features === 'object' && !Array.isArray(table.features)
    ? table.features
    : null;
  const issue = features?.maintenance_issue;
  if (!issue || typeof issue !== 'object' || Array.isArray(issue)) return null;
  if (issue.resolved_at) return null;
  const category = isValidMaintenanceCategory(issue.category) ? issue.category : 'other';
  return {
    category,
    category_label: maintenanceCategoryLabel(category),
    note: typeof issue.note === 'string' ? issue.note : '',
    reported_at: issue.reported_at || null,
    reported_by: issue.reported_by || null,
    reported_by_name: issue.reported_by_name || 'Staff',
    resolved_at: null,
  };
}

export function extractMaintenanceHistory(table) {
  const features = table?.features && typeof table.features === 'object' && !Array.isArray(table.features)
    ? table.features
    : null;
  const history = Array.isArray(features?.maintenance_history) ? features.maintenance_history : [];
  return history
    .filter((entry) => entry && typeof entry === 'object' && !Array.isArray(entry))
    .slice(0, MAX_MAINTENANCE_HISTORY)
    .map((entry) => {
      const category = isValidMaintenanceCategory(entry.category) ? entry.category : 'other';
      return {
        category,
        category_label: maintenanceCategoryLabel(category),
        note: typeof entry.note === 'string' ? entry.note : '',
        reported_at: entry.reported_at || null,
        reported_by: entry.reported_by || null,
        reported_by_name: entry.reported_by_name || 'Staff',
        resolved_at: entry.resolved_at || null,
        resolved_by: entry.resolved_by || null,
        resolved_by_name: entry.resolved_by_name || 'Staff',
        resolution_note: typeof entry.resolution_note === 'string' ? entry.resolution_note : '',
      };
    });
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function resolveMaintenanceAuditActor(supabase, staff) {
  let staffId = null;
  let userId = staff?.user_id || staff?.linked_user_id || null;
  const candidateId = staff?.id ? String(staff.id).trim() : '';
  const isPath2Owner = staff?.role === 'owner' && candidateId && String(staff?.user_id || '') === candidateId;
  if (candidateId && UUID_RE.test(candidateId) && !isPath2Owner) {
    const { data: row, error } = await supabase
      .from('commander_staff')
      .select('id')
      .eq('id', candidateId)
      .maybeSingle();
    if (!error && row?.id) {
      staffId = row.id;
    } else if (!userId) {
      userId = candidateId;
    }
  } else if (candidateId && !userId) {
    userId = candidateId;
  }
  return { staffId, userId };
}

function staffDisplayName(staff) {
  return String(staff?.display_name || staff?.name || 'Staff').trim().slice(0, 80) || 'Staff';
}

function cleanText(raw, maxLen = 500) {
  if (raw === null || raw === undefined) return '';
  return String(raw).trim().slice(0, maxLen);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!['GET', 'POST', 'PATCH'].includes(req.method)) {
      res.setHeader('Allow', ['GET', 'POST', 'PATCH']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const venueId = staff.venue_id;
    if (venueId === undefined || venueId === null || venueId === '') {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }

    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const requestedVenueId = req.method === 'GET' ? req.query?.venue_id : body.venue_id;
    if (requestedVenueId !== undefined && requestedVenueId !== null && requestedVenueId !== '') {
      if (denyCrossVenue(res, staff, { venue_id: requestedVenueId }, 'Table Maintenance')) return;
    }

    const sb = getSupabase();

    if (req.method === 'GET') {
      const tableId = typeof req.query?.table_id === 'string' && req.query.table_id.trim()
        ? req.query.table_id.trim()
        : null;

      let tablesQuery = sb
        .from('commander_tables')
        .select('id, venue_id, table_number, table_name, status, features, current_game_id')
        .eq('venue_id', venueId)
        .order('table_number', { ascending: true })
        .limit(200);
      if (tableId) tablesQuery = tablesQuery.eq('id', tableId);

      let auditQuery = sb
        .from('commander_audit_logs')
        .select('id, action, action_category, target_id, target_name, actor_name, changes, metadata, created_at')
        .eq('venue_id', venueId)
        .eq('target_type', 'commander_tables')
        .in('action', ['table_maintenance_opened', 'table_maintenance_resolved'])
        .order('created_at', { ascending: false })
        .limit(50);
      if (tableId) auditQuery = auditQuery.eq('target_id', tableId);

      const [tablesRes, auditRes] = await Promise.all([tablesQuery, auditQuery]);
      if (tablesRes.error) {
        console.error('[tables/maintenance] tables read failed:', tablesRes.error.message || tablesRes.error);
        return res.status(500).json({ success: false, error: 'Failed To Load Table Maintenance Records' });
      }
      if (auditRes.error) {
        console.error('[tables/maintenance] audit read failed:', auditRes.error.message || auditRes.error);
        return res.status(500).json({ success: false, error: 'Failed To Load Maintenance Audit Events' });
      }

      const rows = Array.isArray(tablesRes.data) ? tablesRes.data : [];
      const tableSummaries = rows.map((t) => ({
        table_id: t.id,
        table_number: t.table_number,
        table_name: t.table_name || null,
        status: t.status,
        maintenance_issue: extractOpenMaintenanceIssue(t),
        maintenance_history: extractMaintenanceHistory(t),
      }));

      const openIssues = tableSummaries
        .filter((t) => Boolean(t.maintenance_issue))
        .map((t) => ({
          table_id: t.table_id,
          table_number: t.table_number,
          table_name: t.table_name,
          status: t.status,
          issue: t.maintenance_issue,
          history_count: t.maintenance_history.length,
        }));

      const recentEvents = (Array.isArray(auditRes.data) ? auditRes.data : []).map((ev) => ({
        id: ev.id,
        action: ev.action,
        table_id: ev.target_id,
        table_name: ev.target_name || null,
        actor_name: ev.actor_name || 'Staff',
        metadata: ev.metadata && typeof ev.metadata === 'object' ? ev.metadata : {},
        changes: ev.changes && typeof ev.changes === 'object' ? ev.changes : {},
        created_at: ev.created_at,
      }));

      return res.status(200).json({
        success: true,
        data: {
          categories: MAINTENANCE_CATEGORIES,
          open_issues: openIssues,
          tables: tableSummaries,
          recent_events: recentEvents,
        },
      });
    }

    // Writes (POST / PATCH) require manager / floor / dualrate (SUPERVISOR_ROLES) and venue floor permission
    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Updating Table Maintenance')) return;
    if (!(await enforceVenueFloorPermission(sb, res, staff, 'manage_maintenance', 'Updating Table Maintenance'))) return;

    const tableId = typeof body.table_id === 'string' ? body.table_id.trim() : '';
    if (!tableId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tableId)) {
      return res.status(400).json({ success: false, error: 'Valid Table ID Is Required' });
    }

    const { data: table, error: fetchErr } = await sb
      .from('commander_tables')
      .select('id, venue_id, table_number, table_name, status, current_game_id, features')
      .eq('id', tableId)
      .maybeSingle();

    if (fetchErr) {
      console.error('[tables/maintenance] table lookup failed:', fetchErr.message || fetchErr);
      return res.status(500).json({ success: false, error: 'Failed To Load Table' });
    }
    if (!table) {
      return res.status(404).json({ success: false, error: 'Table Not Found' });
    }
    if (denyCrossVenue(res, staff, table, 'Table')) return;

    const baseFeatures = table.features && typeof table.features === 'object' && !Array.isArray(table.features)
      ? table.features
      : {};

    if (req.method === 'POST') {
      const category = typeof body.category === 'string' ? body.category.trim().toLowerCase() : '';
      if (!isValidMaintenanceCategory(category)) {
        return res.status(400).json({ success: false, error: 'Valid Maintenance Category Is Required' });
      }
      const note = cleanText(body.note, 500);

      if (
        Number(table.table_number) <= 20
        && isClubJaqkProtectedDemoMutation(req, staff, table.venue_id)
      ) {
        return res.status(200).json({
          success: true,
          data: {
            dry_run: true,
            demo_protected: true,
            table: { ...table, status: 'maintenance' },
            message: JAQK_SANDBOX_DRY_RUN_MESSAGE,
          },
        });
      }

      // Refuse with 409 if the table currently has an active game or occupied seats
      const [activeGamesRes, occupiedSeatsRes, liveSessionsRes] = await Promise.all([
        sb.from('commander_games')
          .select('id, status')
          .eq('venue_id', table.venue_id)
          .eq('table_id', table.id)
          .in('status', ['waiting', 'running', 'breaking'])
          .limit(5),
        sb.from('commander_table_seats')
          .select('seat_number')
          .eq('venue_id', table.venue_id)
          .eq('table_number', table.table_number)
          .eq('status', 'occupied')
          .limit(20),
        sb.from('commander_table_sessions')
          .select('id')
          .eq('venue_id', table.venue_id)
          .eq('table_number', table.table_number)
          .in('status', ['active', 'paused', 'meal_break'])
          .limit(20),
      ]);

      if (activeGamesRes.error || occupiedSeatsRes.error || liveSessionsRes.error) {
        console.error(
          '[tables/maintenance] occupancy check failed:',
          activeGamesRes.error?.message,
          occupiedSeatsRes.error?.message,
          liveSessionsRes.error?.message
        );
        return res.status(500).json({ success: false, error: 'Failed To Verify Active Games And Seats' });
      }

      const hasActiveGame = Boolean(table.current_game_id)
        || table.status === 'in_use'
        || (Array.isArray(activeGamesRes.data) && activeGamesRes.data.length > 0);
      const hasOccupiedSeats = (Array.isArray(occupiedSeatsRes.data) && occupiedSeatsRes.data.length > 0)
        || (Array.isArray(liveSessionsRes.data) && liveSessionsRes.data.length > 0);

      if (hasActiveGame || hasOccupiedSeats) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'TABLE_OCCUPIED',
            message: 'Cannot Place Table In Maintenance While A Game Or Occupied Seats Are Active',
          },
        });
      }

      const nowIso = new Date().toISOString();
      const reporterName = staffDisplayName(staff);
      const issue = {
        category,
        category_label: MAINTENANCE_CATEGORIES[category],
        note,
        reported_at: nowIso,
        reported_by: staff.id || staff.user_id || null,
        reported_by_name: reporterName,
        resolved_at: null,
      };
      const nextFeatures = { ...baseFeatures, maintenance_issue: issue };

      const { data: updated, error: updateErr } = await sb
        .from('commander_tables')
        .update({ status: 'maintenance', features: nextFeatures })
        .eq('id', table.id)
        .eq('venue_id', table.venue_id)
        .select('id, venue_id, table_number, table_name, status, features')
        .maybeSingle();

      if (updateErr || !updated) {
        console.error('[tables/maintenance] open update failed:', updateErr?.message || updateErr);
        return res.status(500).json({ success: false, error: 'Failed To Open Maintenance Issue' });
      }

      const openActor = await resolveMaintenanceAuditActor(sb, staff);
      const openAuditRes = await sb.from('commander_audit_logs').insert({
        venue_id: table.venue_id,
        staff_id: openActor.staffId,
        user_id: openActor.userId,
        action: 'table_maintenance_opened',
        action_category: 'table',
        actor_type: 'staff',
        actor_name: reporterName,
        status: 'success',
        target_type: 'commander_tables',
        target_id: String(table.id),
        target_name: table.table_name || `Table ${table.table_number}`,
        changes: {
          status: { old: table.status, new: 'maintenance' },
          maintenance_issue: issue,
        },
        metadata: {
          table_number: table.table_number,
          category,
          category_label: MAINTENANCE_CATEGORIES[category],
          note,
        },
      });
      noteWrite(openAuditRes, 'tables/maintenance:opened');

      return res.status(200).json({
        success: true,
        data: {
          table: updated,
          issue,
        },
      });
    }

    // PATCH — resolve an open maintenance issue
    const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
    if (action !== 'resolve') {
      return res.status(400).json({ success: false, error: 'Supported Action Is Resolve' });
    }

    const currentIssue = extractOpenMaintenanceIssue(table);
    if (!currentIssue && table.status !== 'maintenance') {
      return res.status(400).json({ success: false, error: 'No Open Maintenance Issue On This Table' });
    }

    const nowIso = new Date().toISOString();
    const resolverName = staffDisplayName(staff);
    const resolutionNote = cleanText(body.resolution_note, 500);
    const resolvedEntry = {
      category: currentIssue?.category || 'other',
      category_label: currentIssue?.category_label || 'Other',
      note: currentIssue?.note || '',
      reported_at: currentIssue?.reported_at || nowIso,
      reported_by: currentIssue?.reported_by || null,
      reported_by_name: currentIssue?.reported_by_name || 'Staff',
      resolved_at: nowIso,
      resolved_by: staff.id || staff.user_id || null,
      resolved_by_name: resolverName,
      resolution_note: resolutionNote,
    };

    const priorHistory = extractMaintenanceHistory(table);
    const nextHistory = [resolvedEntry, ...priorHistory].slice(0, MAX_MAINTENANCE_HISTORY);
    const nextFeatures = {
      ...baseFeatures,
      maintenance_issue: null,
      maintenance_history: nextHistory,
    };

    const shouldRestoreAvailable = table.status === 'maintenance' && !table.current_game_id;
    const updatePayload = shouldRestoreAvailable
      ? { status: 'available', features: nextFeatures }
      : { features: nextFeatures };

    const { data: updated, error: updateErr } = await sb
      .from('commander_tables')
      .update(updatePayload)
      .eq('id', table.id)
      .eq('venue_id', table.venue_id)
      .select('id, venue_id, table_number, table_name, status, features')
      .maybeSingle();

    if (updateErr || !updated) {
      console.error('[tables/maintenance] resolve update failed:', updateErr?.message || updateErr);
      return res.status(500).json({ success: false, error: 'Failed To Resolve Maintenance Issue' });
    }

    const resolveActor = await resolveMaintenanceAuditActor(sb, staff);
    const resolveAuditRes = await sb.from('commander_audit_logs').insert({
      venue_id: table.venue_id,
      staff_id: resolveActor.staffId,
      user_id: resolveActor.userId,
      action: 'table_maintenance_resolved',
      action_category: 'table',
      actor_type: 'staff',
      actor_name: resolverName,
      status: 'success',
      target_type: 'commander_tables',
      target_id: String(table.id),
      target_name: table.table_name || `Table ${table.table_number}`,
      changes: {
        status: shouldRestoreAvailable
          ? { old: table.status, new: 'available' }
          : { old: table.status, new: table.status },
        maintenance_resolved: resolvedEntry,
      },
      metadata: {
        table_number: table.table_number,
        category: resolvedEntry.category,
        category_label: resolvedEntry.category_label,
        resolution_note: resolutionNote,
      },
    });
    noteWrite(resolveAuditRes, 'tables/maintenance:resolved');

    return res.status(200).json({
      success: true,
      data: {
        table: updated,
        resolved: resolvedEntry,
        maintenance_history: nextHistory,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[tables/maintenance] Error report failed:', _loggingErr?.message || _loggingErr); }
    console.error('[tables/maintenance] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}

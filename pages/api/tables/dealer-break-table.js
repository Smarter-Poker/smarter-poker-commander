/**
 * Dealer Break Table API
 * POST /api/commander/tables/dealer-break-table
 *   Body: { venue_id?, table_id, break_table: boolean }
 *
 * Marks or unmarks a cash or tournament table as a break table. When a new
 * dealer pushes in behind the dealer seated at a break table, the dealer who
 * was seated goes on a timed break (src/lib/commander/dealerBreakTable.js).
 *
 * Auth: floor and above (the people who run the dealer rotation).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { logAction, AuditActions } from '../../../src/lib/commander/audit';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { broadcastDealerRotationSync } from '../../../src/lib/commander/dealerRotationSync';
import { BREAK_TABLE_BREAK_MINUTES, isBreakTable, withBreakTableMark } from '../../../src/lib/commander/dealerBreakTable';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tables/dealer-break-table');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Marking A Dealer Break Table')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const tableId = String(body.table_id || '');
    if (!UUID_RE.test(tableId)) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Choose A Table' } });
    }
    if (typeof body.break_table !== 'boolean') {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Say Whether This Is A Dealer Break Table' } });
    }

    const sb = getSupabase();
    const { data: table, error: readErr } = await sb
      .from('commander_tables')
      .select('id, venue_id, table_number, features')
      .eq('id', tableId)
      .maybeSingle();
    if (readErr) throw readErr;
    if (!table) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Table Not Found' } });
    }
    if (denyCrossVenue(res, staff, table, 'Table')) return;

    const wasBreakTable = isBreakTable(table);
    if (wasBreakTable !== body.break_table) {
      const { data: saved, error: saveErr } = await sb
        .from('commander_tables')
        .update({ features: withBreakTableMark(table.features, body.break_table) })
        .eq('id', table.id)
        .eq('venue_id', table.venue_id)
        .select('id')
        .maybeSingle();
      if (saveErr) throw saveErr;
      if (!saved) {
        return res.status(409).json({ success: false, error: { code: 'TABLE_CHANGED', message: 'This Table Changed. Refresh And Try Again.' } });
      }
      try {
        await logAction(AuditActions.TABLE_UPDATE, {
          venueId: table.venue_id,
          staffId: staff.id,
          targetId: table.id,
          targetType: 'commander_tables',
          targetName: `Table ${table.table_number}`,
          metadata: { table_number: table.table_number, break_table: body.break_table },
          req,
        });
      } catch (auditErr) {
        console.warn('[tables/dealer-break-table] audit record failed:', auditErr?.message || auditErr);
      }
      await broadcastDealerRotationSync({ venueId: table.venue_id, tableNumber: table.table_number, reason: 'break_table_changed' });
    }

    return res.status(200).json({
      success: true,
      data: {
        table_id: table.id,
        table_number: table.table_number,
        break_table: body.break_table,
        break_minutes: BREAK_TABLE_BREAK_MINUTES,
        message: body.break_table
          ? `Table ${table.table_number} Is A Dealer Break Table. The Dealer Pushed Out Goes On Break For ${BREAK_TABLE_BREAK_MINUTES} Minutes.`
          : `Table ${table.table_number} Is No Longer A Dealer Break Table`,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* non-fatal */ }
    console.warn('[API Error /tables/dealer-break-table]', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Update Dealer Break Table' } });
    }
  }
}

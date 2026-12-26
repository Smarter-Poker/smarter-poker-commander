/**
 * Provision Tables API
 * POST /api/commander/tables/provision-tables
 *
 * Creates missing commander_tables rows for a venue.
 * Used to retroactively add tables for venues that registered
 * before auto-provisioning was implemented.
 *
 * Body: { venue_id, count, max_seats? }
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardWriteStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessPermission } from '../../../src/lib/commander/roleGuard';
import { logAction } from '../../../src/lib/commander/audit';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { noteWrite } from '../../../src/lib/commander/writeGuard';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('tables/provision-tables');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF_WRITE - requires manager or owner role
export default async function handler(req, res) {
  try {
      res.setHeader('Cache-Control', 'private, no-store');
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
          if (!applyRateLimit(req, res, LIMITS.write)) return;
      }

      if (req.method !== 'POST') {
          return res.status(405).json({ success: false, error: 'Method Not Allowed' });
      }

      // Auth guard
      const _auth = await guardWriteStaff(req, res);
      if (!_auth) return;

      // 2026-12-10 route audit (CMD-F): creating up to 200 tables and
      // rewriting the room's table count stopped at a staff session.
      // Creating and deleting a table is a Manage Games action.
      if (denyUnlessPermission(res, _auth, 'manage_games', 'Creating Tables')) return;

      const { venue_id, count, max_seats = 9 } = req.body || {};

      if (!venue_id) {
          return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
      }
      if (denyCrossVenue(res, _auth, { venue_id }, 'Tables')) return;
      if (!Number.isInteger(count) || count < 1 || count > 200) {
          return res.status(400).json({ success: false, error: 'Count Must Be Between 1 And 200' });
      }
      const parsedMaxSeats = typeof max_seats === 'number' || (typeof max_seats === 'string' && /^-?\d+$/.test(max_seats.trim()))
          ? Number(max_seats)
          : NaN;
      if (!Number.isInteger(parsedMaxSeats) || parsedMaxSeats < 2 || parsedMaxSeats > 10) {
          return res.status(400).json({ success: false, error: 'Max Seats Must Be An Integer Between 2 And 10' });
      }

      try {
          // 1. Verify venue exists
          const { data: venue, error: venueErr } = await getSupabase()
              .from('poker_venues')
              .select('id, name')
              .eq('id', venue_id)
              .maybeSingle();

          if (venueErr || !venue) {
              return res.status(404).json({ success: false, error: 'Venue Not Found' });
          }

          // 2. Get existing tables
          const { data: existingTables, error: existingErr } = await getSupabase()
              .from('commander_tables')
              .select('table_number')
              .eq('venue_id', venue_id);
          if (existingErr) throw existingErr;

          const existingNumbers = new Set((existingTables || []).map(t => t.table_number));

          // 3. Create missing tables
          const tablesToInsert = [];
          for (let i = 1; i <= count; i++) {
              if (!existingNumbers.has(i)) {
                  tablesToInsert.push({
                      venue_id,
                      table_number: i,
                      table_name: `Table ${i}`,
                      max_seats: parsedMaxSeats,
                      status: 'available',
                  });
              }
          }

          if (tablesToInsert.length === 0) {
              return res.status(200).json({
                  success: true,
                  message: `All ${count} Tables Already Exist For ${venue.name}`,
                  created: 0,
                  existing: existingNumbers.size,
              });
          }

          const { error: insertErr } = await getSupabase()
              .from('commander_tables')
              .insert(tablesToInsert);

          if (insertErr) {
              console.error('Table provision insert error:', insertErr);
              try { reportApiError(insertErr, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
              return res.status(500).json({ success: false, error: 'Database Error' });
          }

          // 4. Update poker_venues.poker_tables count
          noteWrite(await getSupabase()
              .from('poker_venues')
              .update({ poker_tables: count })
              .eq('id', venue_id), 'tables/provision-tables:poker_venues.update');

          // Audit log (M-16: safe Path-2 owner staff_id FK handling)
          if (_auth && _auth !== true) {
              const candId = _auth.id ? String(_auth.id).trim() : '';
              const isPath2Owner = _auth.role === 'owner' && candId && String(_auth.user_id || '') === candId;
              let safeStaffId = null;
              let safeUserId = _auth.user_id || _auth.linked_user_id || null;
              if (candId && !isPath2Owner) {
                  const { data: staffRow, error: staffErr } = await getSupabase()
                      .from('commander_staff')
                      .select('id')
                      .eq('id', candId)
                      .maybeSingle();
                  if (!staffErr && staffRow?.id) safeStaffId = staffRow.id;
                  else if (!safeUserId) safeUserId = candId;
              } else if (candId && !safeUserId) {
                  safeUserId = candId;
              }
              await logAction({ action: 'provision_tables', category: 'table' }, {
                  venueId: venue_id,
                  staffId: safeStaffId,
                  userId: safeUserId,
                  targetId: venue_id,
                  targetType: 'poker_venues',
                  targetName: venue.name,
                  metadata: { count_requested: count, tables_created: tablesToInsert.length, max_seats: parsedMaxSeats },
                  req
              });
          }

          return res.status(200).json({
              success: true,
              message: `Provisioned ${tablesToInsert.length} Tables For ${venue.name}`,
              created: tablesToInsert.length,
              existing: existingNumbers.size,
              total: existingNumbers.size + tablesToInsert.length,
          });

      } catch (err) {
          console.warn('Provision tables error:', err);
          return res.status(500).json({ success: false, error: 'Internal Server Error' });
      }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

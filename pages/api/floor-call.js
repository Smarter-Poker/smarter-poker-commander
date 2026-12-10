/**
 * Commander Floor Call API - POST /api/commander/floor-call
 * Creates or cancels a floor call alert that broadcasts to all Commander screens in real-time
 *
 * Actions:
 *   - default: Create a new floor call
 *   - cancel: Resolve/cancel an active floor call
 *
 * Schema: commander_floor_calls
 *   id, venue_id, table_number, reason, description, priority, status,
 *   called_by, responded_by, responded_at, resolution, created_at
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { guardWriteStaff } from '../../src/lib/commander/auth';
import { denyCrossVenue } from '../../src/lib/commander/venueScope';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { noteWrite } from '../../src/lib/commander/writeGuard';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('floor-call');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF_WRITE - requires valid staff session
export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardWriteStaff(req, res);
    if (!staff) return;

    const scopedVenueId = (staff && staff.venue_id !== undefined && staff.venue_id !== null)
      ? staff.venue_id
      : null;

    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const { action, call_id, venue_id, table_number, table_name, called_by } = body;

      // ── Cancel an active floor call ──
      if (action === 'cancel' && call_id) {
        const { data: existingCall, error: lookupErr } = await getSupabase()
          .from('commander_floor_calls')
          .select('id, venue_id')
          .eq('id', call_id)
          .maybeSingle();

        if (lookupErr) {
          console.error('[floor-call] Lookup error:', lookupErr.message || lookupErr);
          return res.status(500).json({ success: false, error: 'Database Error' });
        }

        if (!existingCall) {
          return res.status(404).json({ success: false, error: 'Floor Call Not Found' });
        }

        if (denyCrossVenue(res, staff, existingCall, 'Floor Call')) return;

        const { error } = await getSupabase()
          .from('commander_floor_calls')
          .update({
            status: 'cancelled',
            responded_at: new Date().toISOString(),
            resolution: 'Cancelled By Tablet',
          })
          .eq('id', call_id)
          .eq('venue_id', existingCall.venue_id);

        if (error) {
          console.warn('Floor call cancel error:', error);
          return res.status(500).json({ success: false, error: 'Failed To Cancel Floor Call' });
        }
        return res.status(200).json({ success: true, data: { cancelled: true } });
      }

      // ── Create a new floor call ──
      if (scopedVenueId !== null && venue_id && String(venue_id) !== String(scopedVenueId)) {
        return res.status(403).json({ success: false, error: 'You Are Not Staff At This Venue' });
      }
      const effectiveVenueId = scopedVenueId !== null ? scopedVenueId : venue_id;
      const parsedTable = parseInt(table_number, 10);

      if (!effectiveVenueId || !Number.isFinite(parsedTable) || parsedTable <= 0) {
        return res.status(400).json({ success: false, error: 'Venue ID And Table Number Are Required' });
      }

      // Check for existing open call from same table (prevent spam).
      const { data: existing, error: existingErr } = await getSupabase()
        .from('commander_floor_calls')
        .select('id, created_at')
        .eq('venue_id', effectiveVenueId)
        .eq('table_number', parsedTable)
        .in('status', ['pending', 'acknowledged', 'en_route'])
        .limit(1);

      if (existingErr) {
        console.error('[floor-call] Existing call check error:', existingErr.message || existingErr);
        return res.status(500).json({ success: false, error: 'Database Error' });
      }

      if (existing && existing.length > 0) {
        const age = (Date.now() - new Date(existing[0].created_at).getTime()) / 1000;
        if (age < 60) {
          return res.status(200).json({
            success: true,
            data: { id: existing[0].id, already_active: true, message: 'Floor Call Already Active' },
          });
        }
        // Resolve old stale call
        noteWrite(await getSupabase()
          .from('commander_floor_calls')
          .update({ status: 'resolved', responded_at: new Date().toISOString(), resolution: 'Auto-Expired' })
          .eq('id', existing[0].id)
          .eq('venue_id', effectiveVenueId), 'floor-call:commander_floor_calls.update');
      }

      const { data: call, error } = await getSupabase()
        .from('commander_floor_calls')
        .insert({
          venue_id: effectiveVenueId,
          table_number: parsedTable,
          reason: 'floor_request',
          description: `Table ${parsedTable}${table_name ? ` (${String(table_name).slice(0, 60)})` : ''} Needs Floor Assistance`,
          priority: 'normal',
          status: 'pending',
          // 2026-12-10 (CMD-J): label and table name bounded.
          called_by: (called_by ? String(called_by).slice(0, 80) : '') || 'Tablet',
        })
        .select()
        .maybeSingle();

      if (error || !call) {
        console.warn('Floor call create error:', error);
        return res.status(500).json({ success: false, error: 'Failed To Create Floor Call' });
      }

      return res.status(200).json({
        success: true,
        data: { id: call.id, table_number: parsedTable, description: call.description },
      });
    } catch (error) {
      console.warn('Floor call error:', error);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

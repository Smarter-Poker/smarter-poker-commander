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
import { DEVICE_CREDENTIAL_HEADER, checkDeviceCredential } from '../../src/lib/commander/deviceCredential';
import { DEALER_REQUESTS, OPEN_REQUESTS } from '../../src/lib/commander/dealerRequests';
import { tabletRequestId } from '../../src/lib/commander/tabletRequestId';
import { guardWriteStaff } from '../../src/lib/commander/auth';
import { denyCrossVenue } from '../../src/lib/commander/venueScope';
import { reportApiError } from '../../src/lib/apiErrorHandler';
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

    const token = req.headers?.[DEVICE_CREDENTIAL_HEADER];
    let staff;
    let device;
    if (token) {
      const checked = await checkDeviceCredential(token, getSupabase());
      if (checked.error) return res.status(checked.error.status).json({ success: false, error: checked.error });
      device = checked.device;
      if (device.kind !== 'tablet' || req.body?.action || Number(req.body?.table_number) !== device.table_number) {
        return res.status(403).json({ success: false, error: 'This Device Can Only Call Its Own Table' });
      }
    } else {
      staff = await guardWriteStaff(req, res);
      if (!staff) return;
    }
    const scopedVenueId = device?.venue_id ?? staff?.venue_id;
    if (!scopedVenueId) return res.status(403).json({ success: false, error: 'Room Required' });

    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const { action, call_id, venue_id, table_number, table_name, called_by } = body;

      // ── Cancel an active floor call ──
      if (action === 'cancel' && call_id) {
        const { data: existingCall, error: lookupErr } = await getSupabase()
          .from('commander_floor_calls')
          .select('id, venue_id, status')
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

        if (existingCall.status === 'cancelled') return res.status(200).json({ success: true, data: { cancelled: true } });
        const { data: cancelled, error } = await getSupabase()
          .from('commander_floor_calls')
          .update({
            status: 'cancelled',
            responded_at: new Date().toISOString(),
            resolution: 'Cancelled By Tablet',
          })
          .eq('id', call_id)
          .eq('venue_id', existingCall.venue_id)
          .eq('status', 'pending').select('id').maybeSingle();

        if (error) {
          console.warn('Floor call cancel error:', error);
          return res.status(500).json({ success: false, error: 'Failed To Cancel Floor Call' });
        }
        if (!cancelled) return res.status(409).json({ success: false, error: 'This Call Has Already Been Picked Up Or Closed' });
        return res.status(200).json({ success: true, data: { cancelled: true } });
      }

      // ── Create a new floor call ──
      if (scopedVenueId !== null && venue_id && String(venue_id) !== String(scopedVenueId)) {
        return res.status(403).json({ success: false, error: 'You Are Not Staff At This Venue' });
      }
      const effectiveVenueId = scopedVenueId !== null ? scopedVenueId : venue_id;
      const parsedTable = /^\d+$/.test(String(table_number)) && !Array.isArray(table_number) ? Number(table_number) : NaN;

      if (!effectiveVenueId || !Number.isSafeInteger(parsedTable) || parsedTable <= 0) {
        return res.status(400).json({ success: false, error: 'Venue ID And Table Number Are Required' });
      }

      const typed = Object.hasOwn(body, 'dealer_request');
      const reason = typed ? body.dealer_request : 'floor_request';
      if (typed && (typeof reason !== 'string' || !Object.hasOwn(DEALER_REQUESTS, reason))) {
        return res.status(400).json({ success: false, error: 'Invalid Dealer Request' });
      }
      const returnReceipt = (receipt) => {
        if (receipt.reason !== reason) {
          return res.status(409).json({ success: false, error: 'Request Key Already Used' });
        }
        return res.status(200).json({ success: true, data: receipt });
      };
      const key = req.headers?.['x-idempotency-key'];
      const rowId = tabletRequestId(key, effectiveVenueId, parsedTable, 'tablet-floor-call');
      if (key && !rowId) return res.status(400).json({ success: false, error: 'Invalid Request Key' });
      if (rowId) {
        const { data: receipt, error } = await getSupabase().from('commander_floor_calls')
          .select('id, status, reason').eq('id', rowId).eq('venue_id', effectiveVenueId).eq('table_number', parsedTable).maybeSingle();
        if (error) throw error;
        if (receipt) return returnReceipt(receipt);
      }
      // Check for existing open call from same table (prevent spam).
      const { data: existing, error: existingErr } = await getSupabase()
        .from('commander_floor_calls')
        .select('id, created_at, status')
        .eq('venue_id', effectiveVenueId)
        .eq('table_number', parsedTable)
        .eq('reason', reason)
        .in('status', Object.keys(OPEN_REQUESTS))
        .limit(1);

      if (existingErr) {
        console.error('[floor-call] Existing call check error:', existingErr.message || existingErr);
        return res.status(500).json({ success: false, error: 'Database Error' });
      }

      if (existing && existing.length > 0) {
        return res.status(200).json({
          success: true,
          data: { id: existing[0].id, reason, status: existing[0].status, already_active: true, message: 'Floor Call Already Active' },
        });
      }

      const seat = Number(body.seat_number);
      const seatLabel = Number.isInteger(seat) && seat > 0 && seat <= 99 ? ` · Seat ${seat}` : '';
      const notes = device && typeof body.details?.notes === 'string' ? body.details.notes.trim().slice(0, 300) : '';
      const { data: call, error } = await getSupabase()
        .from('commander_floor_calls')
        .insert({
          ...(rowId ? { id: rowId } : {}),
          venue_id: effectiveVenueId,
          table_number: parsedTable,
          reason,
          description: typed ? `${DEALER_REQUESTS[reason]} Requested At Table ${parsedTable}` : `Table ${parsedTable}${table_name ? ` (${String(table_name).slice(0, 60)})` : ''} Needs Floor Assistance${seatLabel}${notes ? ` · ${notes}` : ''}`,
          priority: reason === 'chip_fill' ? 'high' : 'normal',
          status: 'pending',
          // 2026-12-10 (CMD-J): label and table name bounded.
          called_by: typed ? 'Dealer Tablet' : (called_by ? String(called_by).slice(0, 80) : '') || 'Tablet',
        })
        .select()
        .maybeSingle();

      if (rowId && error?.code === '23505') {
        const { data: saved, error: readError } = await getSupabase().from('commander_floor_calls')
          .select('id, status, reason').eq('id', rowId).eq('venue_id', effectiveVenueId).eq('table_number', parsedTable).maybeSingle();
        if (readError || !saved) throw readError || new Error('Missing Floor Call Receipt');
        return returnReceipt(saved);
      }
      if (error || !call) {
        console.warn('Floor call create error:', error);
        return res.status(500).json({ success: false, error: 'Failed To Create Floor Call' });
      }

      // Keep the dealer activity feed on first creation only. A logging outage
      // must not turn a committed floor request into a failed dispatch.
      if (typed) {
        try {
          const { error: logError } = await getSupabase().from('commander_activity_log').insert({
            venue_id: effectiveVenueId,
            table_number: parsedTable,
            event_type: 'floor_call',
            message: `Floor Call At Table ${parsedTable}: ${DEALER_REQUESTS[reason]}`,
            detail: call.description,
          });
          if (logError) throw logError;
        } catch (logError) {
          console.warn('[floor-call] Dealer activity log failed:', logError?.message);
        }
      }

      return res.status(200).json({
        success: true,
        data: { id: call.id, status: call.status, reason, table_number: parsedTable, description: call.description },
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

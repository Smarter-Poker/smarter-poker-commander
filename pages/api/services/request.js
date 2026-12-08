/**
 * Service Request API
 * POST /api/commander/services/request - Submit a service request
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { getUser, verifyStaffSession } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { checkMemoryRateLimit } from '../../../src/lib/commander/rateLimit';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('services/request');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: PLAYER (Bearer), STAFF (x-staff-session dealer tablet), OR verified TABLET kiosk
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    if (req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
      });
    }

    const body = req.body || {};
    const {
      venue_id,
      request_type,
      details,
      table_id,
      table_number,
      seat_number,
      player_name,
      source
    } = body;

    // Resolve caller: staff tablet, authenticated player, or verified table-tablet kiosk
    let staff = null;
    let user = null;
    try {
      const staffRes = await verifyStaffSession(req);
      if (!staffRes.error && staffRes.staff) staff = staffRes.staff;
    } catch { /* check user/tablet */ }

    if (!staff) {
      try {
        user = await getUser(req, res);
      } catch { /* check tablet */ }
    }

    const isTableTablet = !staff && !user && source === 'table_tablet' && !!venue_id && !!table_number;
    if (!staff && !user && !isTableTablet) {
      return res.status(401).json({
        success: false,
        error: { code: 'AUTH_REQUIRED', message: 'Authentication Required' }
      });
    }

    if (isTableTablet) {
      const fwd = req.headers['x-forwarded-for'];
      const ip = fwd ? fwd.split(',')[0].trim() : req.socket?.remoteAddress || '0';
      const rl = checkMemoryRateLimit(`tablet-service:${ip}:${venue_id}:${table_number}`, 6, 60000);
      if (!rl.allowed) {
        return res.status(429).json({
          success: false,
          error: { code: 'RATE_LIMITED', message: 'Too Many Service Requests. Please Wait A Moment.' }
        });
      }
      // Verify the table actually exists at this venue
      const { data: tableRow, error: tableErr } = await getSupabase()
        .from('commander_tables')
        .select('id')
        .eq('venue_id', venue_id)
        .eq('table_number', parseInt(table_number, 10))
        .maybeSingle();
      if (tableErr) {
        console.error('[services/request] table lookup error:', tableErr.message || tableErr);
        return res.status(500).json({
          success: false,
          error: { code: 'SERVER_ERROR', message: 'Failed To Verify Table' }
        });
      }
      if (!tableRow) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Table Not Found At This Venue' }
        });
      }
    }

    if (staff && venue_id !== undefined && venue_id !== null && venue_id !== '') {
      if (denyCrossVenue(res, staff, { venue_id }, 'Service Request')) return;
    }

    const effectiveVenueId = (staff && staff.venue_id) ? staff.venue_id : venue_id;

    try {
      if (!effectiveVenueId || !request_type) {
        return res.status(400).json({
          success: false,
          error: { code: 'MISSING_FIELDS', message: 'Venue ID And Request Type Are Required' }
        });
      }

      // Validate request type
      const validTypes = ['food', 'drink', 'chips', 'table_change', 'cashout', 'floor'];
      if (!validTypes.includes(request_type)) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_TYPE', message: 'Invalid Request Type' }
        });
      }

      // Check for existing pending request of same type for authenticated player
      if (user?.id) {
        const { data: existingRequest, error: existingErr } = await getSupabase()
          .from('commander_service_requests')
          .select('id')
          .eq('player_id', user.id)
          .eq('venue_id', effectiveVenueId)
          .eq('request_type', request_type)
          .in('status', ['pending', 'in_progress'])
          .maybeSingle();

        if (existingErr) {
          console.error('[services/request] existing request check error:', existingErr.message || existingErr);
          return res.status(500).json({
            success: false,
            error: { code: 'SERVER_ERROR', message: 'Failed To Check Existing Requests' }
          });
        }

        if (existingRequest) {
          return res.status(400).json({
            success: false,
            error: { code: 'DUPLICATE_REQUEST', message: 'You Already Have A Pending Request Of This Type' }
          });
        }
      }

      // Preserve UUID/string table_id verbatim (never parseInt a UUID!)
      const cleanTableId = typeof table_id === 'string' && table_id.trim()
        ? table_id.trim().slice(0, 128)
        : (typeof table_id === 'number' && Number.isInteger(table_id) ? String(table_id) : null);
      const parsedTableNumber = table_number !== undefined && table_number !== null && String(table_number).trim() !== ''
        ? parseInt(table_number, 10)
        : null;
      const parsedSeatNumber = seat_number !== undefined && seat_number !== null && String(seat_number).trim() !== ''
        ? parseInt(seat_number, 10)
        : null;

      // Create the service request
      const { data: request, error } = await getSupabase()
        .from('commander_service_requests')
        .insert({
          player_id: user?.id || null,
          venue_id: effectiveVenueId,
          request_type,
          details: {
            ...(details && typeof details === 'object' ? details : {}),
            table_id: cleanTableId,
            table_number: Number.isInteger(parsedTableNumber) && parsedTableNumber > 0 ? parsedTableNumber : null,
            seat_number: Number.isInteger(parsedSeatNumber) && parsedSeatNumber > 0 ? parsedSeatNumber : null,
            ...(player_name ? { player_name } : {}),
            ...(source ? { source } : staff ? { source: 'dealer_tablet' } : {})
          },
          status: 'pending'
        })
        .select()
        .maybeSingle();

      if (error) throw error;

      return res.status(201).json({
        success: true,
        data: {
          request: {
            ...request,
            table_number,
            seat_number
          }
        }
      });
    } catch (error) {
      console.warn('Create service request error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Create Service Request' }
      });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

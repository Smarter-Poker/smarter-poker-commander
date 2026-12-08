/**
 * Commander Services API - GET/POST /api/commander/services
 * List or create service requests
 * Reference: Phase 2 - Service Requests
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('services/index');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

const VALID_REQUEST_TYPES = ['food', 'drink', 'chips', 'table_change', 'cashout', 'floor', 'other'];

// Auth: STAFF_WRITE - requires manager or owner role
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    // 2026-08-20 audit fix: was guardWriteStaff, which returns `true` for GET
    // without verifying anything, and venue_id was optional on the GET - so
    // omitting it returned EVERY venue's open service requests (player ids,
    // seat/table, free-text notes) to an anonymous caller.
    const _authResult = await guardStaff(req, res);
    if (!_authResult) return;

    switch (req.method) {
      case 'GET':
        return handleGet(req, res, _authResult);
      case 'POST':
        return handlePost(req, res, _authResult);
      default:
        return res.status(405).json({
          success: false,
          error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
        });
    }

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

function scopedVenue(staff, venueId) {
  if (staff && staff !== true && staff.venue_id !== undefined && staff.venue_id !== null) {
    return staff.venue_id;
  }
  return venueId;
}

function venueMismatch(staff, venueId) {
  if (!staff || staff === true) return false;
  if (staff.venue_id === undefined || staff.venue_id === null) return false;
  if (!venueId) return false;
  return String(staff.venue_id) !== String(venueId);
}

async function handleGet(req, res, staff) {
  try {
    const { game_id, status, limit = 50 } = req.query;

    if (venueMismatch(staff, req.query.venue_id)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'You Are Not Staff At This Venue' }
      });
    }

    const venue_id = scopedVenue(staff, req.query.venue_id);
    if (!venue_id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'venue_id is required' }
      });
    }

    let query = getSupabase()
      .from('commander_service_requests')
      .select(`
        *,
        commander_games (
          id,
          game_type,
          stakes,
          commander_tables!commander_games_table_id_fkey (
            table_number,
            table_name
          )
        ),
        commander_seats (
          seat_number
        )
      `)
      .order('created_at', { ascending: false })
      .limit(Math.min(parseInt(limit) || 50, 500));

    if (venue_id) {
      query = query.eq('venue_id', venue_id);
    }

    if (game_id) {
      query = query.eq('game_id', game_id);
    }

    if (status) {
      // The floor dispatch panel asks for several statuses at once
      // (?status=pending,acknowledged,in_progress). Matched as one literal
      // string that returned nothing, so every dealer Food / Drink request
      // was invisible on Floor Calls (QA 2026-12-07).
      const statuses = String(status).split(',').map((v) => v.trim()).filter(Boolean);
      query = statuses.length > 1 ? query.in('status', statuses) : query.eq('status', statuses[0] || String(status));
    } else {
      // Default to pending/acknowledged/in_progress
      query = query.in('status', ['pending', 'acknowledged', 'in_progress']);
    }

    const { data, error } = await query;

    if (error) {
      console.warn('Commander services query error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Fetch Service Requests' }
      });
    }

    return res.status(200).json({
      success: true,
      data: { requests: data || [] }
    });
  } catch (error) {
    console.warn('Commander services GET error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}

async function handlePost(req, res, staff) {
  try {
    const {
      venue_id,
      game_id,
      seat_id,
      player_id,
      request_type,
      details = {},
      notes,
      priority = 0
    } = req.body || {};

    if (!venue_id || !request_type) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'venue_id and request_type are required' }
      });
    }

    if (!VALID_REQUEST_TYPES.includes(request_type)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: `Invalid request_type. Must Be: ${VALID_REQUEST_TYPES.join(', ')}` }
      });
    }

    // 2026-08-20 audit fix: venue_id came off the body unchecked.
    if (venueMismatch(staff, venue_id)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'You Are Not Staff At This Venue' }
      });
    }

    const { data: request, error } = await getSupabase()
      .from('commander_service_requests')
      .insert({
        venue_id,
        game_id: game_id || null,
        seat_id: seat_id || null,
        player_id: player_id || null,
        request_type,
        status: 'pending',
        details,
        notes,
        priority
      })
      .select()
      .maybeSingle();

    if (error) {
      console.warn('Commander service create error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Create Service Request' }
      });
    }

    return res.status(201).json({
      success: true,
      data: { request }
    });
  } catch (error) {
      try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Commander services POST error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}

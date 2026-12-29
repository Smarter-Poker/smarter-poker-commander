/**
 * Player Service Requests API
 * GET /api/commander/services/my - Get player's own service requests
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { normalizeServiceRequestRecord } from '@smarter-poker/commander-shared/lib/commander/playerApiContracts';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('services/my');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
      });
    }

    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return res.status(401).json({
        success: false,
        error: { code: 'AUTH_REQUIRED', message: 'Authentication Required' }
      });
    }

    const token = authHeader.replace('Bearer ', '');
    const { data: authData, error: authError } = await getSupabase().auth.getUser(token);
    const user = authData?.user;

    if (authError || !user) {
      return res.status(401).json({
        success: false,
        error: { code: 'INVALID_TOKEN', message: 'Invalid Or Expired Token' }
      });
    }

    try {
      const { status, venue_id } = req.query;
      const rawVenueId = Array.isArray(venue_id) ? venue_id[0] : venue_id;
      let parsedVenueId = null;
      if (rawVenueId !== undefined && rawVenueId !== null && String(rawVenueId).trim() !== '') {
        const cleanVenueStr = String(rawVenueId).trim();
        if (!/^\d+$/.test(cleanVenueStr) || Number(cleanVenueStr) <= 0) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Valid Positive Integer venue_id Required' }
          });
        }
        parsedVenueId = Number(cleanVenueStr);
      }
      // 2026-12-10 route audit (CMD-F): the page size came from the request
      // with no ceiling.
      const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
      const offset = Math.min(100000, Math.max(0, parseInt(req.query.offset, 10) || 0));

      let query = getSupabase()
        .from('commander_service_requests')
        .select(`
          *,
          poker_venues:venue_id (id, name),
          commander_staff:assigned_to (id, display_name)
        `, { count: 'exact' })
        .eq('player_id', user.id)
        .order('created_at', { ascending: false })
        .range(offset, offset + limit - 1);

      if (parsedVenueId !== null) {
        query = query.eq('venue_id', parsedVenueId);
      }

      if (status) {
        query = query.eq('status', status);
      }

      const { data: requests, error, count } = await query;

      if (error) throw error;

      const safeRequests = (requests || []).map((row) => {
        if (!row || typeof row !== 'object') return row;
        const { notes: _staffNotes, ...rest } = row;
        return rest;
      });

      return res.status(200).json({
        success: true,
        data: {
          requests: safeRequests
            .map((row) => {
              const norm = normalizeServiceRequestRecord(row);
              if (!norm) return null;
              const { notes: _omitNotes, ...cleanNorm } = norm;
              return {
                ...cleanNorm,
                venue_name: cleanNorm.venue_name || row?.poker_venues?.name || null,
              };
            })
            .filter(Boolean),
          total: count,
          limit,
          offset
        }
      });
    } catch (error) {
      console.warn('Get my services error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Fetch Service Requests' }
      });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

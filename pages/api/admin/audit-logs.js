/**
 * Admin Audit Logs API
 * GET /api/commander/admin/audit-logs
 *
 * Wave 5E hardening:
 *  - Strict tenant scoping (requested venue_id must belong to caller's authorized
 *    venues; supports venue_id=all scoped strictly to caller's authorized venues).
 *  - Wires ALL 4 AuditLogViewer filters: category, search, dateFrom, dateTo
 *    (using venue-safe businessDayRange + isDateKey).
 *  - Returns has_more for pagination.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { resolveAdminScope, isVenueAllowedInScope } from '../../../src/lib/commander/adminAuth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { isDateKey, businessDayRange, DEFAULT_TIME_ZONE } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('admin/audit-logs');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function sanitizeSearchTerm(raw) {
  return String(raw || '')
    .trim()
    .slice(0, 80)
    .replace(/[%_,()]/g, '');
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const supabase = getSupabase();
    const scope = await resolveAdminScope(req, res, supabase);
    if (!scope.ok) {
      return res.status(scope.status || 401).json({ success: false, error: scope.error });
    }
    const { isSuperAdmin: isPlatformAdmin, allowedVenueIds: authorizedVenueIds } = scope;

    const {
      venue_id,
      page = '1',
      limit = '50',
      action,
      staff_id,
      category,
      search,
      dateFrom,
      dateTo,
    } = req.query;

    const pageNum = Math.max(1, parseInt(String(page), 10) || 1);
    const limitNum = Math.max(1, Math.min(200, parseInt(String(limit), 10) || 50));
    const wantsAllVenues = !venue_id || venue_id === 'all';

    if (!wantsAllVenues && !isVenueAllowedInScope(scope, venue_id)) {
      return res.status(403).json({ success: false, error: 'Not Authorized For This Venue' });
    }

    if (wantsAllVenues && !isPlatformAdmin && authorizedVenueIds.length === 0) {
      return res.status(200).json({
        success: true,
        data: { logs: [], total: 0, page: pageNum, limit: limitNum, has_more: false },
      });
    }

    const { timeZone: tz, rolloverHour } = !wantsAllVenues
      ? await fetchVenueBusinessContext(supabase, venue_id)
      : { timeZone: DEFAULT_TIME_ZONE, rolloverHour: 0 };

    let query = supabase
      .from('commander_audit_logs')
      .select('*', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range((pageNum - 1) * limitNum, pageNum * limitNum - 1);

    if (!wantsAllVenues) {
      query = query.eq('venue_id', venue_id);
    } else if (!isPlatformAdmin) {
      query = query.in('venue_id', authorizedVenueIds);
    }

    if (action) query = query.eq('action', String(action));
    if (staff_id) query = query.eq('staff_id', String(staff_id));
    if (category) query = query.eq('action_category', String(category));

    // Filter only real text columns on commander_audit_logs (actor_name/target_name do not exist -> 42703)
    const cleanSearch = sanitizeSearchTerm(search);
    if (cleanSearch) {
      query = query.or(
        `action.ilike.%${cleanSearch}%,action_category.ilike.%${cleanSearch}%,target_type.ilike.%${cleanSearch}%,actor_type.ilike.%${cleanSearch}%`
      );
    }

    if (dateFrom && isDateKey(String(dateFrom))) {
      const { start } = businessDayRange(String(dateFrom), tz, rolloverHour);
      query = query.gte('created_at', start);
    }
    if (dateTo && isDateKey(String(dateTo))) {
      const { end } = businessDayRange(String(dateTo), tz, rolloverHour);
      query = query.lte('created_at', end);
    }

    const { data, error, count } = await query;
    if (error) {
      return res.status(500).json({ success: false, error: 'Failed To Load Audit Logs' });
    }

    const rows = data || [];
    const total = Number(count ?? rows.length);
    const has_more = pageNum * limitNum < total;

    return res.status(200).json({
      success: true,
      data: {
        logs: rows,
        total,
        page: pageNum,
        limit: limitNum,
        has_more,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error]', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}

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
import { guardManager, getUser } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { isDateKey, businessDayRange, DEFAULT_TIME_ZONE } from '../../../src/lib/commander/businessDate';
import { fetchVenueTimeZone } from '../../../src/lib/commander/venueTimeZone';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function parseAllowlist(raw) {
  return new Set(
    String(raw || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

async function resolveAdminScope(supabase, req, res, staff) {
  const user = await getUser(req, res).catch(() => null);
  const emailAllowlist = parseAllowlist(
    process.env.COMMANDER_PLATFORM_ADMIN_EMAILS || process.env.PLATFORM_ADMIN_EMAILS
  );
  const idAllowlist = parseAllowlist(
    process.env.COMMANDER_PLATFORM_ADMIN_IDS || process.env.PLATFORM_ADMIN_IDS
  );
  const userId = user?.id || staff.user_id || staff.linked_user_id || null;
  const appMeta = user?.app_metadata || {};

  let isPlatformAdmin = Boolean(
    staff.role === 'admin' ||
      (user?.email && emailAllowlist.has(user.email.toLowerCase())) ||
      (userId && idAllowlist.has(String(userId).toLowerCase())) ||
      appMeta.role === 'super_admin' ||
      appMeta.is_platform_admin === true ||
      appMeta.platform_admin === true
  );

  if (!isPlatformAdmin && userId) {
    const { data: adminRow } = await supabase
      .from('commander_staff')
      .select('id')
      .or(`user_id.eq.${userId},linked_user_id.eq.${userId}`)
      .eq('role', 'admin')
      .eq('is_active', true)
      .limit(1)
      .maybeSingle();
    if (adminRow) isPlatformAdmin = true;
  }

  if (isPlatformAdmin) {
    return { isPlatformAdmin: true, authorizedVenueIds: null };
  }

  const venueIds = new Set();
  if (staff.venue_id !== undefined && staff.venue_id !== null) {
    venueIds.add(String(staff.venue_id));
  }

  if (userId) {
    const [{ data: staffRows }, { data: subRows }] = await Promise.all([
      supabase
        .from('commander_staff')
        .select('venue_id')
        .or(`user_id.eq.${userId},linked_user_id.eq.${userId}`)
        .in('role', ['owner', 'manager', 'admin'])
        .eq('is_active', true),
      supabase
        .from('commander_subscriptions')
        .select('venue_id')
        .eq('owner_id', userId)
        .in('status', ['active', 'trialing']),
    ]);
    for (const r of staffRows || []) {
      if (r.venue_id !== null && r.venue_id !== undefined) venueIds.add(String(r.venue_id));
    }
    for (const r of subRows || []) {
      if (r.venue_id !== null && r.venue_id !== undefined) venueIds.add(String(r.venue_id));
    }
  }

  return { isPlatformAdmin: false, authorizedVenueIds: Array.from(venueIds) };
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

    const staff = await guardManager(req, res);
    if (!staff) return;

    if (req.method !== 'GET') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const supabase = getSupabase();
    const { isPlatformAdmin, authorizedVenueIds } = await resolveAdminScope(supabase, req, res, staff);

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

    if (!wantsAllVenues && !isPlatformAdmin) {
      if (!authorizedVenueIds.includes(String(venue_id))) {
        return res.status(403).json({ success: false, error: 'Not Authorized For This Venue' });
      }
    }

    if (wantsAllVenues && !isPlatformAdmin && authorizedVenueIds.length === 0) {
      return res.status(200).json({
        success: true,
        data: { logs: [], total: 0, page: pageNum, limit: limitNum, has_more: false },
      });
    }

    const tz = !wantsAllVenues
      ? await fetchVenueTimeZone(supabase, venue_id)
      : DEFAULT_TIME_ZONE;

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

    const cleanSearch = sanitizeSearchTerm(search);
    if (cleanSearch) {
      query = query.or(
        `action.ilike.%${cleanSearch}%,target_type.ilike.%${cleanSearch}%,actor_name.ilike.%${cleanSearch}%`
      );
    }

    if (dateFrom && isDateKey(String(dateFrom))) {
      const { start } = businessDayRange(String(dateFrom), tz);
      query = query.gte('created_at', start);
    }
    if (dateTo && isDateKey(String(dateTo))) {
      const { end } = businessDayRange(String(dateTo), tz);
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

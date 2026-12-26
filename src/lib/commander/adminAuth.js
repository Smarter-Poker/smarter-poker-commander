/**
 * Canonical Platform Admin & Multi-Venue Admin Auth Helper
 *
 * Single source of truth for `/api/admin/*` authorization and tenant scoping
 * (replaces 8 copy-pasted inline implementations across pages/api/admin/**).
 *
 * Exports:
 *  - parseAllowlist(raw)
 *  - isPlatformSuperAdmin(user, staff)
 *  - hasActiveDbPlatformAdminRole(supabase, userId)
 *  - resolveAdminScope(req, res, supabase, options)
 *      -> { ok, isSuperAdmin, allowedVenueIds, staff, user, status, error }
 *  - isVenueAllowedInScope(scope, venueId)
 */
import { verifyManagerSession, getUser } from './auth';
import { verifyPinSession, readSessionCookieFromHeader } from '../auth/pinSession';

export function parseAllowlist(raw) {
  return new Set(
    String(raw || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

/**
 * Pure check for Platform Super-Admin privileges based on explicit env
 * allowlists, Supabase app_metadata, or a verified `staff.role === 'admin'`.
 */
export function isPlatformSuperAdmin(user, staff = null) {
  if (staff && staff.role === 'admin') {
    return true;
  }

  const emailAllowlist = parseAllowlist(
    process.env.COMMANDER_PLATFORM_ADMIN_EMAILS || process.env.PLATFORM_ADMIN_EMAILS
  );
  const idAllowlist = parseAllowlist(
    process.env.COMMANDER_PLATFORM_ADMIN_IDS || process.env.PLATFORM_ADMIN_IDS
  );

  const userId = user?.id || staff?.user_id || staff?.linked_user_id || null;
  if (user?.email && emailAllowlist.has(String(user.email).toLowerCase())) {
    return true;
  }
  if (userId && idAllowlist.has(String(userId).toLowerCase())) {
    return true;
  }

  const appMeta = user?.app_metadata || {};
  if (
    appMeta.role === 'super_admin' ||
    appMeta.is_platform_admin === true ||
    appMeta.platform_admin === true
  ) {
    return true;
  }

  return false;
}

/**
 * Query active DB `commander_staff` rows for `role = 'admin'` matching either
 * `user_id` or `linked_user_id` using two parameterized queries (zero raw
 * PostgREST `.or()` template interpolation).
 */
export async function hasActiveDbPlatformAdminRole(supabase, userId) {
  if (!supabase || !userId) return false;
  const uid = String(userId);
  const [byUser, byLinked] = await Promise.all([
    supabase
      .from('commander_staff')
      .select('id')
      .eq('user_id', uid)
      .eq('role', 'admin')
      .eq('is_active', true)
      .limit(1)
      .maybeSingle(),
    supabase
      .from('commander_staff')
      .select('id')
      .eq('linked_user_id', uid)
      .eq('role', 'admin')
      .eq('is_active', true)
      .limit(1)
      .maybeSingle(),
  ]);

  if (byUser.error) {
    console.warn('[adminAuth] user_id admin lookup error:', byUser.error.message);
  }
  if (byLinked.error) {
    console.warn('[adminAuth] linked_user_id admin lookup error:', byLinked.error.message);
  }

  return Boolean(byUser.data || byLinked.data);
}

/**
 * Resolve full admin scope for any `/api/admin/*` route.
 *
 * Returns:
 *   {
 *     ok: boolean,
 *     isSuperAdmin: boolean,
 *     allowedVenueIds: string[] | null,   // null when isSuperAdmin === true
 *     roleByVenue: Record<string, string>,
 *     staff: object | null,
 *     user: object | null,
 *     status: number,
 *     error: { code: string, message: string } | null
 *   }
 */
export async function resolveAdminScope(req, res, supabase, options = {}) {
  if (res && typeof res.setHeader === 'function' && !res.headersSent) {
    res.setHeader('Cache-Control', 'private, no-store');
  }

  let staff = options.staff || null;
  if (!staff) {
    const verified = await verifyManagerSession(req);
    if (verified.error) {
      return {
        ok: false,
        isSuperAdmin: false,
        allowedVenueIds: [],
        roleByVenue: {},
        staff: null,
        user: null,
        status: verified.error.status || 401,
        error: verified.error,
      };
    }
    staff = verified.staff;
  }

  const user = options.user !== undefined ? options.user : await getUser(req, res).catch(() => null);
  const userId = user?.id || staff.user_id || staff.linked_user_id || null;

  // H-01: When an HttpOnly `commander_admin_session` PIN cookie is present on the
  // request, verify its signature/TTL AND bind `pinSession.userId` to the active
  // caller `userId`. Prevents a second manager/operator on a shared browser from
  // inheriting a prior owner's 30-minute Admin PIN unlock cookie.
  const pinCookieRaw = readSessionCookieFromHeader(req?.headers?.cookie || '');
  if (pinCookieRaw) {
    const pinSession = await verifyPinSession(pinCookieRaw).catch(() => null);
    if (!pinSession || !userId || String(pinSession.userId) !== String(userId)) {
      return {
        ok: false,
        isSuperAdmin: false,
        allowedVenueIds: [],
        roleByVenue: {},
        staff: null,
        user: null,
        status: 403,
        error: {
          code: 'ADMIN_PIN_USER_MISMATCH',
          message: 'Admin PIN Session Belongs To Another Operator - Please Re-Verify Your Admin PIN',
        },
      };
    }
  }

  let superAdmin = isPlatformSuperAdmin(user, staff);
  if (!superAdmin && userId && supabase) {
    superAdmin = await hasActiveDbPlatformAdminRole(supabase, userId);
  }

  if (superAdmin) {
    return {
      ok: true,
      isSuperAdmin: true,
      allowedVenueIds: null,
      roleByVenue: {},
      staff,
      user,
      status: 200,
      error: null,
    };
  }

  const venueIds = new Set();
  const roleByVenue = {};
  if (staff.venue_id !== undefined && staff.venue_id !== null && staff.venue_id !== '') {
    const vid = String(staff.venue_id);
    venueIds.add(vid);
    roleByVenue[vid] = staff.role || 'manager';
  }

  if (userId && supabase) {
    const uid = String(userId);
    const [staffByUser, staffByLinked, subRowsRes] = await Promise.all([
      supabase
        .from('commander_staff')
        .select('venue_id, role')
        .eq('user_id', uid)
        .in('role', ['owner', 'manager', 'admin'])
        .eq('is_active', true),
      supabase
        .from('commander_staff')
        .select('venue_id, role')
        .eq('linked_user_id', uid)
        .in('role', ['owner', 'manager', 'admin'])
        .eq('is_active', true),
      supabase
        .from('commander_subscriptions')
        .select('venue_id')
        .eq('owner_id', uid)
        .in('status', ['active', 'trialing']),
    ]);

    if (staffByUser.error || staffByLinked.error || subRowsRes.error) {
      console.warn(
        '[adminAuth] scope lookup error:',
        staffByUser.error?.message || staffByLinked.error?.message || subRowsRes.error?.message
      );
      return {
        ok: false,
        isSuperAdmin: false,
        allowedVenueIds: [],
        roleByVenue: {},
        staff,
        user,
        status: 500,
        error: { code: 'SERVER_ERROR', message: 'Failed To Resolve Admin Permissions' },
      };
    }

    const staffRows = [...(staffByUser.data || []), ...(staffByLinked.data || [])];
    for (const row of staffRows) {
      if (row.venue_id !== null && row.venue_id !== undefined && row.venue_id !== '') {
        const vid = String(row.venue_id);
        venueIds.add(vid);
        if (!roleByVenue[vid] || row.role === 'owner' || row.role === 'admin') {
          roleByVenue[vid] = row.role;
        }
      }
    }

    for (const row of subRowsRes.data || []) {
      if (row.venue_id !== null && row.venue_id !== undefined && row.venue_id !== '') {
        const vid = String(row.venue_id);
        venueIds.add(vid);
        roleByVenue[vid] = 'owner';
      }
    }
  }

  return {
    ok: true,
    isSuperAdmin: false,
    allowedVenueIds: Array.from(venueIds),
    roleByVenue,
    staff,
    user,
    status: 200,
    error: null,
  };
}

/**
 * Convenience check: does the resolved admin scope permit access to `venueId`?
 */
export function isVenueAllowedInScope(scope, venueId) {
  if (!scope || !scope.ok) return false;
  if (scope.isSuperAdmin) return true;
  if (venueId === undefined || venueId === null || venueId === '') return false;
  return Array.isArray(scope.allowedVenueIds) && scope.allowedVenueIds.includes(String(venueId));
}

export default {
  parseAllowlist,
  isPlatformSuperAdmin,
  hasActiveDbPlatformAdminRole,
  resolveAdminScope,
  isVenueAllowedInScope,
};

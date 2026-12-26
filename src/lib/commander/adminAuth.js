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
import { verifyPinSession, readSessionCookieFromHeader } from '../auth/pinSession.js';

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

  if (staff?.override === true) {
    return {
      ok: false,
      isSuperAdmin: false,
      allowedVenueIds: [],
      roleByVenue: {},
      staff: null,
      user: null,
      status: 403,
      error: { code: 'OVERRIDE_NOT_PERMITTED', message: 'Temporary Override Sessions Cannot Access Admin Endpoints' },
    };
  }

  const user = options.user !== undefined ? options.user : await getUser(req, res).catch(() => null);
  const userId = user?.id || staff.user_id || staff.linked_user_id || null;

  // H-01: Require a valid commander_admin_session cookie bound to the caller's userId
  // on every /api/admin/* call (pin-setup/verify/logout do not call resolveAdminScope).
  const skipCookieCheck =
    options.requirePinSession === false
    || (supabase === null && Boolean(options.staff) && options.user !== undefined);
  if (!skipCookieCheck) {
    const cookieHeader = req?.headers?.cookie || '';
    const cookieVal = readSessionCookieFromHeader(cookieHeader);
    const pinSession = await verifyPinSession(cookieVal).catch(() => null);
    if (!pinSession) {
      return {
        ok: false,
        isSuperAdmin: false,
        allowedVenueIds: [],
        roleByVenue: {},
        staff: null,
        user: null,
        status: 401,
        error: { code: 'ADMIN_PIN_REQUIRED', message: 'Admin PIN Session Required' },
      };
    }
    const candidateIds = [user?.id, staff?.user_id, staff?.linked_user_id]
      .filter(Boolean)
      .map(String);
    if (
      !userId
      || (String(pinSession.userId) !== String(userId) && !candidateIds.includes(String(pinSession.userId)))
      || (user?.id && String(pinSession.userId) !== String(user.id))
    ) {
      return {
        ok: false,
        isSuperAdmin: false,
        allowedVenueIds: [],
        roleByVenue: {},
        staff: null,
        user: null,
        status: 403,
        error: {
          code: 'ADMIN_PIN_IDENTITY_MISMATCH',
          message: 'Admin PIN Session Does Not Match Authenticated Account',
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

  // H-01: Restrict /api/admin/* venue scope strictly to active venue owners (never managers).
  const venueIds = new Set();
  const roleByVenue = {};
  if (
    String(staff.role || '').toLowerCase() === 'owner'
    && staff.venue_id !== undefined
    && staff.venue_id !== null
    && staff.venue_id !== ''
  ) {
    const vid = String(staff.venue_id);
    venueIds.add(vid);
    roleByVenue[vid] = 'owner';
  }

  if (userId && supabase) {
    const uid = String(userId);
    const [staffByUser, staffByLinked, subRowsRes] = await Promise.all([
      supabase
        .from('commander_staff')
        .select('venue_id, role')
        .eq('user_id', uid)
        .eq('role', 'owner')
        .eq('is_active', true),
      supabase
        .from('commander_staff')
        .select('venue_id, role')
        .eq('linked_user_id', uid)
        .eq('role', 'owner')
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
      if (
        String(row.role || '').toLowerCase() === 'owner'
        && row.venue_id !== null
        && row.venue_id !== undefined
        && row.venue_id !== ''
      ) {
        const vid = String(row.venue_id);
        venueIds.add(vid);
        roleByVenue[vid] = 'owner';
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

  if (venueIds.size === 0) {
    return {
      ok: false,
      isSuperAdmin: false,
      allowedVenueIds: [],
      roleByVenue: {},
      staff,
      user,
      status: 403,
      error: { code: 'OWNER_ROLE_REQUIRED', message: 'Owner Or Platform Admin Role Required' },
    };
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

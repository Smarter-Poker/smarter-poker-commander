/**
 * Granular Floor Permissions (Wave 2 — Lane 3)
 *
 * Pure, zero-import helper usable on both client and server.
 * Defines explicit operational and manager-level floor actions, sensible role
 * defaults (separating brush from floor/dualrate while never locking out
 * owner/manager/admin), and venue override sanitization for
 * `desk_customization.floor_role_permissions`.
 */

export const FLOOR_PERMISSION_KEYS = Object.freeze([
  'claim_service_calls',
  'claim_urgent_calls',
  'seat_waitlist',
  'open_games',
  'advance_rotation',
  'swap_dealers',
  'undo_push',
  'manage_must_move',
  'manage_table_changes',
  'manage_maintenance',
  'force_close_table',
  'revoke_tablets',
  'edit_floor_layout',
  'edit_rewards_rules',
]);

export const FLOOR_PERMISSION_LABELS = Object.freeze({
  claim_service_calls: 'Claim Service Calls',
  claim_urgent_calls: 'Claim Urgent Calls',
  seat_waitlist: 'Seat Waitlist Players',
  open_games: 'Open Games',
  advance_rotation: 'Advance Dealer Rotation',
  swap_dealers: 'Swap Dealers',
  undo_push: 'Undo Dealer Push',
  manage_must_move: 'Manage Must-Move Transfers',
  manage_table_changes: 'Manage Table Changes',
  manage_maintenance: 'Manage Table Maintenance',
  force_close_table: 'Force Close Table',
  revoke_tablets: 'Revoke Table Tablets',
  edit_floor_layout: 'Edit Floor Layout',
  edit_rewards_rules: 'Edit Rewards Rules',
});

export const FLOOR_MANAGER_ROLES = Object.freeze(['owner', 'manager', 'admin']);
export const FLOOR_CONFIGURABLE_ROLES = Object.freeze([
  'dualrate',
  'floor',
  'brush',
  'dealer',
  'cashier',
  'security',
]);

const FLOOR_PERMISSION_KEY_SET = new Set(FLOOR_PERMISSION_KEYS);
const MANAGER_ROLE_SET = new Set(FLOOR_MANAGER_ROLES);
const CONFIGURABLE_ROLE_SET = new Set(FLOOR_CONFIGURABLE_ROLES);

function buildPermissionMap(grantedKeys) {
  const granted = new Set(grantedKeys || []);
  const map = {};
  for (const key of FLOOR_PERMISSION_KEYS) {
    map[key] = granted.has(key);
  }
  return Object.freeze(map);
}

const ALL_TRUE = buildPermissionMap(FLOOR_PERMISSION_KEYS);
const ALL_FALSE = buildPermissionMap([]);

// Operational floor permissions granted by default to floor and dualrate.
// Backwards-compatible floor controls (force_close_table, revoke_tablets,
// edit_floor_layout) stay true by default and can be tightened per venue via
// `desk_customization.floor_role_permissions`; edit_rewards_rules stays
// manager-only by default.
const FLOOR_AND_DUALRATE_DEFAULTS = buildPermissionMap([
  'claim_service_calls',
  'claim_urgent_calls',
  'seat_waitlist',
  'open_games',
  'advance_rotation',
  'swap_dealers',
  'undo_push',
  'manage_must_move',
  'manage_table_changes',
  'manage_maintenance',
  'force_close_table',
  'revoke_tablets',
  'edit_floor_layout',
]);

// Brush is explicitly separated as runner / waitlist / service-call support.
const BRUSH_DEFAULTS = buildPermissionMap([
  'claim_service_calls',
  'seat_waitlist',
  'manage_table_changes',
]);

export const DEFAULT_FLOOR_PERMISSIONS = Object.freeze({
  owner: ALL_TRUE,
  manager: ALL_TRUE,
  admin: ALL_TRUE,
  dualrate: FLOOR_AND_DUALRATE_DEFAULTS,
  floor: FLOOR_AND_DUALRATE_DEFAULTS,
  brush: BRUSH_DEFAULTS,
  dealer: ALL_FALSE,
  cashier: ALL_FALSE,
  security: ALL_FALSE,
});

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeRole(role) {
  return String(role || '').trim().toLowerCase();
}

function unwrapVenueOverrides(input) {
  if (!isPlainObject(input)) return null;
  if (isPlainObject(input.floor_role_permissions)) {
    return input.floor_role_permissions;
  }
  if (isPlainObject(input.tc_config) && isPlainObject(input.tc_config.floor_role_permissions)) {
    return input.tc_config.floor_role_permissions;
  }
  if (isPlainObject(input.desk_customization)) {
    if (isPlainObject(input.desk_customization.floor_role_permissions)) {
      return input.desk_customization.floor_role_permissions;
    }
    if (
      isPlainObject(input.desk_customization.tc_config)
      && isPlainObject(input.desk_customization.tc_config.floor_role_permissions)
    ) {
      return input.desk_customization.tc_config.floor_role_permissions;
    }
  }
  return input;
}

/**
 * Sanitize untrusted venue floor role permission overrides before saving or
 * applying them. Drops unknown roles, locked manager roles (owner/manager/admin
 * can never be locked out), unknown permission keys, and non-boolean values.
 */
export function sanitizeFloorRoleOverrides(input) {
  const source = unwrapVenueOverrides(input);
  if (!isPlainObject(source)) return {};
  const clean = {};
  for (const [rawRole, rawMap] of Object.entries(source)) {
    const role = normalizeRole(rawRole);
    if (!CONFIGURABLE_ROLE_SET.has(role) || MANAGER_ROLE_SET.has(role)) continue;
    if (!isPlainObject(rawMap)) continue;
    const roleClean = {};
    let hasEntry = false;
    for (const [rawKey, rawVal] of Object.entries(rawMap)) {
      if (!FLOOR_PERMISSION_KEY_SET.has(rawKey)) continue;
      if (typeof rawVal !== 'boolean') continue;
      roleClean[rawKey] = rawVal;
      hasEntry = true;
    }
    if (hasEntry) {
      clean[role] = roleClean;
    }
  }
  return clean;
}

/**
 * Resolve the complete boolean floor-permission map for a role, applying:
 *   1. Role defaults (`DEFAULT_FLOOR_PERMISSIONS`)
 *   2. Venue role overrides (`desk_customization.floor_role_permissions`)
 *   3. Per-staff explicit overrides (`staff.permissions`)
 *
 * Owner, manager, and admin always retain all permissions and can never be
 * locked out by venue or per-staff overrides. Unknown roles fail closed.
 */
export function resolveFloorPermissions(role, venueOverrides = null, staffPermissions = null) {
  const normalizedRole = normalizeRole(role);
  if (MANAGER_ROLE_SET.has(normalizedRole)) {
    return { ...ALL_TRUE };
  }

  const base = DEFAULT_FLOOR_PERMISSIONS[normalizedRole] || ALL_FALSE;
  const resolved = { ...base };

  const sanitizedVenue = sanitizeFloorRoleOverrides(venueOverrides);
  const roleVenueOverrides = sanitizedVenue[normalizedRole];
  if (roleVenueOverrides) {
    for (const [key, val] of Object.entries(roleVenueOverrides)) {
      resolved[key] = val;
    }
  }

  if (isPlainObject(staffPermissions)) {
    if (staffPermissions.all === true) {
      for (const key of FLOOR_PERMISSION_KEYS) {
        resolved[key] = true;
      }
    }
    const nested = isPlainObject(staffPermissions.floor_permissions)
      ? staffPermissions.floor_permissions
      : null;
    for (const key of FLOOR_PERMISSION_KEYS) {
      if (nested && typeof nested[key] === 'boolean') {
        resolved[key] = nested[key];
      }
      if (typeof staffPermissions[key] === 'boolean') {
        resolved[key] = staffPermissions[key];
      }
    }
  }

  return resolved;
}

/**
 * Check whether a staff session object can perform a specific granular floor
 * action. Fails closed for missing staff, missing/unknown action, or unknown
 * role.
 */
export function canPerformFloorAction(staff, action, venueOverrides = null) {
  if (!staff || typeof staff !== 'object') return false;
  if (!FLOOR_PERMISSION_KEY_SET.has(action)) return false;
  const perms = resolveFloorPermissions(staff.role, venueOverrides, staff.permissions);
  return perms[action] === true;
}

/**
 * Server-side venue floor permission enforcement.
 * Managers, admins, and owners always pass without an extra database query.
 * For configurable roles (floor, dualrate, brush), loads the venue's
 * `desk_customization` overrides (or uses a prefetched copy) and fails closed
 * with 403 when the action is disallowed.
 */
export async function enforceVenueFloorPermission(
  supabase,
  res,
  staff,
  action,
  actionLabel = 'This Floor Action',
  prefetchedDeskCustomization = undefined
) {
  if (!staff || typeof staff !== 'object') {
    res.status(401).json({
      success: false,
      error: { code: 'UNAUTHORIZED', message: 'Staff Session Required' },
    });
    return false;
  }
  const normalizedRole = normalizeRole(staff.role);
  if (MANAGER_ROLE_SET.has(normalizedRole)) return true;

  let deskCustomization = prefetchedDeskCustomization;
  if (deskCustomization === undefined) {
    if (!supabase || !staff.venue_id) {
      res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Verify Floor Role Permissions' },
      });
      return false;
    }
    const { data: settingsRow, error: permErr } = await supabase
      .from('commander_venue_settings')
      .select('desk_customization')
      .eq('venue_id', staff.venue_id)
      .maybeSingle();
    if (permErr) {
      res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Verify Floor Role Permissions' },
      });
      return false;
    }
    deskCustomization = settingsRow?.desk_customization || null;
  }

  if (!canPerformFloorAction(staff, action, deskCustomization)) {
    res.status(403).json({
      success: false,
      error: { code: 'FORBIDDEN', message: `Your Role Is Not Permitted For ${actionLabel}` },
    });
    return false;
  }
  return true;
}

/**
 * Role checks for API routes that a signed-in staff member may reach but only
 * some roles may use.
 *
 * Found 2026-12-06 in the role-by-role review: the screens for reports,
 * analytics and the activity log were limited to owner and manager, but the
 * data routes behind them answered any staff session, so a dealer's tablet
 * session could read revenue reports by asking the route directly.
 */
import { DEFAULT_PERMISSIONS } from '@smarter-poker/commander-shared/lib/commander/roleAccess';

export const MANAGER_ROLES = ['owner', 'manager', 'admin'];
export const SUPERVISOR_ROLES = ['owner', 'manager', 'admin', 'dualrate', 'floor'];
// Owners & Supervisors ONLY: who may view raw ID numbers, view/delete ID photographs,
// approve ID exceptions, and filter missing-ID queues (explicitly excludes cashier,
// brush, dealer, and security).
export const ID_DOCUMENT_VIEW_ROLES = ['owner', 'manager', 'admin', 'gm', 'dualrate', 'floor'];
// Who may take or pay out cage money, and who may read cage records.
export const CASHIER_ROLES = ['owner', 'manager', 'admin', 'dualrate', 'cashier'];
export const CASHIER_VIEW_ROLES = ['owner', 'manager', 'admin', 'gm', 'dualrate', 'floor', 'cashier'];
// Who works the waitlist desk (brush included: the desk is a brush screen).
export const WAITLIST_ROLES = ['owner', 'manager', 'admin', 'dualrate', 'floor', 'brush'];
// Who may read incident reports (security files and reads them).
export const INCIDENT_ROLES = ['owner', 'manager', 'admin', 'dualrate', 'floor', 'security'];
// Who may read time-billing sessions (the cage bills time; members pages show it).
export const TIME_BILLING_VIEW_ROLES = ['owner', 'manager', 'admin', 'dualrate', 'floor', 'cashier'];
// Who may read the high-hand board (staff screens and the room TVs they run).
export const HIGH_HAND_VIEW_ROLES = ['owner', 'manager', 'admin', 'dualrate', 'floor', 'brush'];

/**
 * Pure role-to-route rule for the data routes above, so the server answers the
 * same roles the screens do (2026-12-07, wave-2 role review D-4).
 * @param {any} staff
 */
export function isManagerRole(staff) {
  return hasRole(staff, MANAGER_ROLES);
}

/**
 * @param {any} staff
 * @param {ReadonlyArray<string> | null | undefined} roles
 */
export function hasRole(staff, roles) {
  return (roles || []).includes(String(staff?.role || '').toLowerCase());
}

/**
 * Writes the 403 and returns true when the caller must stop.
 * @param {any} res
 * @param {any} staff
 * @param {ReadonlyArray<string> | null | undefined} roles
 * @param {string} [label]
 */
export function denyUnlessRole(res, staff, roles, label = 'This Action') {
  if (hasRole(staff, roles)) return false;
  res.status(403).json({
    success: false,
    error: { code: 'FORBIDDEN', message: `${label} Is Not Available For Your Role` },
  });
  return true;
}

/**
 * 2026-12-10 route audit. The staff page stores per-person permission
 * overrides over the role defaults (send_notifications, issue_comps, ...), and
 * the screens obey them, but several data routes answered any staff session.
 * `hasPermission` is the same rule the screens use (role default merged with
 * the row's overrides); `admin` reads as a manager, an explicit `all` grants
 * everything. Pure.
 * @param {any} staff
 * @param {string} key
 */
export function hasPermission(staff, key) {
  if (!staff || staff === true || !key) return false;
  const role = String(staff.role || '').toLowerCase();
  if (role === 'owner') return true;
  const defaults = DEFAULT_PERMISSIONS[role === 'admin' ? 'manager' : role] || {};
  const overrides = staff.permissions && typeof staff.permissions === 'object' && !Array.isArray(staff.permissions)
    ? staff.permissions
    : {};
  if (overrides.all === true) return true;
  if (Object.prototype.hasOwnProperty.call(overrides, key)) return overrides[key] === true;
  return defaults[key] === true;
}

/**
 * @param {any} res
 * @param {any} staff
 * @param {string} key
 * @param {string} [label]
 */
export function denyUnlessPermission(res, staff, key, label = 'This Action') {
  if (hasPermission(staff, key)) return false;
  res.status(403).json({
    success: false,
    error: { code: 'FORBIDDEN', message: `${label} Is Not Available For Your Role` },
  });
  return true;
}

/**
 * 2026-12-10 route audit (CMD-F). A route several screens send answers the
 * permission key of any one of them: the seat drawer sits on the Manage Games
 * pages and adds to the waitlist, the waitlist desk is a Manage Waitlist page.
 * @param {any} staff
 * @param {string[] | null | undefined} keys
 */
export function hasAnyPermission(staff, keys) {
  return (keys || []).some((key) => hasPermission(staff, key));
}

/**
 * @param {any} res
 * @param {any} staff
 * @param {string[]} keys
 * @param {string} [label]
 */
export function denyUnlessAnyPermission(res, staff, keys, label = 'This Action') {
  if (hasAnyPermission(staff, keys)) return false;
  res.status(403).json({
    success: false,
    error: { code: 'FORBIDDEN', message: `${label} Is Not Available For Your Role` },
  });
  return true;
}

// The waitlist writes and the screens that send them (CMD-F map, 2026-12-10).
// Desk only: Manage Waitlist. Also sent from a Manage Games page (the seat
// drawer on Tables and a table's screen, Open Game): either key.
export const WAITLIST_DESK_KEYS = ['manage_waitlist'];
export const WAITLIST_FLOOR_KEYS = ['manage_waitlist', 'manage_games'];

// The Displays page (pair a TV, choose what it shows) is open to these roles
// (ROLE_ROUTE_ACCESS '/commander/displays'), CMD-G 2026-12-10.
export const DISPLAY_ROLES = ['owner', 'manager', 'admin', 'dualrate', 'floor', 'brush'];

// Who sets a table's live house rules (CMD-G, 2026-12-10): the dealer and
// table tablets (dealer PIN, brush on the tablets page) and the floor.
export const TABLE_HOUSE_RULE_ROLES = ['owner', 'manager', 'admin', 'dualrate', 'floor', 'brush', 'dealer'];

// Print queue (CMD-F, 2026-12-10). The Print Station page is open to these
// roles; it reads the queue with its payloads and claims, voids and reprints.
export const PRINT_STATION_ROLES = ['owner', 'manager', 'admin', 'dualrate', 'floor', 'brush'];
// Receipts are queued from the Tournament Director pages; the cage reaches
// only TD Results, which queues payout receipts.
export const PRINT_QUEUE_ROLES = ['owner', 'manager', 'admin', 'dualrate', 'floor'];
/**
 * @param {any} staff
 * @param {string} jobType
 */
export function mayQueuePrintJob(staff, jobType) {
  if (hasRole(staff, PRINT_QUEUE_ROLES)) return true;
  // The cage's payout slips, and a rebuy receipt its own printer did not take.
  return ['payout', 'rebuy'].includes(jobType) && hasRole(staff, ['cashier']);
}

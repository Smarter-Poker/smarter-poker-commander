/**
 * Role checks for API routes that a signed-in staff member may reach but only
 * some roles may use.
 *
 * Found 2026-12-06 in the role-by-role review: the screens for reports,
 * analytics and the activity log were limited to owner and manager, but the
 * data routes behind them answered any staff session, so a dealer's tablet
 * session could read revenue reports by asking the route directly.
 */
export const MANAGER_ROLES = ['owner', 'manager', 'admin'];
export const SUPERVISOR_ROLES = ['owner', 'manager', 'admin', 'dualrate', 'floor'];
// Who may take or pay out cage money, and who may read cage records.
export const CASHIER_ROLES = ['owner', 'manager', 'admin', 'dualrate', 'cashier'];
export const CASHIER_VIEW_ROLES = ['owner', 'manager', 'admin', 'dualrate', 'floor', 'cashier'];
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
 */
export function isManagerRole(staff) {
  return hasRole(staff, MANAGER_ROLES);
}

export function hasRole(staff, roles) {
  return (roles || []).includes(String(staff?.role || '').toLowerCase());
}

/** Writes the 403 and returns true when the caller must stop. */
export function denyUnlessRole(res, staff, roles, label = 'This Action') {
  if (hasRole(staff, roles)) return false;
  res.status(403).json({
    success: false,
    error: { code: 'FORBIDDEN', message: `${label} Is Not Available For Your Role` },
  });
  return true;
}

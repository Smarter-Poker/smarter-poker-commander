import { canRoleAccessRoute } from './roleAccess';
/**
 * Who may run a tournament (2026-12-07 QA sweep, tester B).
 *
 * The screens are limited to these roles by roleAccess, but the APIs behind
 * them accepted any signed staff session: a dealer or cashier session could
 * create an event, rewrite its buy-in and structure, and run its clock.
 * Registration, rebuys and add-ons stay open to the cage and the dealer
 * tablets through their own routes; this is only for directing the event.
 */
export const TOURNAMENT_DIRECTOR_ROLES = ['owner', 'manager', 'dualrate', 'floor'];

export function isTournamentDirector(staff) {
  return Boolean(staff && TOURNAMENT_DIRECTOR_ROLES.includes(String(staff.role || '').toLowerCase()));
}

export function denyNonDirector(res, staff) {
  if (isTournamentDirector(staff)) return false;
  res.status(403).json({
    success: false,
    error: { code: 'FORBIDDEN', message: 'Only Owners, Managers, Dual Rate And Floor Staff Can Direct Tournaments' }
  });
  return true;
}

// The dealer and floor tablets share move and chip-count handlers with Director.
export function denyTableStaff(res, staff) {
  if (staff?.role && canRoleAccessRoute(staff.role, '/commander/table-tablets')) return false;
  res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Table Staff Access Required' } });
  return true;
}

/**
 * Dual custody for cage money, in one place (2026-12-10, lane CMD-C).
 *
 * The cashier screen asks for a manager or owner PIN before a void, a chip fill
 * or a table credit above the room's Dual Custody Threshold (Settings; 500
 * when unset). CMD-A made /api/cashier enforce that with a helper that was
 * private to that route, so every other route that voids cage money did not:
 * a floor or cashier session could void a tournament prize payment or a
 * buy-in of any size with no manager PIN. The rule now lives here and the
 * tournament routes call the same function the cashier route calls.
 *
 * The person judged is the person who approved: the PIN override session when
 * one is sent (X-Staff-Override header or override_staff_session in the body),
 * otherwise the session on the device.
 */
import * as commanderAuth from './auth';
import { hasRole, MANAGER_ROLES } from './roleGuard';

export const DEFAULT_DUAL_CUSTODY_THRESHOLD = 500;

/**
 * Who approved this request. Returns { staff, overrideUsed } or { error }.
 * An override that does not verify, or that belongs to another room, is an
 * error: it never falls back to the device session.
 */
export async function resolveApprovingStaff(req, terminalStaff) {
  const rawOverride = req?.headers?.['x-staff-override'] || req?.body?.override_staff_session;
  if (!rawOverride) return { staff: terminalStaff, overrideUsed: false };
  if (typeof commanderAuth.verifyStaffSession !== 'function') {
    return { error: { status: 403, message: 'Staff Override Verification Unavailable' } };
  }
  const serialized = typeof rawOverride === 'string' ? rawOverride : JSON.stringify(rawOverride);
  const verified = await commanderAuth.verifyStaffSession({ headers: { 'x-staff-session': serialized } });
  if (!verified?.staff) {
    return { error: { status: 403, message: 'Invalid Or Expired Staff Override Session' } };
  }
  if (terminalStaff && terminalStaff !== true
      && terminalStaff.venue_id !== undefined && terminalStaff.venue_id !== null
      && String(verified.staff.venue_id) !== String(terminalStaff.venue_id)) {
    return { error: { status: 403, message: 'Override Staff Is Not Authorized For This Venue' } };
  }
  return { staff: verified.staff, overrideUsed: true };
}

/**
 * Applies the room's Dual Custody Threshold to one amount. Returns true when
 * it has answered (refused); false to carry on. A threshold that cannot be
 * read is a refusal (503), never a pass.
 */
export async function refuseWithoutDualCustody(supabase, res, { venueId, amount, actorStaff, what }) {
  const { data: row, error } = await supabase
    .from('commander_venue_settings')
    .select('desk_customization')
    .eq('venue_id', venueId)
    .maybeSingle();
  if (error) {
    console.error('[dualCustody] threshold lookup error:', error.message || error);
    res.status(503).json({
      success: false,
      code: 'DUAL_CUSTODY_CHECK_UNAVAILABLE',
      error: 'Could Not Read The Dual Custody Threshold, Try Again',
    });
    return true;
  }
  const stored = Number(row?.desk_customization?.tc_config?.dual_custody_threshold);
  const threshold = Number.isFinite(stored) && stored >= 0 ? stored : DEFAULT_DUAL_CUSTODY_THRESHOLD;
  if (!((Number(amount) || 0) > threshold)) return false;
  if (hasRole(actorStaff, MANAGER_ROLES)) return false;
  res.status(403).json({
    success: false,
    code: 'MANAGER_APPROVAL_REQUIRED',
    error: `Manager Or Owner PIN Required For ${what} Over ${threshold}`,
  });
  return true;
}

/**
 * Who may change a staff member's permission overrides (2026-12-08, F3.9).
 *
 * `commander_staff.permissions` is a free-form object merged over the role's
 * defaults (getEffectivePermissions). PATCH /api/staff/[id] wrote whatever a
 * manager-level session sent, onto any non-owner row in the venue, the
 * caller's own row included, so a manager could switch on `manage_billing`
 * (or the catch-all `all`) for themself and manage-subscription.js honoured it.
 *
 * The staff page resends the whole permissions object on every edit, so the
 * rule is about what an edit GRANTS, not whether the field is present:
 *   - an owner may set anything;
 *   - nobody else may raise their own permissions or change their own role;
 *   - nobody else may grant a permission they do not hold themselves;
 *   - `manage_billing`, `all` and any key this file does not know are
 *     owner-only to grant.
 * A grant is an override that is on, is not already on for that row, and is
 * not already given by the row's (new) role. Pure; no I/O.
 */
import { DEFAULT_PERMISSIONS } from '@smarter-poker/commander-shared/lib/commander/roleAccess';

export const KNOWN_PERMISSIONS = Object.freeze(Object.keys(DEFAULT_PERMISSIONS.owner));
export const OWNER_ONLY_PERMISSIONS = Object.freeze(['manage_billing', 'all']);

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const refuse = (status, code, message) => ({ status, code, message });

/** True when `caller` (a verified staff session row) is the `target` row's own person. */
export function isSameStaffMember(caller, target) {
  if (!caller || !target) return false;
  if (caller.id && target.id && String(caller.id) === String(target.id)) return true;
  const mine = [caller.user_id, caller.linked_user_id].filter(Boolean).map(String);
  const theirs = [target.user_id, target.linked_user_id].filter(Boolean).map(String);
  return mine.some((id) => theirs.includes(id));
}

/**
 * @param {object} args
 * @param {object} args.caller          verified session staff row (role, permissions, id, user_id)
 * @param {object} args.target          stored row being edited (id, role, permissions, user_id, linked_user_id)
 * @param {string} [args.nextRole]      role in the request, if any
 * @param {*}      [args.nextPermissions] permissions in the request (undefined = not sent)
 * @returns {null | {status:number, code:string, message:string}}
 */
export function permissionChangeRefusal({ caller, target, nextRole, nextPermissions }) {
  if (nextPermissions !== undefined && nextPermissions !== null && !isPlainObject(nextPermissions)) {
    return refuse(400, 'VALIDATION_ERROR', 'Permissions Must Be An Object');
  }
  if (!caller || !caller.role) return refuse(403, 'FORBIDDEN', 'Staff Access Required');
  if (caller.role === 'owner') return null;

  const self = isSameStaffMember(caller, target);
  const role = nextRole !== undefined && nextRole !== null && nextRole !== '' ? nextRole : target.role;
  if (self && role !== target.role) {
    return refuse(403, 'FORBIDDEN', 'You Cannot Change Your Own Role');
  }
  if (!isPlainObject(nextPermissions)) return null;

  const stored = isPlainObject(target.permissions) ? target.permissions : {};
  const roleDefaults = DEFAULT_PERMISSIONS[role] || {};
  const callerHolds = { ...(DEFAULT_PERMISSIONS[caller.role] || {}), ...(isPlainObject(caller.permissions) ? caller.permissions : {}) };

  for (const [key, value] of Object.entries(nextPermissions)) {
    if (!value) continue;                       // switching something off is never a grant
    if (stored[key] || roleDefaults[key]) continue; // already on for this row
    if (self) {
      return refuse(403, 'FORBIDDEN', 'You Cannot Change Your Own Permissions');
    }
    if (OWNER_ONLY_PERMISSIONS.includes(key) || !KNOWN_PERMISSIONS.includes(key)) {
      return refuse(403, 'FORBIDDEN', 'Only An Owner Can Grant This Permission');
    }
    if (!callerHolds[key]) {
      return refuse(403, 'FORBIDDEN', 'You Cannot Grant A Permission You Do Not Have');
    }
  }
  return null;
}

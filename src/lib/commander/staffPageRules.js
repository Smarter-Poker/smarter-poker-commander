/**
 * The decisions the Staff page makes, kept out of the component so tests can
 * run them. Pure; no I/O. See docs/changelog/staff-page-hardening.md for the
 * incident behind each one.
 */
import { DEFAULT_PERMISSIONS } from './roleAccess';

const same = (a, b) => (a ?? null) === (b ?? null);

/** Do two override maps give a person of `role` the same permissions? */
function samePermissions(role, a, b) {
  const defaults = DEFAULT_PERMISSIONS[role] || {};
  const keys = new Set([...Object.keys(defaults), ...Object.keys(a || {}), ...Object.keys(b || {})]);
  return [...keys].every((k) => Boolean(a?.[k] ?? defaults[k]) === Boolean(b?.[k] ?? defaults[k]));
}

/**
 * Only what this person changed in the form. The form used to resend every
 * field it had loaded, so saving a phone number also wrote back an old role,
 * old permissions and an old Active Status over a change made at another desk.
 */
export function changedStaffFields(before, after) {
  const out = {};
  for (const key of Object.keys(after || {})) {
    if (key === 'permissions') continue;
    if (!same(before?.[key], after[key])) out[key] = after[key];
  }
  // The type is preselected in the form; it only means something with a number.
  if (['id_number', 'id_state', 'id_expiry'].some((k) => k in out) && after.id_type) out.id_type = after.id_type;
  if (after?.permissions && ('role' in out || !samePermissions(after.role, before?.permissions, after.permissions))) {
    out.permissions = after.permissions;
  }
  return out;
}

/** The staff row a scanned badge belongs to, or null. */
export function findStaffByBadge(code, staffList = []) {
  const norm = String(code || '').trim().toLowerCase();
  if (!norm) return null;
  const lower = (v) => String(v || '').toLowerCase();
  return staffList.find((s) => lower(s.qr_code) === norm || lower(s.id) === norm)
    || staffList.find((s) => lower(s.id).length >= 8 && norm.endsWith(lower(s.id).slice(0, 8)))
    || null;
}

/**
 * What a badge scan does: 'test' while Settings is open (its badge tester gets
 * the code), 'busy' while a form is open (a scan must never swap the person
 * under a half-filled form), 'open' a known badge, otherwise 'unknown'.
 */
export function staffScanAction({ code, staffList, settingsOpen, formOpen, canManage }) {
  if (formOpen) return { type: 'busy' };
  if (settingsOpen) return { type: 'test', code };
  const staff = findStaffByBadge(code, staffList);
  if (!staff) return { type: 'unknown' };
  return canManage ? { type: 'open', staff } : { type: 'find', staff };
}

/** Message for a finished Dealer Roster sync, from the API's own fields. */
export function dealerSyncMessage(data) {
  const synced = Number(data?.synced_count) || 0;
  const failed = Number(data?.failed_count) || 0;
  const people = (n) => `${n} Staff Account${n === 1 ? '' : 's'}`;
  if (failed > 0) {
    return { type: 'error', text: `Synced ${people(synced)}. ${people(failed)} Could Not Be Synced` };
  }
  return {
    type: 'success',
    text: synced > 0 ? `Synced ${people(synced)} To Dealer Roster` : 'Dealer Roster Already Up To Date',
  };
}

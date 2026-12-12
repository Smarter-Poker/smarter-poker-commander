/**
 * Which staff sessions receive a member's identity-document fields.
 *
 * 2026-12-10 route audit: the member list, member detail and card-scan routes
 * returned every column to any staff session of the room: date of birth, ID
 * type, number, state and expiry, and the home address. The check-in kiosk, a
 * player-facing screen, searches that list on whatever session it was opened
 * with (a brush session in most rooms), and dealer and security tablets could
 * ask the same routes. No screen those roles can open reads these fields, so
 * they are now sent only to the roles that work the Members and Cashier
 * screens. Everything else on the row is unchanged.
 */
import { hasRole, CASHIER_VIEW_ROLES } from './roleGuard';

export const MEMBER_ID_DOCUMENT_FIELDS = Object.freeze([
  'date_of_birth', 'id_type', 'id_number', 'id_state', 'id_expiry', 'address',
  'id_front_storage_path', 'id_back_storage_path', 'id_images_captured_at',
]);

export function maySeeMemberIdDocuments(staff) {
  return hasRole(staff, CASHIER_VIEW_ROLES);
}

/** The row as this staff session may see it. Never mutates the input. */
export function memberRowFor(staff, row) {
  if (!row || typeof row !== 'object' || maySeeMemberIdDocuments(staff)) return row;
  const out = { ...row };
  for (const field of MEMBER_ID_DOCUMENT_FIELDS) delete out[field];
  return out;
}

/**
 * 2026-12-10 route audit (CMD-G). GET /api/members/search is the member
 * lookup behind the command palette on every staff page, so it answers every
 * staff role. It sent each match's phone, email, comp and prepaid time
 * balances, card QR code and the reason for a self-exclusion to all of them.
 * The roles that work the Members and Cashier screens still get the whole
 * result; the others get the name, member number, tier, status and the
 * excluded / banned flags, which is what the palette and the floor need.
 */
export const MEMBER_SEARCH_CONTACT_FIELDS = Object.freeze([
  'phone', 'email', 'comp_balance', 'time_balance_minutes', 'qr_code', 'exclusion_reason', 'exclusion_expires_at',
]);

export function memberSearchRowFor(staff, row) {
  if (!row || typeof row !== 'object' || maySeeMemberIdDocuments(staff)) return row;
  const out = { ...row };
  for (const field of MEMBER_SEARCH_CONTACT_FIELDS) delete out[field];
  return out;
}

export default { MEMBER_ID_DOCUMENT_FIELDS, maySeeMemberIdDocuments, memberRowFor, MEMBER_SEARCH_CONTACT_FIELDS, memberSearchRowFor };

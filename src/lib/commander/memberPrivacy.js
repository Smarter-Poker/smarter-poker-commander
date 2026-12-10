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

export default { MEMBER_ID_DOCUMENT_FIELDS, maySeeMemberIdDocuments, memberRowFor };

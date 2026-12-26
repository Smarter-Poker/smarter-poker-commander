/**
 * Which staff sessions receive a member's identity-document fields.
 *
 * 2026-12-10 route audit: the member list, member detail and card-scan routes
 * returned every column to any staff session of the room: date of birth, ID
 * type, number, state and expiry, and the home address. Lower roles (brush,
 * dealer, security) never receive any identity-document fields.
 *
 * 2026-12-13 ID Security Suite: raw ID numbers and private ID/waiver Storage
 * object paths are further restricted to Owners & Supervisors ONLY
 * (`ID_DOCUMENT_VIEW_ROLES`). Cashiers (`CASHIER_VIEW_ROLES`) retain intake
 * capture rights (`mayCaptureMemberIdDocuments`) and receive only safe masked
 * status indicators (`id_number_masked`, `has_id_on_file`, `has_id_front`,
 * `has_id_back`) plus non-secret intake metadata (`id_images_captured_at`,
 * `id_type`, `id_state`, `id_expiry`, `date_of_birth`, `address`,
 * `waiver_signed_at`, `waiver_version`).
 */
import { hasRole, CASHIER_VIEW_ROLES, ID_DOCUMENT_VIEW_ROLES } from './roleGuard';

export const SUPERVISOR_ONLY_ID_FIELDS = Object.freeze([
  'id_number',
  'id_front_storage_path',
  'id_back_storage_path',
  'waiver_signature_storage_path',
]);

export const MEMBER_ID_DOCUMENT_FIELDS = Object.freeze([
  'date_of_birth',
  'id_type',
  'id_number',
  'id_state',
  'id_expiry',
  'address',
  'id_front_storage_path',
  'id_back_storage_path',
  'id_images_captured_at',
  'waiver_signature_storage_path',
  'waiver_signer_name',
  'id_exception_reason',
  'id_exception_approved_by',
  'id_exception_approved_at',
]);

/** Return '••••' + last 4 characters for length > 4, '••••' for non-empty <= 4, or null when empty. */
export function maskIdNumber(raw) {
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  if (trimmed.length <= 4) return '••••';
  return `••••${trimmed.slice(-4)}`;
}

/** Owners & Supervisors ONLY may read raw ID numbers and view/delete ID photographs. */
export function maySeeMemberIdDocuments(staff) {
  return hasRole(staff, ID_DOCUMENT_VIEW_ROLES);
}

/** Front-desk & cage roles (including cashiers) may capture IDs during onboarding/intake. */
export function mayCaptureMemberIdDocuments(staff) {
  return hasRole(staff, CASHIER_VIEW_ROLES);
}

export const LOWER_ROLE_STRIPPED_MEMBER_FIELDS = Object.freeze([
  'qr_code',
  'previous_qr_codes',
  'phone',
  'email',
  'date_of_birth',
  'address',
  'id_number',
  'id_number_masked',
  'comp_balance',
  'comp_lifetime_earned',
  'comp_lifetime_redeemed',
  'notes',
]);

/** The row as this staff session may see it. Never mutates the input. */
export function memberRowFor(staff, row) {
  if (!row || typeof row !== 'object') return row;

  const hasIdFront = Boolean(row.id_front_storage_path);
  const hasIdBack = Boolean(row.id_back_storage_path);
  const hasIdOnFile = Boolean(row.id_number || row.id_front_storage_path || row.id_back_storage_path);
  const hasWaiverSignature = Boolean(row.waiver_signature_storage_path);
  const maskedId = maskIdNumber(row.id_number);

  if (maySeeMemberIdDocuments(staff)) {
    return {
      ...row,
      has_id_front: hasIdFront,
      has_id_back: hasIdBack,
      has_id_on_file: hasIdOnFile,
      has_waiver_signature: hasWaiverSignature,
      id_number_masked: maskedId,
    };
  }

  if (mayCaptureMemberIdDocuments(staff)) {
    const out = { ...row };
    for (const field of SUPERVISOR_ONLY_ID_FIELDS) delete out[field];
    out.id_number_masked = maskedId;
    out.has_id_on_file = hasIdOnFile;
    out.has_id_front = hasIdFront;
    out.has_id_back = hasIdBack;
    out.has_waiver_signature = hasWaiverSignature;
    return out;
  }

  const out = { ...row };
  for (const field of MEMBER_ID_DOCUMENT_FIELDS) delete out[field];
  for (const field of LOWER_ROLE_STRIPPED_MEMBER_FIELDS) delete out[field];
  return out;
}

/**
 * 2026-12-10 route audit (CMD-G). GET /api/members/search is the member
 * lookup behind the command palette on every staff page, so it answers every
 * staff role. Cashiers and desk roles keep phone/email/comp/time balances for
 * front-desk lookup, while raw ID numbers and Storage paths are stripped for
 * cashiers and all ID + contact fields are stripped for lower roles.
 */
export const MEMBER_SEARCH_CONTACT_FIELDS = Object.freeze([
  'phone',
  'email',
  'comp_balance',
  'time_balance_minutes',
  'qr_code',
  'previous_qr_codes',
  'notes',
  'exclusion_reason',
  'exclusion_expires_at',
]);

export function memberSearchRowFor(staff, row) {
  if (!row || typeof row !== 'object') return row;
  if (maySeeMemberIdDocuments(staff)) return row;
  if (mayCaptureMemberIdDocuments(staff)) {
    const out = { ...row };
    for (const field of SUPERVISOR_ONLY_ID_FIELDS) delete out[field];
    return out;
  }
  const out = { ...row };
  for (const field of MEMBER_SEARCH_CONTACT_FIELDS) delete out[field];
  for (const field of MEMBER_ID_DOCUMENT_FIELDS) delete out[field];
  for (const field of LOWER_ROLE_STRIPPED_MEMBER_FIELDS) delete out[field];
  return out;
}

export default {
  SUPERVISOR_ONLY_ID_FIELDS,
  MEMBER_ID_DOCUMENT_FIELDS,
  LOWER_ROLE_STRIPPED_MEMBER_FIELDS,
  maskIdNumber,
  maySeeMemberIdDocuments,
  mayCaptureMemberIdDocuments,
  memberRowFor,
  MEMBER_SEARCH_CONTACT_FIELDS,
  memberSearchRowFor,
};

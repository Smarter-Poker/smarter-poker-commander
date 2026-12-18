/**
 * Member ID types: the one list the member routes accept (2026-12-18).
 *
 * pages/api/members/index.js, enroll.js and [id].js each kept their own copy
 * of this list. When the shared Member Detail panel gained "Temporary Paper ID
 * (30-Day)", none of the three accepted it, and saving the panel with that
 * choice would have answered "Invalid ID Type". The routes now import this
 * module; tests/unit/memberIdTypes.law.test.js fails if a route keeps a list
 * of its own or the panel offers a type this list does not have.
 *
 * A temporary paper ID is only good until its printed expiry, so it is
 * accepted only with an expiry date.
 */

export const MEMBER_ID_TYPES = Object.freeze([
  'drivers_license',
  'state_id',
  'passport',
  'id_card',
  'military_id',
  'tribal_id',
  'temporary_paper_id',
  'other',
]);

const ALLOWED = new Set(MEMBER_ID_TYPES);

export const TEMPORARY_PAPER_ID = 'temporary_paper_id';

/** Lower-cased, trimmed id type, or null when it is not one of ours. */
export function normalizeMemberIdType(raw) {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  return ALLOWED.has(value) ? value : null;
}

/**
 * The error answer when an ID that needs an expiry has none, else null.
 * `idExpiry` is the value the member will have after this request.
 */
export function idExpiryRequirement(idType, idExpiry) {
  if (idType !== TEMPORARY_PAPER_ID) return null;
  if (idExpiry != null && String(idExpiry).trim() !== '') return null;
  return {
    status: 400,
    body: {
      success: false,
      code: 'ID_EXPIRY_REQUIRED',
      error: 'A Temporary Paper ID Needs Its Expiry Date',
    },
  };
}

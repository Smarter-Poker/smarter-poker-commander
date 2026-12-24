/**
 * Multi-Property Sister-Club Self-Exclusion & Lost-Card Federation (Server-Only)
 *
 * Computes deterministic, zero-PII SHA-256 identity fingerprints for cross-venue
 * responsible-gaming enforcement and evaluates network / venue-group exclusions
 * across sister clubs under the same ownership group.
 */
import crypto from 'node:crypto';

export const FEDERATED_EXCLUSION_SCOPES = Object.freeze(['network', 'venue_group', 'sister_clubs', 'global']);

function normalizeToken(val) {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function normalizeDob(val) {
  const s = String(val || '').trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

/**
 * Compute a privacy-preserving SHA-256 identity hash from normalized
 * (firstName, lastName, dateOfBirth) for cross-property self-exclusion matching.
 * Returns null if required fields are missing.
 */
export function computeExclusionIdentityHash({ firstName, lastName, dateOfBirth } = {}) {
  const fn = normalizeToken(firstName);
  const ln = normalizeToken(lastName);
  const dob = normalizeDob(dateOfBirth);
  if (!fn || !ln || !dob) return null;
  return crypto
    .createHash('sha256')
    .update(`commander-rg-v1:${ln}:${fn}:${dob}`, 'utf8')
    .digest('hex');
}

/**
 * Evaluate whether any active self-exclusion row blocks a patron at `venueId`
 * directly OR through network / sister-club federation.
 */
export function evaluateSisterClubExclusion({
  exclusions = [],
  venueId,
  sisterVenueIds = [],
  nowMs = Date.now(),
} = {}) {
  if (!Array.isArray(exclusions) || exclusions.length === 0 || !venueId) {
    return { excluded: false, federated: false, matchedRow: null };
  }
  const targetVenue = String(venueId);
  const sisterSet = new Set(
    (Array.isArray(sisterVenueIds) ? sisterVenueIds : [])
      .filter((v) => v !== null && v !== undefined && String(v).trim() !== '')
      .map(String)
  );

  for (const row of exclusions) {
    if (!row || row.lifted_at) continue;
    const status = String(row.exclusion_status || 'active').toLowerCase();
    if (status === 'lifted' || status === 'expired' || status === 'inactive' || status === 'cancelled') continue;
    if (row.expires_at) {
      const expMs = Date.parse(row.expires_at);
      if (Number.isFinite(expMs) && expMs <= nowMs) continue;
    }

    const rowVenue = row.venue_id !== null && row.venue_id !== undefined ? String(row.venue_id) : '';
    const scope = String(row.scope || 'venue').toLowerCase();

    if (rowVenue && rowVenue === targetVenue) {
      return { excluded: true, federated: false, scope, matchedRow: row };
    }
    if (FEDERATED_EXCLUSION_SCOPES.includes(scope)) {
      return { excluded: true, federated: true, scope, matchedRow: row };
    }
    if (rowVenue && sisterSet.has(rowVenue)) {
      return { excluded: true, federated: true, scope: 'sister_clubs', matchedRow: row };
    }
  }

  return { excluded: false, federated: false, matchedRow: null };
}

export default {
  FEDERATED_EXCLUSION_SCOPES,
  computeExclusionIdentityHash,
  evaluateSisterClubExclusion,
};

// @ts-check
/**
 * Group-Wide BOLO & Self-Exclusion Propagation Engine (Phase 11 - P11-09)
 *
 * Evaluates active self-exclusions and member bans across a venue and all of
 * its sibling venues in the same corporate/owner group.
 */

const INACTIVE_EXCLUSION_STATUSES = new Set([
  'lifted',
  'expired',
  'revoked',
  'cancelled',
  'cleared',
]);

const BANNED_MEMBER_STATUSES = new Set([
  'banned',
  'self_excluded',
  'suspended',
  'trespassed',
]);

/**
 * @param {unknown} value
 * @returns {string}
 */
function normalizeName(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function normalizeId(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

/**
 * @param {Record<string, any>} row
 * @returns {string}
 */
function extractMemberName(row) {
  if (!row || typeof row !== 'object') return '';
  if (typeof row.member_name === 'string' && row.member_name.trim()) {
    return normalizeName(row.member_name);
  }
  if (typeof row.player_name === 'string' && row.player_name.trim()) {
    return normalizeName(row.player_name);
  }
  const combined = [row.first_name, row.last_name].filter(Boolean).join(' ');
  return normalizeName(combined);
}

/**
 * @typedef {Object} GroupBoloMatch
 * @property {'self_exclusion' | 'member_ban'} source
 * @property {string | number | null} venue_id
 * @property {string | number | null} record_id
 * @property {string} status
 * @property {string} reason
 * @property {string | null} expires_at
 * @property {boolean} cross_venue
 */

/**
 * @typedef {Object} GroupBoloEvaluation
 * @property {boolean} blocked
 * @property {'clear' | 'high' | 'critical'} risk_level
 * @property {GroupBoloMatch[]} matches
 * @property {number} checked_venues_count
 * @property {string} summary
 */

/**
 * Pure evaluator for group-wide BOLO & self-exclusion propagation.
 *
 * @param {{
 *   venueId?: string | number | null,
 *   siblingVenueIds?: Array<string | number>,
 *   memberId?: string | number | null,
 *   memberName?: string | null,
 *   exclusions?: Array<Record<string, any>>,
 *   bans?: Array<Record<string, any>>,
 *   nowMs?: number,
 * }} [params]
 * @returns {GroupBoloEvaluation}
 */
export function evaluateGroupBoloStatus({
  venueId = null,
  siblingVenueIds = [],
  memberId = null,
  memberName = null,
  exclusions = [],
  bans = [],
  nowMs = Date.now(),
} = {}) {
  const currentVenueKey = normalizeId(venueId);
  const venueSet = new Set();
  if (currentVenueKey) venueSet.add(currentVenueKey);
  if (Array.isArray(siblingVenueIds)) {
    for (const vid of siblingVenueIds) {
      const k = normalizeId(vid);
      if (k) venueSet.add(k);
    }
  }

  const targetMemberId = normalizeId(memberId);
  const targetMemberName = normalizeName(memberName);
  const referenceNow = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();

  /** @type {GroupBoloMatch[]} */
  const matches = [];
  /** @type {Set<string>} */
  const seenKeys = new Set();

  /**
   * @param {Record<string, any>} row
   * @returns {boolean}
   */
  function matchesTarget(row) {
    if (!targetMemberId && !targetMemberName) return true;
    const rowMemberId = normalizeId(row.member_id ?? row.id);
    const rowPlayerId = normalizeId(row.player_id);
    if (targetMemberId && (rowMemberId === targetMemberId || rowPlayerId === targetMemberId)) {
      return true;
    }
    if (targetMemberName) {
      const rowName = extractMemberName(row);
      if (rowName && rowName === targetMemberName) {
        return true;
      }
    }
    return false;
  }

  const exclusionList = Array.isArray(exclusions) ? exclusions : [];
  for (const row of exclusionList) {
    if (!row || typeof row !== 'object') continue;
    if (row.lifted_at) continue;

    const status = String(row.exclusion_status || 'active').trim().toLowerCase();
    if (INACTIVE_EXCLUSION_STATUSES.has(status)) continue;

    if (row.expires_at) {
      const expMs = new Date(row.expires_at).getTime();
      if (Number.isFinite(expMs) && expMs <= referenceNow) continue;
    }

    if (!matchesTarget(row)) continue;

    const rowVenueKey = normalizeId(row.venue_id);
    if (rowVenueKey) venueSet.add(rowVenueKey);
    const recordId = row.id ?? null;
    const dedupeKey = `self_exclusion:${rowVenueKey}:${normalizeId(recordId)}:${normalizeId(row.member_id ?? row.player_id)}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    matches.push({
      source: 'self_exclusion',
      venue_id: row.venue_id ?? null,
      record_id: recordId,
      status: String(row.exclusion_type || status || 'self_exclusion'),
      reason: String(row.reason || 'Active Self-Exclusion').trim(),
      expires_at: row.expires_at ? String(row.expires_at) : null,
      cross_venue: Boolean(currentVenueKey && rowVenueKey && rowVenueKey !== currentVenueKey),
    });
  }

  const banList = Array.isArray(bans) ? bans : [];
  for (const row of banList) {
    if (!row || typeof row !== 'object') continue;
    const status = String(row.membership_status || (row.is_banned ? 'banned' : '')).trim().toLowerCase();
    const isBanned = row.is_banned === true || BANNED_MEMBER_STATUSES.has(status);
    if (!isBanned) continue;

    if (!matchesTarget(row)) continue;

    const rowVenueKey = normalizeId(row.venue_id);
    if (rowVenueKey) venueSet.add(rowVenueKey);
    const recordId = row.id ?? null;
    const dedupeKey = `member_ban:${rowVenueKey}:${normalizeId(recordId)}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    matches.push({
      source: 'member_ban',
      venue_id: row.venue_id ?? null,
      record_id: recordId,
      status: status || 'banned',
      reason: String(row.reason || row.notes || 'Venue Ban Or Suspension').trim().slice(0, 240),
      expires_at: row.expires_at ? String(row.expires_at) : null,
      cross_venue: Boolean(currentVenueKey && rowVenueKey && rowVenueKey !== currentVenueKey),
    });
  }

  const blocked = matches.length > 0;
  const hasExclusion = matches.some((m) => m.source === 'self_exclusion');
  const hasCrossVenue = matches.some((m) => m.cross_venue);

  /** @type {'clear' | 'high' | 'critical'} */
  let risk_level = 'clear';
  if (blocked) {
    risk_level = hasExclusion || hasCrossVenue ? 'critical' : 'high';
  }

  const checked_venues_count = venueSet.size;
  let summary = `Clear Across ${checked_venues_count} Checked Venue${checked_venues_count === 1 ? '' : 's'}.`;
  if (blocked) {
    const crossCount = matches.filter((m) => m.cross_venue).length;
    summary = crossCount > 0
      ? `Blocked: ${matches.length} Active Match${matches.length === 1 ? '' : 'es'} (${crossCount} Cross-Venue) Across ${checked_venues_count} Checked Venue${checked_venues_count === 1 ? '' : 's'}.`
      : `Blocked: ${matches.length} Active Match${matches.length === 1 ? '' : 'es'} At Current Venue (${checked_venues_count} Venue${checked_venues_count === 1 ? '' : 's'} Checked).`;
  }

  return {
    blocked,
    risk_level,
    matches,
    checked_venues_count,
    summary,
  };
}

export default {
  evaluateGroupBoloStatus,
};

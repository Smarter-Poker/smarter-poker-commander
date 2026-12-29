// @ts-check
/**
 * 1-Click End-of-Night Room Snapshot DR Bundle Builder (Phase 11 - P11-10)
 *
 * Pure deterministic builder producing a SHA-256 signed Disaster Recovery
 * snapshot summarizing active members, comp liabilities, front-money balances,
 * open markers/holds, and active tournament entries.
 */
import crypto from 'node:crypto';

const INACTIVE_MEMBER_STATUSES = new Set(['cancelled', 'inactive', 'deleted', 'archived']);
const ACTIVE_TOURNAMENT_ENTRY_STATUSES = new Set(['registered', 'active', 'seated', 'reentry']);

/**
 * @param {unknown} value
 * @returns {number}
 */
function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Deterministic canonical JSON serializer with sorted object keys.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalSnapshotJson(value) {
  if (value === null || value === undefined || typeof value !== 'object') {
    return JSON.stringify(value ?? null);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalSnapshotJson(item)).join(',')}]`;
  }
  const obj = /** @type {Record<string, unknown>} */ (value);
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalSnapshotJson(obj[k])}`).join(',')}}`;
}

/**
 * Compute deterministic SHA-256 hex digest for a snapshot body.
 *
 * @param {unknown} payload
 * @returns {string}
 */
export function computeDrSnapshotSha256(payload) {
  return crypto
    .createHash('sha256')
    .update(canonicalSnapshotJson(payload), 'utf8')
    .digest('hex');
}

/**
 * @param {Record<string, any>} row
 * @returns {number}
 */
function extractFrontMoneyUsd(row) {
  if (!row || typeof row !== 'object') return 0;
  if (row.balance_usd !== undefined && row.balance_usd !== null) {
    return roundMoney(row.balance_usd);
  }
  if (row.balance_cents !== undefined && row.balance_cents !== null) {
    return roundMoney(Number(row.balance_cents) / 100);
  }
  if (row.balance !== undefined && row.balance !== null) {
    return roundMoney(row.balance);
  }
  return 0;
}

/**
 * @param {Record<string, any>} row
 * @returns {number}
 */
function extractMarkerUsd(row) {
  if (!row || typeof row !== 'object') return 0;
  if (row.amount_usd !== undefined && row.amount_usd !== null) {
    return roundMoney(row.amount_usd);
  }
  if (row.amount_cents !== undefined && row.amount_cents !== null) {
    return roundMoney(Number(row.amount_cents) / 100);
  }
  if (row.amount !== undefined && row.amount !== null) {
    return roundMoney(row.amount);
  }
  return 0;
}

/**
 * Build a deterministic, SHA-256 signed End-of-Night Room DR Snapshot bundle.
 *
 * @param {{
 *   venueId: number | string,
 *   venueName?: string,
 *   members?: Array<Record<string, any>>,
 *   frontMoneyAccounts?: Array<Record<string, any>>,
 *   openMarkers?: Array<Record<string, any>>,
 *   tournamentEntries?: Array<Record<string, any>>,
 *   generatedAt?: string,
 * }} params
 */
export function buildRoomDrSnapshot({
  venueId,
  venueName = '',
  members = [],
  frontMoneyAccounts = [],
  openMarkers = [],
  tournamentEntries = [],
  generatedAt = new Date().toISOString(),
}) {
  const safeMembers = Array.isArray(members) ? members : [];
  const safeFrontMoney = Array.isArray(frontMoneyAccounts) ? frontMoneyAccounts : [];
  const safeMarkers = Array.isArray(openMarkers) ? openMarkers : [];
  const safeEntries = Array.isArray(tournamentEntries) ? tournamentEntries : [];

  let activeMembersCount = 0;
  let totalCompBalance = 0;
  for (const m of safeMembers) {
    if (!m || typeof m !== 'object') continue;
    const status = String(m.membership_status || 'active').trim().toLowerCase();
    const isActive = m.membership_active !== false && !INACTIVE_MEMBER_STATUSES.has(status);
    if (isActive) {
      activeMembersCount += 1;
    }
    const comp = Number(m.comp_balance);
    if (Number.isFinite(comp) && comp > 0) {
      totalCompBalance += comp;
    }
  }

  let totalFrontMoneyBalance = 0;
  for (const acct of safeFrontMoney) {
    if (!acct || typeof acct !== 'object') continue;
    const amt = extractFrontMoneyUsd(acct);
    if (amt > 0) {
      totalFrontMoneyBalance += amt;
    }
  }

  let totalOpenMarkers = 0;
  for (const marker of safeMarkers) {
    if (!marker || typeof marker !== 'object') continue;
    const amt = extractMarkerUsd(marker);
    if (amt > 0) {
      totalOpenMarkers += amt;
    }
  }

  let activeTournamentEntries = 0;
  for (const entry of safeEntries) {
    if (!entry || typeof entry !== 'object') continue;
    const status = String(entry.status || 'registered').trim().toLowerCase();
    if (ACTIVE_TOURNAMENT_ENTRY_STATUSES.has(status)) {
      activeTournamentEntries += 1;
    }
  }

  const normalizedVenueId = Number.isInteger(Number(venueId)) ? Number(venueId) : String(venueId ?? '');
  const normalizedVenueName = String(venueName || `Venue #${normalizedVenueId}`).trim();
  const timestamp = String(generatedAt || new Date().toISOString());

  const corePayload = {
    schema: 'commander.end_of_night_dr_snapshot.v1',
    venue_id: normalizedVenueId,
    venue_name: normalizedVenueName,
    generated_at: timestamp,
    totals: {
      active_members_count: activeMembersCount,
      total_comp_balance: roundMoney(totalCompBalance),
      total_front_money_balance: roundMoney(totalFrontMoneyBalance),
      total_open_markers: roundMoney(totalOpenMarkers),
      active_tournament_entries: activeTournamentEntries,
    },
    counts: {
      members_rows: safeMembers.length,
      front_money_accounts_rows: safeFrontMoney.length,
      open_markers_rows: safeMarkers.length,
      tournament_entries_rows: safeEntries.length,
    },
    sections: {
      members: safeMembers,
      front_money_accounts: safeFrontMoney,
      open_markers: safeMarkers,
      tournament_entries: safeEntries,
    },
  };

  const snapshot_sha256 = computeDrSnapshotSha256(corePayload);

  return {
    ...corePayload,
    snapshot_sha256,
  };
}

export default {
  canonicalSnapshotJson,
  computeDrSnapshotSha256,
  buildRoomDrSnapshot,
};

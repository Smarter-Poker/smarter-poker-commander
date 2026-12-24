/**
 * The rules of the cage vault count and of player markers. Pure: no I/O.
 * Moved out of pages/api/cashier/vault-markers.js and cashier/vaultMarkersHelpers.js
 * so the server and the practice cashier (practice/) obey one copy. Loaded in the
 * browser: nothing here may import a Node module.
 */
import { DEFAULT_VAULT_DENOMINATIONS } from './cageVault';

export const MAX_DROP_RECONCILIATIONS = 200;
export const MAX_PLAYER_MARKERS = 500;
export const MAX_MONEY_USD = 50000000;
// 2026-12-09: bounds on one marker request. A single marker may not exceed
// the cashier's per-transaction ceiling (pages/api/cashier.js MAX_TXN_AMOUNT),
// and the room may not carry more open markers than the ledger keeps: the
// list used to be cut to its newest 500 entries, so the 501st marker silently
// erased the oldest one, paid or not.
export const MAX_MARKER_AMOUNT_USD = 1000000;
export const MAX_OPEN_MARKERS = MAX_PLAYER_MARKERS;
export const DEFAULT_MEMBER_MARKER_LIMIT_USD = 5000;

export function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const rounded = Math.round((n + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function parsePolicyLimit(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  return roundMoney(Math.min(n, MAX_MARKER_AMOUNT_USD));
}

export const VALID_PAYMENT_METHODS = new Set(['cash', 'chips', 'wire', 'check']);
const VALID_DENOM_KEYS = new Set(DEFAULT_VAULT_DENOMINATIONS.map((d) => String(d.denom)));

export function normalizeLookupName(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function normalizeIdentityToken(value) {
  if (value === undefined || value === null) return '';
  return String(value).trim().toLowerCase();
}

/**
 * The per-player limit stored for this player: `{ limit, matchedBy }`, where
 * matchedBy is 'member' (key equals the member id) or 'name' (key equals the
 * typed name only), or null. A member-id key always wins over a name key.
 */
export function lookupMemberStoredLimit(tcConfig, memberId, playerName) {
  const maps = [
    tcConfig?.member_marker_limits,
    tcConfig?.marker_limits,
    tcConfig?.marker_config?.member_limits,
  ].filter((m) => m && typeof m === 'object' && !Array.isArray(m));

  const cleanMemberId = normalizeIdentityToken(memberId);
  const cleanName = normalizeLookupName(playerName);

  if (cleanMemberId) {
    for (const limitMap of maps) {
      for (const [k, v] of Object.entries(limitMap)) {
        if (normalizeIdentityToken(k) === cleanMemberId) {
          const parsed = parsePolicyLimit(v);
          if (parsed !== null) return { limit: parsed, matchedBy: 'member' };
        }
      }
    }
  }
  if (cleanName) {
    for (const limitMap of maps) {
      for (const [k, v] of Object.entries(limitMap)) {
        if (normalizeLookupName(k) === cleanName) {
          const parsed = parsePolicyLimit(v);
          if (parsed !== null) return { limit: parsed, matchedBy: 'name' };
        }
      }
    }
  }
  return null;
}

/**
 * Authoritative server-side credit limit policy for a player marker request.
 * Never allows a raw client-supplied `member_limit_usd` to silently raise the
 * limit above the member's server-stored limit or the venue's marker policy
 * without a verified second-person manager override.
 */
export function resolveServerMarkerLimit(tcConfig, memberId, playerName) {
  const markerCfg =
    tcConfig?.marker_config && typeof tcConfig.marker_config === 'object'
      ? tcConfig.marker_config
      : {};

  const configuredHardMax =
    parsePolicyLimit(markerCfg.max_member_limit_usd) ??
    parsePolicyLimit(tcConfig?.max_marker_limit_usd);
  const venueHardMaxLimitUsd = configuredHardMax !== null ? configuredHardMax : MAX_MARKER_AMOUNT_USD;

  const configuredVenueDefault =
    parsePolicyLimit(markerCfg.default_member_limit_usd) ??
    parsePolicyLimit(tcConfig?.default_marker_limit_usd) ??
    parsePolicyLimit(tcConfig?.marker_limit_usd);
  const venueDefaultLimitUsd =
    configuredVenueDefault !== null ? configuredVenueDefault : DEFAULT_MEMBER_MARKER_LIMIT_USD;

  const stored = lookupMemberStoredLimit(tcConfig, memberId, playerName);
  if (stored && stored.matchedBy === 'member') {
    return {
      serverPolicyLimitUsd: roundMoney(Math.min(stored.limit, venueHardMaxLimitUsd)),
      venueHardMaxLimitUsd,
      source: 'member_policy',
    };
  }
  // A limit found only by the typed name may LOWER this player's cap, never
  // raise it (2026-12-17): two players can share a name, and a namesake's
  // higher limit must not become this player's credit. Above the venue
  // default it needs a limit keyed by member id.
  if (stored && stored.matchedBy === 'name') {
    return {
      serverPolicyLimitUsd: roundMoney(Math.min(stored.limit, venueDefaultLimitUsd, venueHardMaxLimitUsd)),
      venueHardMaxLimitUsd,
      source: 'name_policy_lower_only',
    };
  }

  return {
    serverPolicyLimitUsd: roundMoney(Math.min(venueDefaultLimitUsd, venueHardMaxLimitUsd)),
    venueHardMaxLimitUsd,
    source: 'venue_default',
  };
}

export function isOpenMarker(m) {
  if (!m || typeof m !== 'object') return false;
  const status = String(m.status || 'active').trim().toLowerCase();
  if (status === 'paid' || status === 'settled' || status === 'void' || status === 'cancelled') return false;
  return roundMoney(Number(m.remaining_usd ?? 0)) > 0;
}

/**
 * Keep the ledger within MAX_PLAYER_MARKERS without ever dropping an open
 * marker: only the oldest settled ones make room. The list is newest first.
 */
export function trimMarkerLedger(markers) {
  if (markers.length <= MAX_PLAYER_MARKERS) return markers;
  let excess = markers.length - MAX_PLAYER_MARKERS;
  const keep = new Array(markers.length).fill(true);
  for (let i = markers.length - 1; i >= 0 && excess > 0; i -= 1) {
    if (!isOpenMarker(markers[i])) { keep[i] = false; excess -= 1; }
  }
  return markers.filter((_, i) => keep[i]);
}

export function boundedMoney(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= MAX_MONEY_USD;
}

export function sanitizeChipCounts(raw) {
  const clean = {};
  for (const { denom } of DEFAULT_VAULT_DENOMINATIONS) {
    clean[String(denom)] = 0;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return clean;
  }
  for (const [k, v] of Object.entries(raw)) {
    const normalizedKey = String(k).replace(/^chip_/i, '').replace(/[$,\s]/g, '');
    if (!VALID_DENOM_KEYS.has(normalizedKey)) continue;
    const qty = Number(v);
    if (Number.isFinite(qty) && qty >= 0) {
      clean[normalizedKey] = Math.min(10000000, Math.round(qty));
    }
  }
  return clean;
}

export function findPlayerOutstandingUsd(markers, memberId, playerName, extraNames = []) {
  const cleanMemberId = normalizeIdentityToken(memberId);
  const nameCandidates = new Set(
    [playerName, ...(Array.isArray(extraNames) ? extraNames : [])]
      .map(normalizeLookupName)
      .filter(Boolean)
  );
  let sum = 0;

  for (const m of markers) {
    if (!m || typeof m !== 'object') continue;
    const status = String(m.status || 'active').trim().toLowerCase();
    if (status === 'paid' || status === 'settled' || status === 'void' || status === 'cancelled') {
      continue;
    }
    const remaining = roundMoney(Number(m.remaining_usd ?? 0));
    if (remaining <= 0) continue;

    const markerMemberId = normalizeIdentityToken(m.member_id);
    const markerName = normalizeLookupName(m.player_name);

    const matchesMember = Boolean(cleanMemberId && markerMemberId && markerMemberId === cleanMemberId);
    const matchesName = Boolean(markerName && nameCandidates.has(markerName));

    // Include matching canonical member_id (case-insensitive), plus:
    //  - any unlinked marker (!markerMemberId) matching normalized player name, OR
    //  - when cleanMemberId is empty, any marker matching normalized player name
    //    regardless of whether the prior marker carried a member_id.
    if (matchesMember || (matchesName && (!cleanMemberId || !markerMemberId))) {
      sum = roundMoney(sum + remaining);
    }
  }

  return sum;
}

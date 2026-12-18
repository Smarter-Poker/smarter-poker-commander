/**
 * Cage Vault Chip Inventory, Drop-Box Reconciliation & VIP Player Marker API
 * GET  /api/commander/cashier/vault-markers?venue_id=...
 * POST /api/commander/cashier/vault-markers
 *   { action: 'update_vault' | 'reconcile_drop' | 'issue_marker' | 'repay_marker', ... }
 *
 * Persists vault snapshots, table drop-box reconciliations, and player marker
 * receivables inside `commander_venue_settings.desk_customization.tc_config`
 * (`vault_state`, `drop_reconciliations`, `player_markers`) and logs every write
 * to `commander_audit_logs` with a tamper-evident SHA-256 `computeAuditEntryHash`.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardCageSecondFactor, guardStaff, guardWriteStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, CASHIER_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { openPinGate } from '../../../src/lib/commander/pinGuessBudget';
import { normalizeDualApprovalThresholds } from '../../../src/lib/commander/auditChain';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { computeAuditEntryHash } from '../../../src/lib/commander/auditChain';
import { businessDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import {
  DEFAULT_VAULT_DENOMINATIONS,
  DEFAULT_DROP_TOLERANCE_USD,
  DEFAULT_MARKER_DUAL_SIGNOFF_USD,
  calculateVaultBalance,
  reconcileDropBox,
  evaluateMarkerRequest,
  computeMarkerAgeing,
} from '../../../src/lib/commander/cageVault';
import { normalizeAuditCategory } from '../../../src/lib/commander/auditCategory';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { DESK_VERSION_COLUMNS, DESK_CONFLICT_BODY, patchDeskKeyIfUnchanged } from '../../../src/lib/commander/deskCustomizationWrite';
import { refuseIfDayClosed } from '../../../src/lib/commander/closedDayGuard';
import {
  evaluateMemberExclusionRecord,
  exclusionAppliesToVenue,
  checkPlayerSelfExclusion,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../src/lib/commander/selfExclusionGuard';

const MAX_DROP_RECONCILIATIONS = 200;
const MAX_PLAYER_MARKERS = 500;
const MAX_MONEY_USD = 50000000;
// 2026-12-09: bounds on one marker request. A single marker may not exceed
// the cashier's per-transaction ceiling (pages/api/cashier.js MAX_TXN_AMOUNT),
// and the room may not carry more open markers than the ledger keeps: the
// list used to be cut to its newest 500 entries, so the 501st marker silently
// erased the oldest one, paid or not.
export const MAX_MARKER_AMOUNT_USD = 1000000;
export const MAX_OPEN_MARKERS = MAX_PLAYER_MARKERS;
export const DEFAULT_MEMBER_MARKER_LIMIT_USD = 5000;

function parsePolicyLimit(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  return roundMoney(Math.min(n, MAX_MARKER_AMOUNT_USD));
}

const MEMBER_SELECT_COLUMNS =
  'id, venue_id, user_id, first_name, last_name, phone, email, membership_status, membership_active, notes';

const EXCLUSION_SELECT_COLUMNS =
  'id, member_id, player_id, venue_id, exclusion_type, exclusion_status, scope, reason, expires_at, lifted_at';

const GLOBAL_EXCLUSION_SCOPES = new Set(['network', 'global', 'all']);

function exclusionAppliesToVenueOrGlobal(row, venueId) {
  if (!row) return false;
  const scope = String(row.scope || '').trim().toLowerCase();
  if (GLOBAL_EXCLUSION_SCOPES.has(scope)) return true;
  if (!scope && (row.venue_id === null || row.venue_id === undefined || row.venue_id === '')) {
    return true;
  }
  return exclusionAppliesToVenue(row, venueId);
}

function normalizeLookupName(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function normalizeIdentityToken(value) {
  if (value === undefined || value === null) return '';
  return String(value).trim().toLowerCase();
}

function escapeIlikeLiteral(value) {
  return String(value || '').replace(/[\\%_]/g, '\\$&');
}

/**
 * The per-player limit stored for this player: `{ limit, matchedBy }`, where
 * matchedBy is 'member' (key equals the member id) or 'name' (key equals the
 * typed name only), or null. A member-id key always wins over a name key.
 */
function lookupMemberStoredLimit(tcConfig, memberId, playerName) {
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

/**
 * Fail-closed, case-insensitive dual-custody identity check.
 * Returns true (same person / unverifiable -> refuse) if either requester or
 * co-signer lacks a verifiable identity token or if any normalized identity
 * token overlaps between them.
 */
export function isSameStaffPerson(staff, pinCheck) {
  const reqIds = new Set(
    [staff?.id, staff?.user_id, staff?.linked_user_id]
      .map(normalizeIdentityToken)
      .filter(Boolean)
  );
  const coIds = new Set(
    [pinCheck?.staffId, pinCheck?.userId, pinCheck?.linkedUserId]
      .map(normalizeIdentityToken)
      .filter(Boolean)
  );

  if (reqIds.size === 0 || coIds.size === 0) {
    return true;
  }

  for (const id of reqIds) {
    if (coIds.has(id)) return true;
  }
  return false;
}

async function fetchVenueMemberById(supabase, venueId, rawId) {
  const cleanId = String(rawId || '').trim();
  if (!cleanId) return { member: null, error: null, invalidSyntax: false };

  let { data: memberRow, error: memberErr } = await supabase
    .from('commander_members')
    .select(MEMBER_SELECT_COLUMNS)
    .eq('venue_id', venueId)
    .eq('id', cleanId)
    .maybeSingle();

  if (memberErr) {
    if (String(memberErr.code || '') === '22P02') {
      return { member: null, error: null, invalidSyntax: true };
    }
    return { member: null, error: memberErr, invalidSyntax: false };
  }

  if (!memberRow && cleanId !== cleanId.toLowerCase()) {
    const lowerRes = await supabase
      .from('commander_members')
      .select(MEMBER_SELECT_COLUMNS)
      .eq('venue_id', venueId)
      .eq('id', cleanId.toLowerCase())
      .maybeSingle();
    if (lowerRes.error) {
      if (String(lowerRes.error.code || '') === '22P02') {
        return { member: null, error: null, invalidSyntax: true };
      }
      return { member: null, error: lowerRes.error, invalidSyntax: false };
    }
    memberRow = lowerRes.data;
  }

  return { member: memberRow || null, error: null, invalidSyntax: false };
}

async function findVenueMembersByName(supabase, venueId, playerName) {
  const cleanName = String(playerName || '').trim().replace(/\s+/g, ' ');
  const targetNorm = normalizeLookupName(cleanName);
  if (!targetNorm) return { members: [], error: null };

  const parts = cleanName.split(' ').filter(Boolean);
  let query = supabase
    .from('commander_members')
    .select(MEMBER_SELECT_COLUMNS)
    .eq('venue_id', venueId);

  if (parts.length >= 2) {
    query = query
      .ilike('first_name', escapeIlikeLiteral(parts[0]))
      .ilike('last_name', escapeIlikeLiteral(parts.slice(1).join(' ')));
  } else {
    query = query.ilike('first_name', escapeIlikeLiteral(parts[0]));
  }

  const { data: rows, error } = await query.limit(50);
  if (error) return { members: [], error };

  const filterExact = (list) =>
    (list || []).filter((m) => {
      const full = [m?.first_name, m?.last_name].filter(Boolean).join(' ');
      return normalizeLookupName(full) === targetNorm;
    });

  const byId = new Map();
  for (const m of filterExact(rows)) {
    if (m?.id !== undefined && m?.id !== null) byId.set(String(m.id), m);
  }

  if (parts.length > 2) {
    const { data: altRows, error: altErr } = await supabase
      .from('commander_members')
      .select(MEMBER_SELECT_COLUMNS)
      .eq('venue_id', venueId)
      .ilike('first_name', escapeIlikeLiteral(parts.slice(0, -1).join(' ')))
      .ilike('last_name', escapeIlikeLiteral(parts[parts.length - 1]))
      .limit(50);
    if (altErr) return { members: [], error: altErr };
    for (const m of filterExact(altRows)) {
      if (m?.id !== undefined && m?.id !== null) byId.set(String(m.id), m);
    }
  }

  return { members: Array.from(byId.values()), error: null };
}

function selectCanonicalCandidate(candidates, tcConfig) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];

  // Conservatively prefer any member carrying the strictest explicit stored limit,
  // then active membership, breaking ties deterministically by canonical id.
  return [...candidates].sort((a, b) => {
    const limA = lookupMemberStoredLimit(tcConfig, a?.id, '')?.limit ?? null;
    const limB = lookupMemberStoredLimit(tcConfig, b?.id, '')?.limit ?? null;
    const hasA = limA !== null;
    const hasB = limB !== null;
    if (hasA && hasB && limA !== limB) return limA - limB;
    if (hasA !== hasB) return hasA ? -1 : 1;
    const actA = a?.membership_active === false ? 1 : 0;
    const actB = b?.membership_active === false ? 1 : 0;
    if (actA !== actB) return actA - actB;
    return String(a?.id || '').localeCompare(String(b?.id || ''));
  })[0];
}

/**
 * Resolves and validates the patron for marker issuance:
 *  - Explicit member_id MUST exist in `commander_members` at `venueId` (404 otherwise; 503 on DB error).
 *  - Omitted member_id collects ALL exact normalized-name matches in `commander_members` at `venueId`
 *    plus any prior venue marker `member_id` for that name so omitting `member_id` or name collisions
 *    can NEVER bypass stored caps, bans, or self-exclusions.
 *  - Enforces member status (`banned`/`suspended`/`self_excluded`/`is_self_excluded`), note tags, AND
 *    `commander_self_exclusions` across BOTH `player_id` (including linked `commander_members.user_id`
 *    and member IDs) AND `member_id`, plus phone/email checks — respecting scope (`network`/`global`/`all`
 *    or matching `venue_id`) and active expiry/lifted state. Fails closed with 503 on any DB error.
 */
async function resolveAndCheckMarkerPatron(
  supabase,
  { venueId, rawMemberId, rawPlayerName, existingMarkers, tcConfig }
) {
  const cleanRawMemberId = rawMemberId !== undefined && rawMemberId !== null
    ? String(rawMemberId).trim()
    : '';
  const candidateMembers = [];
  const seenCandidateIds = new Set();
  const extraLinkedIds = [];
  // The ONLY id a marker may be attributed to: the member the cashier
  // selected, re-read at this venue. Every name-matched candidate below feeds
  // the refusals (ban, self-exclusion, cap, outstanding) and nothing else.
  let verifiedMemberId = null;

  const addCandidate = (row) => {
    if (!row || row.id === undefined || row.id === null) return;
    const normId = normalizeIdentityToken(row.id);
    if (!normId || seenCandidateIds.has(normId)) return;
    seenCandidateIds.add(normId);
    candidateMembers.push(row);
  };

  if (cleanRawMemberId) {
    const lookup = await fetchVenueMemberById(supabase, venueId, cleanRawMemberId);
    if (lookup.error) {
      console.error('[Vault Markers] Member lookup error:', lookup.error.message || lookup.error);
      return {
        error: {
          status: 503,
          code: 'MEMBER_LOOKUP_UNAVAILABLE',
          message: 'Could Not Verify Member Record - Please Try Again',
        },
      };
    }
    if (!lookup.member) {
      return {
        error: {
          status: 404,
          code: 'MEMBER_NOT_FOUND',
          message: 'Member Not Found At This Venue',
        },
      };
    }
    addCandidate(lookup.member);
    verifiedMemberId = String(lookup.member.id);
  } else {
    const byName = await findVenueMembersByName(supabase, venueId, rawPlayerName);
    if (byName.error) {
      console.error('[Vault Markers] Member name lookup error:', byName.error.message || byName.error);
      return {
        error: {
          status: 503,
          code: 'MEMBER_LOOKUP_UNAVAILABLE',
          message: 'Could Not Verify Member Record - Please Try Again',
        },
      };
    }
    for (const m of byName.members) addCandidate(m);

    // Also inspect prior venue markers matching this normalized player_name for any linked member_id
    const targetNorm = normalizeLookupName(rawPlayerName);
    const priorLinkedIds = Array.from(
      new Set(
        (Array.isArray(existingMarkers) ? existingMarkers : [])
          .filter((m) => m && m.member_id && normalizeLookupName(m.player_name) === targetNorm)
          .map((m) => String(m.member_id).trim())
          .filter(Boolean)
      )
    );
    for (const linkedId of priorLinkedIds) {
      if (seenCandidateIds.has(normalizeIdentityToken(linkedId))) continue;
      const linkedLookup = await fetchVenueMemberById(supabase, venueId, linkedId);
      if (linkedLookup.error) {
        console.error('[Vault Markers] Linked member lookup error:', linkedLookup.error.message || linkedLookup.error);
        return {
          error: {
            status: 503,
            code: 'MEMBER_LOOKUP_UNAVAILABLE',
            message: 'Could Not Verify Member Record - Please Try Again',
          },
        };
      }
      if (linkedLookup.member) {
        addCandidate(linkedLookup.member);
      } else {
        extraLinkedIds.push(linkedId);
      }
    }
  }

  const nowMs = Date.now();

  // 1. Check ALL candidate member rows for ban/suspension/self-exclusion before issuing credit
  for (const candidate of candidateMembers) {
    if (candidate?.is_self_excluded === true) {
      return {
        error: {
          status: 403,
          code: 'PLAYER_SELF_EXCLUDED',
          message: 'Active Self-Exclusion On File',
        },
      };
    }
    const memberVerdict = evaluateMemberExclusionRecord({ member: candidate, nowMs });
    if (memberVerdict.excluded) {
      return {
        error: {
          status: 403,
          code: 'PLAYER_SELF_EXCLUDED',
          message: memberVerdict.reason || 'Player Is Excluded From Marker Issuance',
        },
      };
    }
  }

  // 2. Query commander_self_exclusions across BOTH player_id (member.id + linked member.user_id)
  //    AND member_id (matching compRedemptionGuard.js & promotionCompliance.js), failing closed
  //    with 503 on any DB error.
  const uniqueMemberIds = Array.from(
    new Set(
      [
        ...candidateMembers.map((m) => (m?.id !== undefined && m?.id !== null ? String(m.id).trim() : '')),
        ...extraLinkedIds,
      ].filter(Boolean)
    )
  );
  const uniquePlayerIds = Array.from(
    new Set(
      [
        ...uniqueMemberIds,
        ...candidateMembers.map((m) =>
          m?.user_id !== undefined && m?.user_id !== null ? String(m.user_id).trim() : ''
        ),
      ].filter(Boolean)
    )
  );

  const exclusionQueries = [];
  if (uniquePlayerIds.length > 0) {
    exclusionQueries.push(
      supabase
        .from('commander_self_exclusions')
        .select(EXCLUSION_SELECT_COLUMNS)
        .in('player_id', uniquePlayerIds)
        .is('lifted_at', null)
        .limit(50)
    );
  }
  if (uniqueMemberIds.length > 0) {
    exclusionQueries.push(
      supabase
        .from('commander_self_exclusions')
        .select(EXCLUSION_SELECT_COLUMNS)
        .in('member_id', uniqueMemberIds)
        .is('lifted_at', null)
        .limit(50)
    );
  }

  if (exclusionQueries.length > 0) {
    try {
      const results = await Promise.all(exclusionQueries);
      for (const res of results) {
        if (res?.error) {
          console.warn('[Vault Markers] Self-exclusion lookup error:', res.error.message || res.error);
          return {
            error: {
              status: 503,
              code: 'EXCLUSION_CHECK_UNAVAILABLE',
              message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
            },
          };
        }
        for (const row of Array.isArray(res?.data) ? res.data : []) {
          if (!exclusionAppliesToVenueOrGlobal(row, venueId)) continue;
          const verdict = evaluateMemberExclusionRecord({ exclusionRow: row, nowMs });
          if (verdict.excluded) {
            return {
              error: {
                status: 403,
                code: 'PLAYER_SELF_EXCLUDED',
                message: verdict.reason || 'Active Self-Exclusion On File',
              },
            };
          }
        }
      }
    } catch (err) {
      console.warn('[Vault Markers] Self-exclusion evaluation error:', err?.message || err);
      return {
        error: {
          status: 503,
          code: 'EXCLUSION_CHECK_UNAVAILABLE',
          message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
        },
      };
    }
  }

  // 3. Preserve phone/email cross-row self-exclusion checks across all candidate members
  const uniquePhones = Array.from(
    new Set(candidateMembers.map((m) => (m?.phone ? String(m.phone).trim() : '')).filter(Boolean))
  );
  const uniqueEmails = Array.from(
    new Set(candidateMembers.map((m) => (m?.email ? String(m.email).trim() : '')).filter(Boolean))
  );
  for (const playerPhone of uniquePhones) {
    const phoneVerdict = await checkPlayerSelfExclusion(supabase, { venueId, playerPhone });
    if (phoneVerdict.excluded) {
      return {
        error: {
          status: 403,
          code: 'PLAYER_SELF_EXCLUDED',
          message: phoneVerdict.reason || 'Active Self-Exclusion On File',
        },
      };
    }
    if (phoneVerdict.unavailable) {
      return {
        error: {
          status: 503,
          code: 'EXCLUSION_CHECK_UNAVAILABLE',
          message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
        },
      };
    }
  }
  for (const playerEmail of uniqueEmails) {
    const emailVerdict = await checkPlayerSelfExclusion(supabase, { venueId, playerEmail });
    if (emailVerdict.excluded) {
      return {
        error: {
          status: 403,
          code: 'PLAYER_SELF_EXCLUDED',
          message: emailVerdict.reason || 'Active Self-Exclusion On File',
        },
      };
    }
    if (emailVerdict.unavailable) {
      return {
        error: {
          status: 503,
          code: 'EXCLUSION_CHECK_UNAVAILABLE',
          message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
        },
      };
    }
  }

  const memberRow = selectCanonicalCandidate(candidateMembers, tcConfig);
  const canonicalMemberId = memberRow
    ? String(memberRow.id)
    : extraLinkedIds[0] || null;
  const fullName = memberRow
    ? [memberRow.first_name, memberRow.last_name].filter(Boolean).join(' ').trim()
    : '';
  const canonicalPlayerName = fullName ? fullName.slice(0, 120) : rawPlayerName;

  return {
    memberRow,
    canonicalMemberId,
    canonicalPlayerName,
    verifiedMemberId,
    error: null,
  };
}

function isOpenMarker(m) {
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

function boundedMoney(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= MAX_MONEY_USD;
}
const VALID_PAYMENT_METHODS = new Set(['cash', 'chips', 'wire', 'check']);
const MANAGER_SIGNOFF_ROLES = new Set(['owner', 'manager', 'admin']);
const VALID_DENOM_KEYS = new Set(DEFAULT_VAULT_DENOMINATIONS.map((d) => String(d.denom)));

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('cashier/vault-markers');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const rounded = Math.round((n + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function sanitizeChipCounts(raw) {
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

function buildMarkerNumber() {
  const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `MRK-${suffix}`;
}

// 2026-12-08 (wave 2): every wrong sign-off PIN is counted against the
// signed-in staff member's guess budget (src/lib/commander/pinGuessBudget.js).
// `staff` is the verified session row; `venueId` is already bound to it.
async function verifyManagerPin(supabase, venueId, pinCode, staff) {
  const cleanPin = String(pinCode || '').trim();
  if (!cleanPin) {
    return { verified: false, actorName: '', error: 'Manager PIN Required' };
  }

  const gate = await openPinGate(supabase, { staff, venueId, tag: 'cashier/vault-markers' });
  if (gate.refusal) {
    return { verified: false, actorName: '', error: gate.refusal.message, refusal: gate.refusal };
  }
  const failed = async (message) => {
    const down = await gate.fail();
    return down
      ? { verified: false, actorName: '', error: down.message, refusal: down }
      : { verified: false, actorName: '', error: message };
  };

  const { data: staffId, error: rpcErr } = await supabase.rpc('fn_verify_staff_pin', {
    p_venue_id: String(venueId),
    p_pin: cleanPin,
  });

  if (rpcErr) {
    console.error('[Vault Markers] Manager PIN RPC error:', rpcErr.message || rpcErr);
    return { verified: false, actorName: '', error: 'Unable To Verify Manager PIN' };
  }

  if (!staffId) {
    return failed('Invalid Manager PIN');
  }

  const { data: managerRow, error: staffErr } = await supabase
    .from('commander_staff')
    .select('id, venue_id, role, is_active, display_name, user_id, linked_user_id')
    .eq('id', staffId)
    .eq('is_active', true)
    .maybeSingle();

  if (staffErr) {
    console.error('[Vault Markers] Manager staff lookup error:', staffErr.message || staffErr);
    return { verified: false, actorName: '', staffId: null, error: 'Unable To Verify Manager Role' };
  }

  if (!managerRow || String(managerRow.venue_id) !== String(venueId)) {
    return failed('Invalid Manager PIN For This Venue');
  }

  const role = String(managerRow.role || '').toLowerCase();
  if (!MANAGER_SIGNOFF_ROLES.has(role)) {
    // A valid PIN of somebody who may not sign off is a failure too.
    return failed('Manager Or Owner PIN Required');
  }

  const actorName = managerRow.display_name || role.charAt(0).toUpperCase() + role.slice(1);
  return {
    verified: true,
    actorName,
    staffId: managerRow.id,
    userId: managerRow.user_id || null,
    linkedUserId: managerRow.linked_user_id || null,
    error: null,
  };
}

async function logVaultAudit(
  supabase,
  {
    venueId,
    staff,
    actorName,
    action,
    targetType,
    targetId,
    targetName,
    previousHash,
    entryHash,
    metadata = {},
  }
) {
  try {
    let staffId = null;
    let userId = staff?.user_id || null;

    if (staff?.id) {
      const { data: staffRow, error: staffLookupErr } = await supabase
        .from('commander_staff')
        .select('id')
        .eq('id', staff.id)
        .maybeSingle();

      if (staffLookupErr) {
        console.error('[Vault Markers] Staff audit lookup error:', staffLookupErr.message || staffLookupErr);
      }

      if (staffRow?.id) {
        staffId = staffRow.id;
      } else if (!userId) {
        userId = staff.id;
      }
    }

    const { error: auditErr } = await supabase.from('commander_audit_logs').insert({
      venue_id: venueId,
      staff_id: staffId,
      user_id: userId,
      actor_type: 'staff',
      actor_name: actorName,
      action,
      action_category: normalizeAuditCategory('cashier'),
      target_type: targetType,
      target_id: String(targetId),
      target_name: targetName || null,
      metadata: {
        category_detail: 'cashier',
        ...metadata,
        staff_role: staff?.role || 'staff',
        previous_hash: previousHash,
        entry_hash: entryHash,
      },
    });

    if (auditErr) {
      console.error('[Vault Markers] Audit log insert error:', auditErr.message || auditErr);
    }
  } catch (err) {
    console.error('[Vault Markers] Audit log exception:', err?.message || err);
  }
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

// Auth: STAFF (GET via guardStaff, POST via guardWriteStaff + denyCrossVenue)
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff =
      req.method === 'GET'
        ? await guardStaff(req, res)
        : await guardWriteStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, CASHIER_ROLES, 'The Vault')) return;
    // Cage money asks for the second factor when the role's policy row is ON
    // (all Commander rows installed OFF; 2026-12-11, security lane X3).
    if (req.method !== 'GET' && !(await guardCageSecondFactor(req, res, staff))) return;

    const venue_id =
      (req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id) || staff.venue_id;
    if (!venue_id) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id }, 'Vault And Markers')) return;

    const supabase = getSupabase();
    const { timeZone: venueTimeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venue_id);
    const businessDate = businessDateKey(new Date(), venueTimeZone, rolloverHour);

    const { data: settingsRow, error: fetchErr } = await supabase
      .from('commander_venue_settings')
      .select(DESK_VERSION_COLUMNS)
      .eq('venue_id', venue_id)
      .maybeSingle();

    if (fetchErr) {
      console.error('[Vault Markers] Fetch settings error:', fetchErr.message || fetchErr);
      reportApiError(fetchErr, req);
      return res.status(500).json({ success: false, error: 'Database Error' });
    }

    const currentDesk =
      settingsRow?.desk_customization && typeof settingsRow.desk_customization === 'object'
        ? { ...settingsRow.desk_customization }
        : {};
    const currentTcConfig =
      currentDesk.tc_config && typeof currentDesk.tc_config === 'object'
        ? { ...currentDesk.tc_config }
        : {};

    const currentVaultState =
      currentTcConfig.vault_state && typeof currentTcConfig.vault_state === 'object'
        ? {
            chip_counts: sanitizeChipCounts(currentTcConfig.vault_state.chip_counts),
            cash_bills_usd: roundMoney(Math.max(0, Number(currentTcConfig.vault_state.cash_bills_usd) || 0)),
            updated_at: currentTcConfig.vault_state.updated_at || null,
            updated_by: currentTcConfig.vault_state.updated_by || null,
            note: currentTcConfig.vault_state.note || '',
          }
        : {
            chip_counts: sanitizeChipCounts({}),
            cash_bills_usd: 0,
            updated_at: null,
            updated_by: null,
            note: '',
          };

    const currentDrops = Array.isArray(currentTcConfig.drop_reconciliations)
      ? currentTcConfig.drop_reconciliations.filter((item) => item && typeof item === 'object')
      : [];

    const currentMarkers = Array.isArray(currentTcConfig.player_markers)
      ? currentTcConfig.player_markers
          .filter((item) => item && typeof item === 'object')
          .map((m) => ({
            ...m,
            repayments: Array.isArray(m.repayments) ? [...m.repayments] : [],
          }))
      : [];

    const previousAuditHash =
      typeof currentTcConfig.vault_audit_head_hash === 'string' && currentTcConfig.vault_audit_head_hash
        ? currentTcConfig.vault_audit_head_hash
        : 'GENESIS';

    if (req.method === 'GET') {
      const markerAgeing = computeMarkerAgeing(currentMarkers);
      const vaultBalance = calculateVaultBalance({
        chipCounts: currentVaultState.chip_counts,
        cashBillsUsd: currentVaultState.cash_bills_usd,
        markerReceivablesUsd: markerAgeing.totalOutstandingUsd,
      });

      const sortedDrops = [...currentDrops].sort(
        (a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime()
      );
      const sortedMarkers = [...currentMarkers].sort(
        (a, b) => new Date(b.issued_at || b.created_at || 0).getTime() - new Date(a.issued_at || a.created_at || 0).getTime()
      );

      return res.status(200).json({
        success: true,
        data: {
          venue_id,
          business_date: businessDate,
          vault_state: currentVaultState,
          vault_balance: vaultBalance,
          drop_reconciliations: sortedDrops,
          player_markers: sortedMarkers,
          marker_ageing: markerAgeing,
          default_denominations: DEFAULT_VAULT_DENOMINATIONS,
          default_member_limit_usd: resolveServerMarkerLimit(currentTcConfig, null, '').serverPolicyLimitUsd,
          dual_signoff_threshold_usd: DEFAULT_MARKER_DUAL_SIGNOFF_USD,
          drop_tolerance_usd: DEFAULT_DROP_TOLERANCE_USD,
        },
      });
    }

    // Refuse mutating vault, drop-reconciliation, and marker writes when the
    // venue's business day has been closed (consistent with all cashier money routes).
    if (await refuseIfDayClosed(supabase, res, venue_id)) return;

    // POST mutations
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || '').trim().toLowerCase();
    const actor = staff.display_name || staff.name || staff.email || 'Staff';
    const nowIso = new Date().toISOString();
    const cleanNote = typeof body.note === 'string' ? body.note.trim().slice(0, 300) : '';
    const managerPinInput = body.manager_pin ?? body.co_sign_pin ?? '';

    let nextVaultState = { ...currentVaultState };
    let nextDrops = [...currentDrops];
    let nextMarkers = [...currentMarkers];

    let auditAction = '';
    let auditTargetType = '';
    let auditTargetId = '';
    let auditTargetName = '';
    let auditMetadata = {};
    let responseExtras = {};

    if (action === 'update_vault') {
      const rawCash = body.cash_bills_usd ?? body.cashBillsUsd ?? currentVaultState.cash_bills_usd;
      const parsedCash = Number(rawCash);
      if (!Number.isFinite(parsedCash) || parsedCash < 0 || parsedCash > MAX_MONEY_USD) {
        return res.status(400).json({
          success: false,
          error: 'Cash Bills Amount Must Be Zero Or Greater',
        });
      }

      const rawCounts = body.chip_counts ?? body.chipCounts ?? currentVaultState.chip_counts;
      const cleanCounts = sanitizeChipCounts(rawCounts);
      const cleanCash = roundMoney(parsedCash);

      nextVaultState = {
        chip_counts: cleanCounts,
        cash_bills_usd: cleanCash,
        updated_at: nowIso,
        updated_by: actor,
        note: cleanNote,
      };

      const markerAgeing = computeMarkerAgeing(nextMarkers);
      const vaultBalance = calculateVaultBalance({
        chipCounts: nextVaultState.chip_counts,
        cashBillsUsd: nextVaultState.cash_bills_usd,
        markerReceivablesUsd: markerAgeing.totalOutstandingUsd,
      });

      auditAction = 'cage_vault_updated';
      auditTargetType = 'cage_vault';
      auditTargetId = String(venue_id);
      auditTargetName = 'Main Cage Vault';
      auditMetadata = {
        business_date: businessDate,
        total_chips_usd: vaultBalance.totalChipsUsd,
        cash_bills_usd: vaultBalance.cashBillsUsd,
        marker_receivables_usd: vaultBalance.markerReceivablesUsd,
        total_cage_bankroll_usd: vaultBalance.totalCageBankrollUsd,
        chip_counts: cleanCounts,
        note: cleanNote || null,
      };

      responseExtras = {
        vault_state: nextVaultState,
        vault_balance: vaultBalance,
        marker_ageing: markerAgeing,
      };
    } else if (action === 'reconcile_drop') {
      const expectedTableDropUsd = Number(
        body.expected_table_drop_usd ?? body.expectedTableDropUsd ?? 0
      );
      const countedDropUsd = Number(body.counted_drop_usd ?? body.countedDropUsd ?? 0);
      const tableOpenersUsd = Number(body.table_openers_usd ?? body.tableOpenersUsd ?? 0);
      const tableClosersUsd = Number(body.table_closers_usd ?? body.tableClosersUsd ?? 0);
      const fillsUsd = Number(body.fills_usd ?? body.fillsUsd ?? 0);
      const creditsUsd = Number(body.credits_usd ?? body.creditsUsd ?? 0);
      // 2026-12-08 (wave 2): the tolerance decides whether a manager must sign
      // the count, and it came from the request, so a cashier could send a
      // huge tolerance and skip the sign-off for any shortage. The room's own
      // configured tolerance (Settings, Dual Approval) is the ceiling; a
      // request may only make it stricter.
      const roomToleranceUsd = normalizeDualApprovalThresholds(
        currentTcConfig.dual_approval_thresholds
      ).variance_tolerance_usd;
      const requestedToleranceUsd =
        body.tolerance_usd !== undefined || body.toleranceUsd !== undefined
          ? Number(body.tolerance_usd ?? body.toleranceUsd)
          : NaN;
      const toleranceUsd =
        Number.isFinite(requestedToleranceUsd) && requestedToleranceUsd >= 0
          ? Math.min(requestedToleranceUsd, roomToleranceUsd)
          : roomToleranceUsd;

      if (
        !Number.isFinite(expectedTableDropUsd) ||
        !Number.isFinite(countedDropUsd) ||
        expectedTableDropUsd < 0 ||
        countedDropUsd < 0
      ) {
        return res.status(400).json({
          success: false,
          error: 'Expected Drop And Counted Drop Must Be Valid Non-Negative Amounts',
        });
      }
      if (![expectedTableDropUsd, countedDropUsd, tableOpenersUsd, tableClosersUsd, fillsUsd, creditsUsd].every(boundedMoney)) {
        return res.status(400).json({
          success: false,
          code: 'AMOUNT_OUT_OF_RANGE',
          error: 'Drop Amounts Must Be Between Zero And The Room Maximum',
        });
      }

      const calc = reconcileDropBox({
        expectedTableDropUsd,
        countedDropUsd,
        tableOpenersUsd,
        tableClosersUsd,
        fillsUsd,
        creditsUsd,
        toleranceUsd,
      });

      let managerSignoffVerified = false;
      let managerSignoffActor = null;

      if (calc.requiresManagerSignoff) {
        if (!String(managerPinInput || '').trim()) {
          return res.status(403).json({
            success: false,
            error: 'Manager PIN Required For Drop Variance Above Tolerance',
            code: 'MANAGER_PIN_REQUIRED',
            data: { reconciliation: calc },
          });
        }

        const pinCheck = await verifyManagerPin(supabase, venue_id, managerPinInput, staff);
        if (!pinCheck.verified) {
          if (pinCheck.refusal?.retryAfter) res.setHeader('Retry-After', pinCheck.refusal.retryAfter);
          return res.status(pinCheck.refusal ? pinCheck.refusal.status : 403).json({
            success: false,
            error: pinCheck.error || 'Invalid Manager PIN',
            code: pinCheck.refusal ? pinCheck.refusal.code : 'INVALID_MANAGER_PIN',
          });
        }
        if (isSameStaffPerson(staff, pinCheck)) {
          return res.status(403).json({
            success: false,
            code: 'CO_SIGNER_IS_REQUESTER',
            error: 'A Different Manager Must Co-Sign This Action',
          });
        }

        managerSignoffVerified = true;
        managerSignoffActor = pinCheck.actorName;
      }

      const rawTable = body.table_number ?? body.tableNumber;
      const parsedTable =
        rawTable !== undefined && rawTable !== null && String(rawTable).trim() !== ''
          ? parseInt(rawTable, 10)
          : null;
      const cleanShift = typeof body.shift_label === 'string'
        ? body.shift_label.trim().slice(0, 60)
        : typeof body.shiftLabel === 'string'
          ? body.shiftLabel.trim().slice(0, 60)
          : 'Main Shift';

      const recordId = crypto.randomUUID();
      const savedDrop = {
        id: recordId,
        venue_id,
        business_date: businessDate,
        table_number: Number.isFinite(parsedTable) && parsedTable > 0 ? parsedTable : null,
        shift_label: cleanShift || 'Main Shift',
        expected_table_drop_usd: calc.expectedTableDropUsd,
        counted_drop_usd: calc.countedDropUsd,
        table_openers_usd: calc.tableOpenersUsd,
        table_closers_usd: calc.tableClosersUsd,
        fills_usd: calc.fillsUsd,
        credits_usd: calc.creditsUsd,
        tolerance_usd: calc.toleranceUsd,
        net_table_chip_delta: calc.netTableChipDelta,
        variance_usd: calc.varianceUsd,
        abs_variance_usd: calc.absVarianceUsd,
        status: calc.status,
        within_tolerance: calc.withinTolerance,
        requires_manager_signoff: calc.requiresManagerSignoff,
        manager_signoff_verified: managerSignoffVerified,
        manager_signoff_actor: managerSignoffActor,
        note: cleanNote,
        recorded_by: actor,
        created_at: nowIso,
      };

      nextDrops = [savedDrop, ...nextDrops].slice(0, MAX_DROP_RECONCILIATIONS);

      auditAction = 'drop_box_reconciled';
      auditTargetType = 'drop_box_reconciliation';
      auditTargetId = recordId;
      auditTargetName = savedDrop.table_number
        ? `Table ${savedDrop.table_number} Drop Box`
        : 'Room Drop Box';
      auditMetadata = {
        business_date: businessDate,
        table_number: savedDrop.table_number,
        expected_table_drop_usd: calc.expectedTableDropUsd,
        counted_drop_usd: calc.countedDropUsd,
        variance_usd: calc.varianceUsd,
        status: calc.status,
        within_tolerance: calc.withinTolerance,
        requires_manager_signoff: calc.requiresManagerSignoff,
        manager_signoff_verified: managerSignoffVerified,
        manager_signoff_actor: managerSignoffActor,
        note: cleanNote || null,
      };

      const markerAgeing = computeMarkerAgeing(nextMarkers);
      const vaultBalance = calculateVaultBalance({
        chipCounts: nextVaultState.chip_counts,
        cashBillsUsd: nextVaultState.cash_bills_usd,
        markerReceivablesUsd: markerAgeing.totalOutstandingUsd,
      });

      responseExtras = {
        reconciliation: savedDrop,
        calculation: calc,
        drop_reconciliations: nextDrops,
        vault_balance: vaultBalance,
        marker_ageing: markerAgeing,
      };
    } else if (action === 'issue_marker') {
      const rawPlayerName = String(body.player_name ?? body.playerName ?? '').trim().slice(0, 120);
      if (!rawPlayerName) {
        return res.status(400).json({
          success: false,
          error: 'Player Name Required',
        });
      }

      const rawMemberId = body.member_id ?? body.memberId ?? null;
      const hasClientLimit =
        body.member_limit_usd !== undefined || body.memberLimitUsd !== undefined;
      const rawClientLimit = hasClientLimit
        ? Number(body.member_limit_usd ?? body.memberLimitUsd)
        : null;
      const requestedAmountUsd = Number(
        body.requested_amount_usd ?? body.requestedAmountUsd ?? body.amount_usd ?? body.amount ?? 0
      );
      if (hasClientLimit && !boundedMoney(rawClientLimit)) {
        return res.status(400).json({
          success: false,
          code: 'AMOUNT_OUT_OF_RANGE',
          error: 'Credit Limit Must Be Between Zero And The Room Maximum',
        });
      }
      if (Number.isFinite(requestedAmountUsd) && requestedAmountUsd > MAX_MARKER_AMOUNT_USD) {
        return res.status(400).json({
          success: false,
          code: 'MARKER_AMOUNT_TOO_LARGE',
          error: 'Marker Amount Exceeds The Per-Marker Maximum',
        });
      }
      if (nextMarkers.filter(isOpenMarker).length >= MAX_OPEN_MARKERS) {
        return res.status(409).json({
          success: false,
          code: 'OPEN_MARKER_LIMIT',
          error: 'The Room Has Reached Its Open Marker Limit, Settle Markers Before Issuing More',
        });
      }

      // R6-1: Validate supplied member_id against commander_members scoped to venue_id,
      // resolve canonical member_id/name even when omitted, and fail-closed on banned,
      // suspended, self-excluded, or unreadable responsible-gaming status.
      const patronCheck = await resolveAndCheckMarkerPatron(supabase, {
        venueId: venue_id,
        rawMemberId,
        rawPlayerName,
        existingMarkers: nextMarkers,
        tcConfig: currentTcConfig,
      });
      if (patronCheck.error) {
        return res.status(patronCheck.error.status).json({
          success: false,
          code: patronCheck.error.code,
          error: patronCheck.error.message,
        });
      }
      // memberId: the strictest same-name candidate, used for caps and
      // exposure only (fail closed). linkedMemberId: the member this marker is
      // attributed to, set only when the cashier selected that member. A typed
      // name never attributes a marker to a member (2026-12-17; it used to
      // link the marker to whichever same-name member sorted first).
      const memberId = patronCheck.canonicalMemberId;
      const playerName = patronCheck.canonicalPlayerName;
      const linkedMemberId = patronCheck.verifiedMemberId || null;

      // 2026-12-08 (wave 2): the amount above which a manager PIN is needed
      // came from the request, so it could be raised past any marker. A
      // request may only lower it below the platform threshold.
      const requestedSignoffThresholdUsd =
        body.dual_signoff_threshold_usd !== undefined || body.dualSignoffThresholdUsd !== undefined
          ? Number(body.dual_signoff_threshold_usd ?? body.dualSignoffThresholdUsd)
          : NaN;
      const dualSignoffThresholdUsd =
        Number.isFinite(requestedSignoffThresholdUsd) && requestedSignoffThresholdUsd >= 0
          ? Math.min(requestedSignoffThresholdUsd, DEFAULT_MARKER_DUAL_SIGNOFF_USD)
          : DEFAULT_MARKER_DUAL_SIGNOFF_USD;

      const ledgerOutstandingUsd = findPlayerOutstandingUsd(
        nextMarkers,
        memberId,
        playerName,
        rawPlayerName !== playerName ? [rawPlayerName] : []
      );
      const explicitOutstanding = Number(
        body.current_outstanding_usd ?? body.currentOutstandingUsd
      );
      const currentOutstandingUsd =
        ledgerOutstandingUsd > 0
          ? ledgerOutstandingUsd
          : Number.isFinite(explicitOutstanding) && explicitOutstanding >= 0
            ? roundMoney(explicitOutstanding)
            : 0;

      // R6-1: Compute the authoritative server-side credit cap from the member's
      // server-stored limit or venue marker policy. A client may tighten the cap
      // (lower member_limit_usd) but can NEVER silently raise it above server policy
      // without a verified second-person manager override PIN (and never above
      // venueHardMaxLimitUsd).
      const serverLimitPolicy = resolveServerMarkerLimit(currentTcConfig, memberId, playerName);
      const clientRequestedLimitUsd = hasClientLimit
        ? roundMoney(rawClientLimit)
        : serverLimitPolicy.serverPolicyLimitUsd;
      const baseEffectiveLimitUsd = roundMoney(
        Math.min(clientRequestedLimitUsd, serverLimitPolicy.serverPolicyLimitUsd)
      );
      const maxOverridableLimitUsd = roundMoney(
        Math.min(clientRequestedLimitUsd, serverLimitPolicy.venueHardMaxLimitUsd)
      );
      const cleanRequestedAmount = Number.isFinite(requestedAmountUsd)
        ? roundMoney(requestedAmountUsd)
        : NaN;
      const projectedOutstandingUsd = Number.isFinite(cleanRequestedAmount)
        ? roundMoney(currentOutstandingUsd + cleanRequestedAmount)
        : NaN;

      const requiresCreditLimitOverride =
        Number.isFinite(cleanRequestedAmount) &&
        cleanRequestedAmount > 0 &&
        projectedOutstandingUsd > baseEffectiveLimitUsd &&
        clientRequestedLimitUsd > serverLimitPolicy.serverPolicyLimitUsd &&
        projectedOutstandingUsd <= maxOverridableLimitUsd;

      const authoritativeLimitUsd = requiresCreditLimitOverride
        ? maxOverridableLimitUsd
        : baseEffectiveLimitUsd;

      const evaluation = evaluateMarkerRequest({
        memberLimitUsd: authoritativeLimitUsd,
        currentOutstandingUsd,
        requestedAmountUsd,
        dualSignoffThresholdUsd,
      });

      if (!evaluation.allowed) {
        return res.status(400).json({
          success: false,
          error:
            evaluation.code === 'CREDIT_LIMIT_EXCEEDED'
              ? 'Marker Request Exceeds Player Credit Limit'
              : 'Valid Marker Amount Required',
          code: evaluation.code,
          data: {
            evaluation,
            server_policy_limit_usd: serverLimitPolicy.serverPolicyLimitUsd,
          },
        });
      }

      const requiresManagerApproval = evaluation.requiresManagerPin || requiresCreditLimitOverride;
      let managerPinVerified = false;
      let managerPinActor = null;
      let managerPinStaffId = null;

      if (requiresManagerApproval) {
        if (!String(managerPinInput || '').trim()) {
          return res.status(403).json({
            success: false,
            error: requiresCreditLimitOverride
              ? 'Manager Override PIN Required To Exceed Server Credit Limit'
              : 'Manager PIN Required For Marker At Or Above Threshold',
            code: 'MANAGER_PIN_REQUIRED',
            data: {
              evaluation: { ...evaluation, requiresManagerPin: true },
              server_policy_limit_usd: serverLimitPolicy.serverPolicyLimitUsd,
              requires_credit_limit_override: requiresCreditLimitOverride,
            },
          });
        }

        const pinCheck = await verifyManagerPin(supabase, venue_id, managerPinInput, staff);
        if (!pinCheck.verified) {
          if (pinCheck.refusal?.retryAfter) res.setHeader('Retry-After', pinCheck.refusal.retryAfter);
          return res.status(pinCheck.refusal ? pinCheck.refusal.status : 403).json({
            success: false,
            error: pinCheck.error || 'Invalid Manager PIN',
            code: pinCheck.refusal ? pinCheck.refusal.code : 'INVALID_MANAGER_PIN',
          });
        }

        if (isSameStaffPerson(staff, pinCheck)) {
          return res.status(403).json({
            success: false,
            code: 'CO_SIGNER_IS_REQUESTER',
            error: 'A Different Manager Must Co-Sign This Action',
          });
        }

        managerPinVerified = true;
        managerPinActor = pinCheck.actorName;
        managerPinStaffId = pinCheck.staffId;
      }

      const markerId = crypto.randomUUID();
      const savedMarker = {
        id: markerId,
        marker_number: buildMarkerNumber(),
        venue_id,
        member_id: linkedMemberId ? String(linkedMemberId) : null,
        member_link: linkedMemberId ? 'member_id' : 'name_only',
        player_name: playerName,
        member_limit_usd: evaluation.memberLimitUsd,
        server_policy_limit_usd: serverLimitPolicy.serverPolicyLimitUsd,
        credit_limit_override: requiresCreditLimitOverride,
        amount_usd: evaluation.requestedAmountUsd,
        repaid_usd: 0,
        remaining_usd: evaluation.requestedAmountUsd,
        status: 'active',
        business_date: businessDate,
        issued_at: nowIso,
        issued_by: actor,
        paid_at: null,
        updated_at: nowIso,
        requires_manager_pin: requiresManagerApproval,
        manager_pin_verified: managerPinVerified,
        manager_pin_actor: managerPinActor,
        manager_pin_staff_id: managerPinStaffId,
        note: cleanNote,
        repayments: [],
      };

      nextMarkers = trimMarkerLedger([savedMarker, ...nextMarkers]);

      const markerAgeing = computeMarkerAgeing(nextMarkers);
      const vaultBalance = calculateVaultBalance({
        chipCounts: nextVaultState.chip_counts,
        cashBillsUsd: nextVaultState.cash_bills_usd,
        markerReceivablesUsd: markerAgeing.totalOutstandingUsd,
      });

      auditAction = 'player_marker_issued';
      auditTargetType = 'player_marker';
      auditTargetId = markerId;
      auditTargetName = `${savedMarker.marker_number} - ${playerName}`;
      auditMetadata = {
        business_date: businessDate,
        marker_number: savedMarker.marker_number,
        member_id: savedMarker.member_id,
        member_link: savedMarker.member_link,
        player_name: playerName,
        member_limit_usd: savedMarker.member_limit_usd,
        server_policy_limit_usd: savedMarker.server_policy_limit_usd,
        credit_limit_override: requiresCreditLimitOverride,
        amount_usd: savedMarker.amount_usd,
        new_outstanding_usd: evaluation.newOutstandingUsd,
        requires_manager_pin: requiresManagerApproval,
        manager_pin_verified: managerPinVerified,
        manager_pin_actor: managerPinActor,
        manager_pin_staff_id: managerPinStaffId,
        note: cleanNote || null,
      };

      responseExtras = {
        marker: savedMarker,
        evaluation,
        player_markers: nextMarkers,
        marker_ageing: markerAgeing,
        vault_balance: vaultBalance,
      };
    } else if (action === 'repay_marker') {
      const markerId = String(body.marker_id ?? body.markerId ?? '').trim();
      if (!markerId) {
        return res.status(400).json({
          success: false,
          error: 'Marker ID Required',
        });
      }

      const idx = nextMarkers.findIndex((m) => String(m.id) === markerId);
      if (idx < 0) {
        return res.status(404).json({
          success: false,
          error: 'Player Marker Not Found',
        });
      }

      const existing = nextMarkers[idx];
      const existingStatus = String(existing.status || 'active').toLowerCase();
      const existingRemaining = roundMoney(Number(existing.remaining_usd ?? 0));

      // A marker tied to no member carries a name only. Money is taken against
      // it only after the cashier says they confirmed whose marker it is.
      const nameOnlyMarker = !normalizeIdentityToken(existing.member_id);
      const identityConfirmed = body.identity_confirmed === true;
      if (nameOnlyMarker && !identityConfirmed) {
        return res.status(409).json({
          success: false,
          code: 'IDENTITY_CONFIRMATION_REQUIRED',
          error: 'This Marker Has A Name Only. Confirm The Player\'s Identity Before Recording A Repayment.',
        });
      }

      if (existingStatus === 'paid' || existingRemaining <= 0) {
        return res.status(400).json({
          success: false,
          error: 'Player Marker Already Paid',
        });
      }

      const rawRepay = Number(
        body.amount_usd ?? body.repayment_amount_usd ?? body.repaymentAmountUsd ?? body.amount ?? 0
      );
      const repayAmount = roundMoney(rawRepay);

      if (!Number.isFinite(rawRepay) || repayAmount <= 0) {
        return res.status(400).json({
          success: false,
          error: 'Valid Repayment Amount Required',
        });
      }

      if (repayAmount > existingRemaining) {
        return res.status(400).json({
          success: false,
          error: 'Repayment Amount Exceeds Remaining Marker Balance',
        });
      }

      const rawMethod = String(body.payment_method ?? body.paymentMethod ?? 'cash').trim().toLowerCase();
      const paymentMethod = VALID_PAYMENT_METHODS.has(rawMethod) ? rawMethod : 'cash';

      const newRepaidUsd = roundMoney(Number(existing.repaid_usd || 0) + repayAmount);
      const newRemainingUsd = roundMoney(Math.max(0, existingRemaining - repayAmount));
      const newStatus = newRemainingUsd === 0 ? 'paid' : 'active';

      const repaymentEntry = {
        id: crypto.randomUUID(),
        amount_usd: repayAmount,
        payment_method: paymentMethod,
        business_date: businessDate,
        recorded_by: actor,
        recorded_at: nowIso,
        note: cleanNote,
        ...(nameOnlyMarker ? { identity_confirmed_by: actor } : {}),
      };

      const updatedMarker = {
        ...existing,
        repaid_usd: newRepaidUsd,
        remaining_usd: newRemainingUsd,
        status: newStatus,
        paid_at: newStatus === 'paid' ? nowIso : null,
        updated_at: nowIso,
        repayments: [...(Array.isArray(existing.repayments) ? existing.repayments : []), repaymentEntry],
      };

      nextMarkers[idx] = updatedMarker;

      const markerAgeing = computeMarkerAgeing(nextMarkers);
      const vaultBalance = calculateVaultBalance({
        chipCounts: nextVaultState.chip_counts,
        cashBillsUsd: nextVaultState.cash_bills_usd,
        markerReceivablesUsd: markerAgeing.totalOutstandingUsd,
      });

      auditAction = newStatus === 'paid' ? 'player_marker_paid' : 'player_marker_repayment';
      auditTargetType = 'player_marker';
      auditTargetId = String(updatedMarker.id);
      auditTargetName = `${updatedMarker.marker_number || 'Marker'} - ${updatedMarker.player_name}`;
      auditMetadata = {
        business_date: businessDate,
        marker_number: updatedMarker.marker_number,
        player_name: updatedMarker.player_name,
        member_id: updatedMarker.member_id || null,
        identity_confirmed_by_cashier: nameOnlyMarker,
        repayment_usd: repayAmount,
        payment_method: paymentMethod,
        repaid_usd: newRepaidUsd,
        remaining_usd: newRemainingUsd,
        status: newStatus,
        note: cleanNote || null,
      };

      responseExtras = {
        marker: updatedMarker,
        repayment: repaymentEntry,
        player_markers: nextMarkers,
        marker_ageing: markerAgeing,
        vault_balance: vaultBalance,
      };
    } else {
      return res.status(400).json({
        success: false,
        error: 'Invalid Vault Or Marker Action',
      });
    }

    const entryHash = computeAuditEntryHash(
      {
        venue_id,
        action: auditAction,
        target_type: auditTargetType,
        target_id: auditTargetId,
        actor,
        recorded_at: nowIso,
        metadata: auditMetadata,
      },
      previousAuditHash
    );

    if (action === 'update_vault') {
      nextVaultState = { ...nextVaultState, last_audit_hash: entryHash };
      responseExtras.vault_state = nextVaultState;
    } else if (action === 'reconcile_drop' && nextDrops[0]) {
      nextDrops[0] = { ...nextDrops[0], audit_hash: entryHash };
      responseExtras.reconciliation = nextDrops[0];
      responseExtras.drop_reconciliations = nextDrops;
    } else if (action === 'issue_marker' && nextMarkers[0]) {
      nextMarkers[0] = { ...nextMarkers[0], audit_hash: entryHash };
      responseExtras.marker = nextMarkers[0];
      responseExtras.player_markers = nextMarkers;
    } else if (action === 'repay_marker' && responseExtras.marker) {
      const mIdx = nextMarkers.findIndex((m) => String(m.id) === String(responseExtras.marker.id));
      if (mIdx >= 0) {
        nextMarkers[mIdx] = { ...nextMarkers[mIdx], audit_hash: entryHash };
        responseExtras.marker = nextMarkers[mIdx];
        responseExtras.player_markers = nextMarkers;
      }
    }

    // 2026-12-10 (lanes CMD-C, CMD-RPC): the vault count, every marker,
    // every repayment and the audit head hash are written together, onto the
    // version that was read only (they were computed from it). One patch of
    // tc_config under the row lock: all four land or none, and a save that
    // lost the race writes nothing and says so (a marker handed out, or a
    // repayment taken, can no longer vanish or fork the hash chain).
    const saved = await patchDeskKeyIfUnchanged(supabase, {
      venueId: venue_id,
      readRow: settingsRow || null,
      path: ['tc_config'],
      value: {
        ...currentTcConfig,
        vault_state: nextVaultState,
        drop_reconciliations: nextDrops,
        player_markers: nextMarkers,
        vault_audit_head_hash: entryHash,
      },
      updatedBy: staff.id || null,
    });
    if (saved.conflict) {
      return res.status(409).json(DESK_CONFLICT_BODY);
    }
    const upsertErr = saved.error || null;

    if (upsertErr) {
      console.error('[Vault Markers] Upsert settings error:', upsertErr.message || upsertErr);
      reportApiError(upsertErr, req);
      return res.status(500).json({ success: false, error: 'Database Error' });
    }

    await logVaultAudit(supabase, {
      venueId: venue_id,
      staff,
      actorName: actor,
      action: auditAction,
      targetType: auditTargetType,
      targetId: auditTargetId,
      targetName: auditTargetName,
      previousHash: previousAuditHash,
      entryHash,
      metadata: auditMetadata,
    });

    return res.status(200).json({
      success: true,
      data: {
        venue_id,
        business_date: businessDate,
        audit_hash: entryHash,
        vault_state: nextVaultState,
        drop_reconciliations: nextDrops,
        player_markers: nextMarkers,
        ...responseExtras,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (loggingErr) {
      console.error('[Vault Markers] Report error failed:', loggingErr?.message || loggingErr);
    }
    console.error('[API Error] Vault Markers:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}

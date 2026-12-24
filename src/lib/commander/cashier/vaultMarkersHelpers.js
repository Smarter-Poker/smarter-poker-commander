/**
 * Cage Vault & VIP Marker Validation, Sanitization & Exclusion Helpers
 * Extracted from `pages/api/cashier/vault-markers.js` (Phase 3 decomposition).
 */
import crypto from 'node:crypto';
import {
  DEFAULT_VAULT_DENOMINATIONS,
  DEFAULT_DROP_TOLERANCE_USD,
  DEFAULT_MARKER_DUAL_SIGNOFF_USD,
  calculateVaultBalance,
  computeMarkerAgeing,
} from '../cageVault';
import {
  evaluateMemberExclusionRecord,
  exclusionAppliesToVenue,
  checkPlayerSelfExclusion,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../selfExclusionGuard';

export const MAX_DROP_RECONCILIATIONS = 200;
export const MAX_PLAYER_MARKERS = 500;
export const MAX_MONEY_USD = 50000000;
export const MAX_MARKER_AMOUNT_USD = 1000000;
export const MAX_OPEN_MARKERS = MAX_PLAYER_MARKERS;
export const DEFAULT_MEMBER_MARKER_LIMIT_USD = 5000;

export const MEMBER_SELECT_COLUMNS =
  'id, venue_id, user_id, first_name, last_name, phone, email, membership_status, membership_active, notes';

export const EXCLUSION_SELECT_COLUMNS =
  'id, member_id, player_id, venue_id, exclusion_type, exclusion_status, scope, reason, expires_at, lifted_at';

export const VALID_PAYMENT_METHODS = new Set(['cash', 'chips', 'wire', 'check']);
export const MANAGER_SIGNOFF_ROLES = new Set(['owner', 'manager', 'admin']);
const VALID_DENOM_KEYS = new Set(DEFAULT_VAULT_DENOMINATIONS.map((d) => String(d.denom)));
const GLOBAL_EXCLUSION_SCOPES = new Set(['network', 'global', 'all']);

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

export function boundedMoney(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= MAX_MONEY_USD;
}

export function normalizeIdentityToken(value) {
  if (value === undefined || value === null) return '';
  return String(value).trim().toLowerCase();
}

export function escapeIlikeLiteral(value) {
  return String(value || '').replace(/[\\%_]/g, '\\$&');
}

export function exclusionAppliesToVenueOrGlobal(row, venueId) {
  if (!row) return false;
  const scope = String(row.scope || '').trim().toLowerCase();
  if (GLOBAL_EXCLUSION_SCOPES.has(scope)) return true;
  if (!scope && (row.venue_id === null || row.venue_id === undefined || row.venue_id === '')) {
    return true;
  }
  return exclusionAppliesToVenue(row, venueId);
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
      .filter(Boolean),
  );
  const coIds = new Set(
    [pinCheck?.staffId, pinCheck?.userId, pinCheck?.linkedUserId]
      .map(normalizeIdentityToken)
      .filter(Boolean),
  );

  if (reqIds.size === 0 || coIds.size === 0) {
    return true;
  }

  for (const id of reqIds) {
    if (coIds.has(id)) return true;
  }
  return false;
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
    if (!isOpenMarker(markers[i])) {
      keep[i] = false;
      excess -= 1;
    }
  }
  return markers.filter((_, i) => keep[i]);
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

export function buildMarkerNumber() {
  const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `MRK-${suffix}`;
}

export async function fetchVenueMemberById(supabase, venueId, rawId) {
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

/**
 * Evaluates member status, note tags, `commander_self_exclusions` (player_id + member_id),
 * and phone/email cross-row self-exclusion checks across all candidate members.
 * Fails closed with 503 on any DB error.
 */
export async function evaluateCandidateMemberExclusions(
  supabase,
  { venueId, candidateMembers, extraLinkedIds, nowMs = Date.now() },
) {
  for (const candidate of candidateMembers) {
    if (candidate?.is_self_excluded === true) {
      return {
        status: 403,
        code: 'PLAYER_SELF_EXCLUDED',
        message: 'Active Self-Exclusion On File',
      };
    }
    const memberVerdict = evaluateMemberExclusionRecord({ member: candidate, nowMs });
    if (memberVerdict.excluded) {
      return {
        status: 403,
        code: 'PLAYER_SELF_EXCLUDED',
        message: memberVerdict.reason || 'Player Is Excluded From Marker Issuance',
      };
    }
  }

  const uniqueMemberIds = Array.from(
    new Set(
      [
        ...candidateMembers.map((m) => (m?.id !== undefined && m?.id !== null ? String(m.id).trim() : '')),
        ...extraLinkedIds,
      ].filter(Boolean),
    ),
  );
  const uniquePlayerIds = Array.from(
    new Set(
      [
        ...uniqueMemberIds,
        ...candidateMembers.map((m) =>
          m?.user_id !== undefined && m?.user_id !== null ? String(m.user_id).trim() : '',
        ),
      ].filter(Boolean),
    ),
  );

  const exclusionQueries = [];
  if (uniquePlayerIds.length > 0) {
    exclusionQueries.push(
      supabase
        .from('commander_self_exclusions')
        .select(EXCLUSION_SELECT_COLUMNS)
        .in('player_id', uniquePlayerIds)
        .is('lifted_at', null)
        .limit(50),
    );
  }
  if (uniqueMemberIds.length > 0) {
    exclusionQueries.push(
      supabase
        .from('commander_self_exclusions')
        .select(EXCLUSION_SELECT_COLUMNS)
        .in('member_id', uniqueMemberIds)
        .is('lifted_at', null)
        .limit(50),
    );
  }

  if (exclusionQueries.length > 0) {
    try {
      const results = await Promise.all(exclusionQueries);
      for (const res of results) {
        if (res?.error) {
          console.warn('[Vault Markers] Self-exclusion lookup error:', res.error.message || res.error);
          return {
            status: 503,
            code: 'EXCLUSION_CHECK_UNAVAILABLE',
            message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
          };
        }
        for (const row of Array.isArray(res?.data) ? res.data : []) {
          if (!exclusionAppliesToVenueOrGlobal(row, venueId)) continue;
          const verdict = evaluateMemberExclusionRecord({ exclusionRow: row, nowMs });
          if (verdict.excluded) {
            return {
              status: 403,
              code: 'PLAYER_SELF_EXCLUDED',
              message: verdict.reason || 'Active Self-Exclusion On File',
            };
          }
        }
      }
    } catch (err) {
      console.warn('[Vault Markers] Self-exclusion evaluation error:', err?.message || err);
      return {
        status: 503,
        code: 'EXCLUSION_CHECK_UNAVAILABLE',
        message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
      };
    }
  }

  const uniquePhones = Array.from(
    new Set(candidateMembers.map((m) => (m?.phone ? String(m.phone).trim() : '')).filter(Boolean)),
  );
  const uniqueEmails = Array.from(
    new Set(candidateMembers.map((m) => (m?.email ? String(m.email).trim() : '')).filter(Boolean)),
  );
  for (const playerPhone of uniquePhones) {
    const phoneVerdict = await checkPlayerSelfExclusion(supabase, { venueId, playerPhone });
    if (phoneVerdict.excluded) {
      return {
        status: 403,
        code: 'PLAYER_SELF_EXCLUDED',
        message: phoneVerdict.reason || 'Active Self-Exclusion On File',
      };
    }
    if (phoneVerdict.unavailable) {
      return {
        status: 503,
        code: 'EXCLUSION_CHECK_UNAVAILABLE',
        message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
      };
    }
  }
  for (const playerEmail of uniqueEmails) {
    const emailVerdict = await checkPlayerSelfExclusion(supabase, { venueId, playerEmail });
    if (emailVerdict.excluded) {
      return {
        status: 403,
        code: 'PLAYER_SELF_EXCLUDED',
        message: emailVerdict.reason || 'Active Self-Exclusion On File',
      };
    }
    if (emailVerdict.unavailable) {
      return {
        status: 503,
        code: 'EXCLUSION_CHECK_UNAVAILABLE',
        message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
      };
    }
  }

  return null;
}

export function extractVaultDeskState(settingsRow) {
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

  return {
    currentTcConfig,
    currentVaultState,
    currentDrops,
    currentMarkers,
    previousAuditHash,
  };
}

export function buildVaultGetPayload({
  venue_id,
  businessDate,
  currentVaultState,
  currentDrops,
  currentMarkers,
  defaultMemberLimitUsd,
}) {
  const markerAgeing = computeMarkerAgeing(currentMarkers);
  const vaultBalance = calculateVaultBalance({
    chipCounts: currentVaultState.chip_counts,
    cashBillsUsd: currentVaultState.cash_bills_usd,
    markerReceivablesUsd: markerAgeing.totalOutstandingUsd,
  });

  const sortedDrops = [...currentDrops].sort(
    (a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime(),
  );
  const sortedMarkers = [...currentMarkers].sort(
    (a, b) => new Date(b.issued_at || b.created_at || 0).getTime() - new Date(a.issued_at || a.created_at || 0).getTime(),
  );

  return {
    venue_id,
    business_date: businessDate,
    vault_state: currentVaultState,
    vault_balance: vaultBalance,
    drop_reconciliations: sortedDrops,
    player_markers: sortedMarkers,
    marker_ageing: markerAgeing,
    default_denominations: DEFAULT_VAULT_DENOMINATIONS,
    default_member_limit_usd: defaultMemberLimitUsd,
    dual_signoff_threshold_usd: DEFAULT_MARKER_DUAL_SIGNOFF_USD,
    drop_tolerance_usd: DEFAULT_DROP_TOLERANCE_USD,
  };
}

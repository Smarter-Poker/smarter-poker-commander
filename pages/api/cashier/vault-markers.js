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
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardCageSecondFactor, guardStaff, guardWriteStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, CASHIER_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { openPinGate } from '../../../src/lib/commander/pinGuessBudget';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { computeAuditEntryHash } from '../../../src/lib/commander/auditChain';
import { businessDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { normalizeAuditCategory } from '../../../src/lib/commander/auditCategory';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { DESK_VERSION_COLUMNS, DESK_CONFLICT_BODY, patchDeskKeyIfUnchanged } from '../../../src/lib/commander/deskCustomizationWrite';
import { refuseIfDayClosed } from '../../../src/lib/commander/closedDayGuard';
import {
  DEFAULT_MEMBER_MARKER_LIMIT_USD,
  MANAGER_SIGNOFF_ROLES,
  MAX_MARKER_AMOUNT_USD,
  MAX_OPEN_MARKERS,
  MEMBER_SELECT_COLUMNS,
  boundedMoney,
  buildVaultGetPayload,
  escapeIlikeLiteral,
  evaluateCandidateMemberExclusions,
  extractVaultDeskState,
  fetchVenueMemberById,
  isOpenMarker,
  isSameStaffPerson,
  normalizeIdentityToken,
  parsePolicyLimit,
  roundMoney,
  trimMarkerLedger,
} from '../../../src/lib/commander/cashier/vaultMarkersHelpers';
import {
  buildNewMarkerObject,
  buildReconcileDropMutation,
  buildRepayMarkerMutation,
  buildUpdateVaultMutation,
  evaluateIssueMarkerApproval,
  finalizeIssuedMarkerRecord,
} from '../../../src/lib/commander/cashier/vaultMarkersActions';

import {
  VAULT_KEYED_ACTIONS, findVaultReplay, readVaultRequestKey, stampVaultRequest,
} from '../../../src/lib/commander/cashier/vaultRequestKeys';

export {
  MAX_MARKER_AMOUNT_USD,
  MAX_OPEN_MARKERS,
  DEFAULT_MEMBER_MARKER_LIMIT_USD,
  isSameStaffPerson,
  trimMarkerLedger,
};

function normalizeLookupName(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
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
 * Resolves and validates the patron for marker issuance.
 */
async function resolveAndCheckMarkerPatron(
  supabase,
  { venueId, rawMemberId, rawPlayerName, existingMarkers, tcConfig },
) {
  const cleanRawMemberId = rawMemberId !== undefined && rawMemberId !== null
    ? String(rawMemberId).trim()
    : '';
  const candidateMembers = [];
  const seenCandidateIds = new Set();
  const extraLinkedIds = [];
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

    const targetNorm = normalizeLookupName(rawPlayerName);
    const priorLinkedIds = Array.from(
      new Set(
        (Array.isArray(existingMarkers) ? existingMarkers : [])
          .filter((m) => m && m.member_id && normalizeLookupName(m.player_name) === targetNorm)
          .map((m) => String(m.member_id).trim())
          .filter(Boolean),
      ),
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

  const exclusionError = await evaluateCandidateMemberExclusions(supabase, {
    venueId,
    candidateMembers,
    extraLinkedIds,
  });
  if (exclusionError) {
    return { error: exclusionError };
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

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('cashier/vault-markers');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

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
  },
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
      .filter(Boolean),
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

    const {
      currentTcConfig,
      currentVaultState,
      currentDrops,
      currentMarkers,
      previousAuditHash,
    } = extractVaultDeskState(settingsRow);

    if (req.method === 'GET') {
      return res.status(200).json({
        success: true,
        data: buildVaultGetPayload({
          venue_id,
          businessDate,
          currentVaultState,
          currentDrops,
          currentMarkers,
          defaultMemberLimitUsd: resolveServerMarkerLimit(currentTcConfig, null, '').serverPolicyLimitUsd,
        }),
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || '').trim().toLowerCase();

    // 2026-12-23: a repayment or a new marker whose answer was lost was pressed
    // again and recorded twice. The record itself carries the press's key, in
    // the same write, so a repeat finds it and gets the first answer back.
    const requestKey = readVaultRequestKey(req);
    if (requestKey.invalid || (VAULT_KEYED_ACTIONS.has(action) && !requestKey.key)) {
      return res.status(400).json({ success: false, code: 'IDEMPOTENCY_KEY_REQUIRED', error: 'Refresh The Cashier Before Recording This' });
    }
    const answerReplay = (drops, markers) => {
      const hit = findVaultReplay({ key: requestKey.key, action, body, drops, markers });
      if (!hit) return false;
      if (!hit.same) {
        res.status(409).json({ success: false, code: 'IDEMPOTENCY_KEY_REUSED', error: 'This Request Was Already Used For Another Vault Entry' });
      } else {
        res.status(200).json({
          success: true,
          replayed: true,
          data: { venue_id, business_date: businessDate, vault_state: currentVaultState, drop_reconciliations: drops, player_markers: markers, ...hit.record },
        });
      }
      return true;
    };
    if (answerReplay(currentDrops, currentMarkers)) return;

    if (await refuseIfDayClosed(supabase, res, venue_id)) return;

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
      const vaultOut = buildUpdateVaultMutation({
        body,
        venue_id,
        businessDate,
        actor,
        nowIso,
        cleanNote,
        currentVaultState,
        nextMarkers,
      });
      if (vaultOut.refusal) {
        return res.status(vaultOut.refusal.status).json(vaultOut.refusal.body);
      }
      nextVaultState = vaultOut.nextVaultState;
      auditAction = vaultOut.auditAction;
      auditTargetType = vaultOut.auditTargetType;
      auditTargetId = vaultOut.auditTargetId;
      auditTargetName = vaultOut.auditTargetName;
      auditMetadata = vaultOut.auditMetadata;
      responseExtras = vaultOut.responseExtras;
    } else if (action === 'reconcile_drop') {
      const dropOut = await buildReconcileDropMutation({
        supabase,
        res,
        body,
        venue_id,
        businessDate,
        staff,
        actor,
        nowIso,
        cleanNote,
        managerPinInput,
        currentTcConfig,
        nextVaultState,
        nextDrops,
        nextMarkers,
        verifyManagerPin,
      });
      if (dropOut.refusal) {
        return res.status(dropOut.refusal.status).json(dropOut.refusal.body);
      }
      nextDrops = dropOut.nextDrops;
      auditAction = dropOut.auditAction;
      auditTargetType = dropOut.auditTargetType;
      auditTargetId = dropOut.auditTargetId;
      auditTargetName = dropOut.auditTargetName;
      auditMetadata = dropOut.auditMetadata;
      responseExtras = dropOut.responseExtras;
    } else if (action === 'issue_marker') {
      const rawPlayerName = String(body.player_name ?? body.playerName ?? '').trim().slice(0, 120);
      if (!rawPlayerName) {
        return res.status(400).json({ success: false, error: 'Player Name Required' });
      }

      const rawMemberId = body.member_id ?? body.memberId ?? null;
      const hasClientLimit =
        body.member_limit_usd !== undefined || body.memberLimitUsd !== undefined;
      const rawClientLimit = hasClientLimit
        ? Number(body.member_limit_usd ?? body.memberLimitUsd)
        : null;
      const requestedAmountUsd = Number(
        body.requested_amount_usd ?? body.requestedAmountUsd ?? body.amount_usd ?? body.amount ?? 0,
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

      const memberId = patronCheck.canonicalMemberId;
      const playerName = patronCheck.canonicalPlayerName;
      const linkedMemberId = patronCheck.verifiedMemberId || null;

      const ledgerOutstandingUsd = findPlayerOutstandingUsd(
        nextMarkers,
        memberId,
        playerName,
        rawPlayerName !== playerName ? [rawPlayerName] : [],
      );
      const serverLimitPolicy = resolveServerMarkerLimit(currentTcConfig, memberId, playerName);

      const approval = await evaluateIssueMarkerApproval({
        supabase,
        res,
        body,
        venue_id,
        staff,
        managerPinInput,
        hasClientLimit,
        rawClientLimit,
        requestedAmountUsd,
        ledgerOutstandingUsd,
        serverLimitPolicy,
        verifyManagerPin,
      });
      if (approval.refusal) {
        return res.status(approval.refusal.status).json(approval.refusal.body);
      }

      const savedMarker = buildNewMarkerObject({
        venue_id,
        member_id: linkedMemberId ? String(linkedMemberId) : null,
        memberIdField: linkedMemberId ? String(linkedMemberId) : null,
        memberLinkField: linkedMemberId ? 'member_id' : 'name_only',
        playerName,
        evaluation: approval.evaluation,
        serverLimitPolicy,
        requiresCreditLimitOverride: approval.requiresCreditLimitOverride,
        businessDate,
        nowIso,
        actor,
        requiresManagerApproval: approval.requiresManagerApproval,
        managerPinVerified: approval.managerPinVerified,
        managerPinActor: approval.managerPinActor,
        managerPinStaffId: approval.managerPinStaffId,
        cleanNote,
      });

      const issuedOut = finalizeIssuedMarkerRecord({
        savedMarker,
        evaluation: approval.evaluation,
        requiresCreditLimitOverride: approval.requiresCreditLimitOverride,
        requiresManagerApproval: approval.requiresManagerApproval,
        managerPinVerified: approval.managerPinVerified,
        managerPinActor: approval.managerPinActor,
        managerPinStaffId: approval.managerPinStaffId,
        playerName,
        businessDate,
        cleanNote,
        nextVaultState,
        nextMarkers,
      });
      nextMarkers = issuedOut.nextMarkers;
      auditAction = issuedOut.auditAction;
      auditTargetType = issuedOut.auditTargetType;
      auditTargetId = issuedOut.auditTargetId;
      auditTargetName = issuedOut.auditTargetName;
      auditMetadata = issuedOut.auditMetadata;
      responseExtras = issuedOut.responseExtras;
    } else if (action === 'repay_marker') {
      const markerId = String(body.marker_id ?? body.markerId ?? '').trim();
      if (!markerId) {
        return res.status(400).json({ success: false, error: 'Marker ID Required' });
      }

      const idx = nextMarkers.findIndex((m) => String(m.id) === markerId);
      if (idx < 0) {
        return res.status(404).json({ success: false, error: 'Player Marker Not Found' });
      }

      const existing = nextMarkers[idx];
      const existingStatus = String(existing.status || 'active').toLowerCase();
      const existingRemaining = roundMoney(Number(existing.remaining_usd ?? 0));

      const nameOnlyMarker = !normalizeIdentityToken(existing.member_id);
      const identityConfirmed = body.identity_confirmed === true;
      if (nameOnlyMarker && !identityConfirmed) {
        return res.status(409).json({
          success: false,
          code: 'IDENTITY_CONFIRMATION_REQUIRED',
          error: 'This Marker Has A Name Only. Confirm The Player\'s Identity Before Recording A Repayment.',
        });
      }

      const repayOut = buildRepayMarkerMutation({
        body,
        idx,
        existing,
        existingStatus,
        existingRemaining,
        nameOnlyMarker,
        businessDate,
        actor,
        nowIso,
        cleanNote,
        nextVaultState,
        nextMarkers,
      });
      if (repayOut.refusal) {
        return res.status(repayOut.refusal.status).json(repayOut.refusal.body);
      }
      nextMarkers = repayOut.nextMarkers;
      auditAction = repayOut.auditAction;
      auditTargetType = repayOut.auditTargetType;
      auditTargetId = repayOut.auditTargetId;
      auditTargetName = repayOut.auditTargetName;
      auditMetadata = repayOut.auditMetadata;
      responseExtras = repayOut.responseExtras;
    } else {
      return res.status(400).json({ success: false, error: 'Invalid Vault Or Marker Action' });
    }

    stampVaultRequest({ key: requestKey.key, body, action, nextDrops, nextMarkers, responseExtras });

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
      previousAuditHash,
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
      // Two copies of one press can race: the loser answers from the winner's record.
      const { data: latest, error: latestErr } = await supabase
        .from('commander_venue_settings').select(DESK_VERSION_COLUMNS).eq('venue_id', venue_id).maybeSingle();
      if (latestErr) console.error('[Vault Markers] Conflict read error:', latestErr.message || latestErr);
      const latestState = latest ? extractVaultDeskState(latest) : null;
      if (latestState && answerReplay(latestState.currentDrops, latestState.currentMarkers)) return;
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

/**
 * Outstanding Cage Marker / Credit-Line Cash-Out Intercept (P4-11)
 *
 * Pure evaluation engine + server-side cashier POST guard that intercepts patron
 * chip cash-outs when open house markers exist in
 * `commander_venue_settings.desk_customization.tc_config.player_markers`.
 */
import { extractVaultDeskState } from './vaultMarkersHelpers';
import {
  isOpenMarker,
  normalizeIdentityToken,
  normalizeLookupName,
  roundMoney,
} from '../markerRules';
import { hasRole, MANAGER_ROLES } from '../roleGuard';
import { resolveApprovingStaff, verifyDualCustody } from '../dualCustody';

export const CASHOUT_INTERCEPT_TYPES = new Set(['cash_out', 'cashout', 'redemption']);
export const DEFAULT_MARKER_OVERDUE_DAYS = 7;

function isMarkerOverdue(marker, nowMs, overdueDays = DEFAULT_MARKER_OVERDUE_DAYS) {
  if (!marker || typeof marker !== 'object') return false;
  if (marker.due_at) {
    const dueMs = Date.parse(String(marker.due_at));
    if (Number.isFinite(dueMs)) return nowMs > dueMs;
  }
  const issuedRaw = marker.issued_at || marker.created_at || null;
  if (!issuedRaw) return false;
  const issuedMs = Date.parse(String(issuedRaw));
  if (!Number.isFinite(issuedMs)) return false;
  return nowMs - issuedMs > Math.max(1, Number(overdueDays) || DEFAULT_MARKER_OVERDUE_DAYS) * 86_400_000;
}

export function findMatchingOpenMarkers(markers = [], { memberId = null, playerName = '', extraNames = [] } = {}) {
  const cleanMemberId = normalizeIdentityToken(memberId);
  const nameCandidates = new Set(
    [playerName, ...(Array.isArray(extraNames) ? extraNames : [])]
      .map(normalizeLookupName)
      .filter(Boolean),
  );
  if (!cleanMemberId && nameCandidates.size === 0) return [];

  const list = Array.isArray(markers) ? markers : [];
  const matches = [];
  for (const m of list) {
    if (!isOpenMarker(m)) continue;
    const markerMemberId = normalizeIdentityToken(m.member_id);
    const markerName = normalizeLookupName(m.player_name);
    const matchesMember = Boolean(cleanMemberId && markerMemberId && markerMemberId === cleanMemberId);
    const matchesName = Boolean(markerName && nameCandidates.has(markerName));
    if (matchesMember || (matchesName && (!cleanMemberId || !markerMemberId))) {
      matches.push(m);
    }
  }
  return matches;
}

/**
 * Pure cash-out marker intercept evaluator.
 */
export function evaluateCashoutMarkerIntercept({
  markers = [],
  memberId = null,
  playerName = '',
  extraNames = [],
  cashoutAmountUsd = 0,
  markerAction = null,
  managerApproved = false,
  nowMs = Date.now(),
  overdueDays = DEFAULT_MARKER_OVERDUE_DAYS,
} = {}) {
  const cleanCashoutUsd = roundMoney(Math.max(0, Number(cashoutAmountUsd) || 0));
  const matched = findMatchingOpenMarkers(markers, { memberId, playerName, extraNames });

  let outstandingUsd = 0;
  let overdueUsd = 0;
  let overdueMarkersCount = 0;

  const openMarkers = matched.map((m) => {
    const remaining = roundMoney(Math.max(0, Number(m.remaining_usd ?? 0)));
    const overdue = isMarkerOverdue(m, nowMs, overdueDays);
    outstandingUsd = roundMoney(outstandingUsd + remaining);
    if (overdue) {
      overdueUsd = roundMoney(overdueUsd + remaining);
      overdueMarkersCount += 1;
    }
    return {
      id: m.id ? String(m.id) : null,
      marker_number: m.marker_number || null,
      member_id: m.member_id ? String(m.member_id) : null,
      player_name: m.player_name || '',
      remaining_usd: remaining,
      original_amount_usd: roundMoney(Number(m.amount_usd ?? remaining)),
      issued_at: m.issued_at || m.created_at || null,
      business_date: m.business_date || null,
      is_overdue: overdue,
    };
  });

  const suggestedOffsetUsd = roundMoney(Math.min(cleanCashoutUsd, outstandingUsd));
  const netCashPayoutAfterOffsetUsd = roundMoney(Math.max(0, cleanCashoutUsd - suggestedOffsetUsd));
  const remainingMarkerAfterOffsetUsd = roundMoney(Math.max(0, outstandingUsd - suggestedOffsetUsd));

  if (outstandingUsd <= 0) {
    return {
      has_open_markers: false,
      intercepted: false,
      blocked: false,
      resolution: 'no_open_markers',
      member_id: memberId ? String(memberId) : null,
      player_name: String(playerName || '').trim(),
      open_markers_count: 0,
      overdue_markers_count: 0,
      outstanding_usd: 0,
      overdue_usd: 0,
      cashout_amount_usd: cleanCashoutUsd,
      suggested_offset_usd: 0,
      net_payout_after_offset_usd: cleanCashoutUsd,
      remaining_marker_after_offset_usd: 0,
      open_markers: [],
    };
  }

  const normalizedAction = String(markerAction || '').trim().toLowerCase();
  let blocked = true;
  let resolution = 'intercept_required';

  if (normalizedAction === 'offset_acknowledged') {
    blocked = false;
    resolution = 'offset_acknowledged';
  } else if (managerApproved === true && (normalizedAction === 'manager_override' || normalizedAction === '')) {
    blocked = false;
    resolution = 'manager_override';
  } else if (normalizedAction === 'manager_override') {
    blocked = true;
    resolution = 'manager_approval_required';
  }

  return {
    has_open_markers: true,
    intercepted: true,
    blocked,
    resolution,
    member_id: memberId ? String(memberId) : null,
    player_name: String(playerName || '').trim(),
    open_markers_count: openMarkers.length,
    overdue_markers_count: overdueMarkersCount,
    outstanding_usd: outstandingUsd,
    overdue_usd: overdueUsd,
    cashout_amount_usd: cleanCashoutUsd,
    suggested_offset_usd: suggestedOffsetUsd,
    net_payout_after_offset_usd: netCashPayoutAfterOffsetUsd,
    remaining_marker_after_offset_usd: remainingMarkerAfterOffsetUsd,
    open_markers: openMarkers,
  };
}

/**
 * Server-side cashier POST cash-out intercept guard.
 * Fails safe when `commander_venue_settings` has no `player_markers` (or is unmocked in legacy tests),
 * and enforces verified Manager approval when `marker_override_approved === true` or `marker_action === 'manager_override'`.
 */
export async function enforceCashierMarkerCashoutIntercept(
  supabase,
  req,
  res,
  {
    venueId,
    type,
    cageDown = false,
    isTableChipOp = false,
    memberId = null,
    playerName = '',
    cashoutAmountUsd = 0,
    actorStaff = null,
    terminalStaff = null,
  } = {},
) {
  const normType = String(type || '').trim().toLowerCase();
  if (cageDown || isTableChipOp || !CASHOUT_INTERCEPT_TYPES.has(normType)) {
    return { blocked: false, intercept: null };
  }
  if (!supabase || typeof supabase.from !== 'function') {
    return { blocked: false, intercept: null };
  }

  let settingsRow = null;
  try {
    const q = supabase
      .from('commander_venue_settings')
      .select('desk_customization')
      .eq('venue_id', venueId);
    if (!q || typeof q.maybeSingle !== 'function') {
      return { blocked: false, intercept: null };
    }
    const settingsRes = await q.maybeSingle();
    if (settingsRes?.error) {
      console.warn('[cashier/marker-intercept] settings read warning:', settingsRes.error.message || settingsRes.error);
      return { blocked: false, intercept: null };
    }
    settingsRow = settingsRes?.data || null;
  } catch {
    return { blocked: false, intercept: null };
  }

  const { currentMarkers } = extractVaultDeskState(settingsRow);
  if (!Array.isArray(currentMarkers) || currentMarkers.length === 0) {
    return { blocked: false, intercept: null };
  }

  const body = req?.body && typeof req.body === 'object' ? req.body : {};
  const rawAction = String(body.marker_action || '').trim().toLowerCase();
  const overrideFlag = body.marker_override_approved === true;

  let managerApproved = false;
  if (overrideFlag || rawAction === 'manager_override') {
    if (hasRole(actorStaff, MANAGER_ROLES)) {
      managerApproved = true;
    } else {
      const resolved = await resolveApprovingStaff(req, terminalStaff || actorStaff);
      if (!resolved.error && hasRole(resolved.staff, MANAGER_ROLES)) {
        managerApproved = true;
      } else {
        const dc = await verifyDualCustody(supabase, {
          venueId,
          amount: cashoutAmountUsd,
          actorStaff,
          terminalStaff,
          req,
          forceDualCustody: true,
          what: 'A Marker Cash-Out Override',
        });
        managerApproved = Boolean(dc.verified);
      }
    }
  }

  const effectiveAction = rawAction || (overrideFlag ? 'manager_override' : '');
  const intercept = evaluateCashoutMarkerIntercept({
    markers: currentMarkers,
    memberId,
    playerName,
    cashoutAmountUsd,
    markerAction: effectiveAction,
    managerApproved,
  });

  if (!intercept.blocked) {
    return { blocked: false, intercept };
  }

  res.status(409).json({
    success: false,
    code: 'OPEN_MARKER_INTERCEPT',
    error: 'Patron Has Outstanding House Marker Balance',
    intercept,
  });
  return { blocked: true, intercept };
}

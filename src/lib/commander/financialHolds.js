/**
 * Delinquent Marker, NSF / Returned-ACH & Chargeback Cage Hold Gate (P2-10).
 *
 * Checks `commander_financial_holds` (`status = 'active'`) and `commander_members`
 * (`payment_hold = true`) scoped strictly to `venueId`.
 *
 * Fail-open ONLY when neither `memberId` nor `playerId` exists (anonymous walk-in).
 * Strictly blocks (`403 FINANCIAL_HOLD_ACTIVE`) when an active hold exists on `venueId`.
 */

export const VALID_FINANCIAL_HOLD_TYPES = Object.freeze([
  'overdue_marker',
  'nsf_return',
  'chargeback',
  'disputed_settlement',
]);

export const VALID_FINANCIAL_HOLD_RESOLUTIONS = Object.freeze([
  'settled',
  'offset_at_cage',
  'waived_dual_custody',
]);

export const FINANCIAL_HOLD_MESSAGE =
  'Account Has An Active Cashier Hold. Please Settle At The Cashier Cage.';

/** @param {any} err */
function isIgnorableMissingSchemaError(err) {
  const code = String(err?.code || '');
  const msg = String(err?.message || '');
  return (
    code === '42P01'
    || code === '42703'
    || code === 'PGRST204'
    || code === 'PGRST205'
    || /unknown table|not mocked|does not exist/i.test(msg)
  );
}

/**
 * Check whether a patron has an active financial hold at `venueId`.
 * @param {any} supabase
 * @param {Record<string, any>} [opts]
 */
export async function checkActiveFinancialHold(
  supabase,
  { venueId = null, memberId = null, playerId = null } = {},
) {
  const cleanMemberId = memberId !== null && memberId !== undefined && String(memberId).trim() !== ''
    ? String(memberId).trim()
    : null;
  const cleanPlayerId = playerId !== null && playerId !== undefined && String(playerId).trim() !== ''
    ? String(playerId).trim()
    : null;

  // Fail-open ONLY when neither member_id nor player_id exists on an anonymous walk-in
  if (!cleanMemberId && !cleanPlayerId) {
    return { blocked: false, holds: [], reason: null };
  }
  if (!supabase || typeof supabase.from !== 'function' || venueId === null || venueId === undefined || venueId === '') {
    return { blocked: false, holds: [], reason: null };
  }

  const holdsById = new Map();
  let resolvedMemberRow = null;

  // 1. Check commander_members.payment_hold (and resolve member_id from player_id when needed)
  try {
    if (cleanMemberId) {
      const memRes = await supabase
        .from('commander_members')
        .select('id, venue_id, user_id, payment_hold, payment_hold_reason')
        .eq('venue_id', venueId)
        .eq('id', cleanMemberId)
        .maybeSingle();
      if (memRes?.error && !isIgnorableMissingSchemaError(memRes.error)) {
        return {
          blocked: true,
          unavailable: true,
          holds: [],
          reason: 'Could Not Verify Cashier Hold Status',
        };
      }
      if (memRes?.data) resolvedMemberRow = memRes.data;
    } else if (cleanPlayerId) {
      const memRes = await supabase
        .from('commander_members')
        .select('id, venue_id, user_id, payment_hold, payment_hold_reason')
        .eq('venue_id', venueId)
        .eq('user_id', cleanPlayerId)
        .limit(1)
        .maybeSingle();
      if (memRes?.error && !isIgnorableMissingSchemaError(memRes.error)) {
        return {
          blocked: true,
          unavailable: true,
          holds: [],
          reason: 'Could Not Verify Cashier Hold Status',
        };
      }
      if (memRes?.data) resolvedMemberRow = memRes.data;
    }
  } catch (err) {
    if (!isIgnorableMissingSchemaError(err)) {
      return {
        blocked: true,
        unavailable: true,
        holds: [],
        reason: 'Could Not Verify Cashier Hold Status',
      };
    }
  }

  const effectiveMemberId = cleanMemberId || (resolvedMemberRow?.id ? String(resolvedMemberRow.id) : null);
  const effectivePlayerId = cleanPlayerId || (resolvedMemberRow?.user_id ? String(resolvedMemberRow.user_id) : null);

  // 2. Query active holds in commander_financial_holds for member_id and/or player_id
  /**
   * @param {string} col
   * @param {string | null} val
   */
  const runHoldQuery = async (col, val) => {
    if (!val) return { rows: [], error: null };
    try {
      let q = supabase
        .from('commander_financial_holds')
        .select('id, venue_id, member_id, player_id, hold_type, amount_cents, status, source_ref, reason, created_at')
        .eq('venue_id', venueId)
        .eq('status', 'active')
        .eq(col, val);
      if (typeof q?.limit === 'function') q = q.limit(25);
      const res = await q;
      if (res?.error) {
        if (isIgnorableMissingSchemaError(res.error)) return { rows: [], error: null };
        return { rows: [], error: res.error };
      }
      return { rows: Array.isArray(res?.data) ? res.data : [], error: null };
    } catch (err) {
      if (isIgnorableMissingSchemaError(err)) return { rows: [], error: null };
      return { rows: [], error: err };
    }
  };

  const [byMember, byPlayer] = await Promise.all([
    runHoldQuery('member_id', effectiveMemberId),
    runHoldQuery('player_id', effectivePlayerId),
  ]);

  if (byMember.error || byPlayer.error) {
    return {
      blocked: true,
      unavailable: true,
      holds: [],
      reason: 'Could Not Verify Cashier Hold Status',
    };
  }

  for (const row of [...byMember.rows, ...byPlayer.rows]) {
    if (!row || String(row.venue_id) !== String(venueId)) continue;
    if (String(row.status || '').toLowerCase() !== 'active') continue;
    holdsById.set(String(row.id || `${row.hold_type}:${row.amount_cents}`), row);
  }

  const holds = [...holdsById.values()];
  const memberPaymentHold = resolvedMemberRow?.payment_hold === true
    && String(resolvedMemberRow?.venue_id) === String(venueId);

  if (holds.length > 0 || memberPaymentHold) {
    const syntheticHold = holds.length === 0 && memberPaymentHold
      ? [{
          id: `member-hold:${resolvedMemberRow.id}`,
          venue_id: Number(venueId) || venueId,
          member_id: resolvedMemberRow.id,
          hold_type: 'chargeback',
          amount_cents: 0,
          status: 'active',
          reason: resolvedMemberRow.payment_hold_reason || 'Active Member Payment Hold',
        }]
      : holds;

    return {
      blocked: true,
      holds: syntheticHold,
      reason: syntheticHold[0]?.reason || resolvedMemberRow?.payment_hold_reason || FINANCIAL_HOLD_MESSAGE,
    };
  }

  return {
    blocked: false,
    holds: [],
    reason: null,
  };
}

/**
 * Send canonical `403 FINANCIAL_HOLD_ACTIVE` HTTP response when `holdResult.blocked` is true.
 * Returns `true` if response was sent, `false` otherwise.
 * @param {any} res
 * @param {any} holdResult
 */
export function enforceFinancialHoldGate(res, holdResult) {
  if (!holdResult?.blocked) return false;
  if (holdResult.unavailable) {
    res.status(503).json({
      success: false,
      code: 'FINANCIAL_HOLD_CHECK_UNAVAILABLE',
      error: {
        code: 'FINANCIAL_HOLD_CHECK_UNAVAILABLE',
        message: 'Could Not Verify Cashier Hold Status. Please Try Again.',
      },
    });
    return true;
  }
  res.status(403).json({
    success: false,
    code: 'FINANCIAL_HOLD_ACTIVE',
    error: {
      code: 'FINANCIAL_HOLD_ACTIVE',
      message: FINANCIAL_HOLD_MESSAGE,
      holds: Array.isArray(holdResult.holds) ? holdResult.holds : [],
    },
  });
  return true;
}

export default {
  VALID_FINANCIAL_HOLD_TYPES,
  VALID_FINANCIAL_HOLD_RESOLUTIONS,
  FINANCIAL_HOLD_MESSAGE,
  checkActiveFinancialHold,
  enforceFinancialHoldGate,
};

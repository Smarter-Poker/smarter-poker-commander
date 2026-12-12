/**
 * Comp Redemption Eligibility Guard (self-exclusion and ban enforcement).
 *
 * Refuses comp redemption (desk, player self-service, or kiosk) when:
 *   1. The club member has membership_status in ('banned', 'suspended', 'self_excluded')
 *      or carries an active [SELF_EXCLUSION:...] note tag.
 *   2. Any active, unlifted, unexpired row in commander_self_exclusions matches
 *      the member_id OR the linked commander_members.user_id (or playerId) for
 *      this venue or globally (scope network / global).
 *
 * Fails closed (unavailable: true -> HTTP 503) if the exclusion lookup fails.
 */
import {
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
  evaluateMemberExclusionRecord,
  exclusionAppliesToVenue,
} from './selfExclusionGuard';

const GLOBAL_EXCLUSION_SCOPES = new Set(['network', 'global', 'all']);

function appliesToVenueOrGlobal(row, venueId) {
  if (!row) return false;
  const scope = String(row.scope || '').trim().toLowerCase();
  if (GLOBAL_EXCLUSION_SCOPES.has(scope)) return true;
  return exclusionAppliesToVenue(row, venueId);
}

/**
 * Check whether a member / player is eligible to redeem comps at `venueId`.
 * Returns:
 *   { allowed: true }
 *   or { allowed: false, status: 403 | 503, code: 'PLAYER_BANNED' | 'PLAYER_EXCLUDED' | 'EXCLUSION_CHECK_UNAVAILABLE', error: string, ... }
 */
export async function checkCompRedemptionEligibility(
  supabase,
  { venueId = null, member = null, playerId = null, nowMs = Date.now() } = {}
) {
  // 1. Check member record status and note-level self-exclusion first
  if (member && typeof member === 'object') {
    const status = String(member.membership_status || 'active').trim().toLowerCase();
    if (status === 'banned') {
      return {
        allowed: false,
        status: 403,
        code: 'PLAYER_BANNED',
        error: 'Member Is Banned - Cannot Redeem Comps',
      };
    }
    if (status === 'suspended') {
      return {
        allowed: false,
        status: 403,
        code: 'PLAYER_BANNED',
        error: 'Membership Is Suspended - Cannot Redeem Comps',
      };
    }
    const memberVerdict = evaluateMemberExclusionRecord({ member, nowMs });
    if (memberVerdict.excluded) {
      return {
        allowed: false,
        status: 403,
        code: 'PLAYER_EXCLUDED',
        error: 'Player Has An Active Self-Exclusion And Cannot Redeem Comps',
        exclusion_type: memberVerdict.exclusion_type,
        expires_at: memberVerdict.expires_at,
      };
    }
  }

  if (!supabase) {
    return { allowed: true };
  }

  const memberId = member?.id ? String(member.id) : null;
  const playerIds = [...new Set(
    [member?.user_id, member?.id, playerId]
      .filter((v) => v !== null && v !== undefined && String(v).trim() !== '')
      .map((v) => String(v).trim())
  )];

  if (!memberId && playerIds.length === 0) {
    return { allowed: true };
  }

  const queries = [];
  if (memberId) {
    queries.push(
      supabase
        .from('commander_self_exclusions')
        .select('id, member_id, player_id, venue_id, exclusion_type, exclusion_status, scope, reason, expires_at, lifted_at')
        .eq('member_id', memberId)
        .is('lifted_at', null)
        .limit(20)
    );
  }
  if (playerIds.length > 0) {
    queries.push(
      supabase
        .from('commander_self_exclusions')
        .select('id, member_id, player_id, venue_id, exclusion_type, exclusion_status, scope, reason, expires_at, lifted_at')
        .in('player_id', playerIds)
        .is('lifted_at', null)
        .limit(20)
    );
  }

  try {
    const results = await Promise.all(queries);
    for (const res of results) {
      if (res?.error) {
        console.warn('[compRedemptionGuard] self-exclusion lookup failed:', res.error.message || res.error);
        return {
          allowed: false,
          status: 503,
          code: 'EXCLUSION_CHECK_UNAVAILABLE',
          error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
        };
      }
      const rows = Array.isArray(res?.data) ? res.data : [];
      for (const row of rows) {
        if (!appliesToVenueOrGlobal(row, venueId)) continue;
        const verdict = evaluateMemberExclusionRecord({ exclusionRow: row, nowMs });
        if (verdict.excluded) {
          return {
            allowed: false,
            status: 403,
            code: 'PLAYER_EXCLUDED',
            error: 'Player Has An Active Self-Exclusion And Cannot Redeem Comps',
            exclusion_type: verdict.exclusion_type,
            expires_at: verdict.expires_at,
          };
        }
      }
    }
  } catch (err) {
    console.warn('[compRedemptionGuard] self-exclusion evaluation error:', err?.message || err);
    return {
      allowed: false,
      status: 503,
      code: 'EXCLUSION_CHECK_UNAVAILABLE',
      error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
    };
  }

  return { allowed: true };
}

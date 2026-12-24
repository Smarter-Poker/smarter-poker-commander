/**
 * Responsible Gaming auto-suppression (2026-12-14, Phase 5).
 *
 * One server-side answer to "may this member be encouraged to play more?".
 * A member is SUPPRESSED - no "play X more hours" nudge, no promo multiplier
 * banner, no bonus windows, no tier-up congratulations, no retention or
 * reminder text - when any of these is true:
 *   - an active self-exclusion or cool-off applies in this room
 *     (commander_self_exclusions, read through checkPlayerSelfExclusion, which
 *     also covers the [SELF_EXCLUSION:...] note tag and the member's status);
 *   - the member's status is suspended, banned, excluded or self_excluded;
 *   - the member set a voluntary spending, loss, session or time limit, or a
 *     cooling-off preference (an enabled commander_spending_limits row with any
 *     limit above zero or cooling_off_enabled);
 *   - any of those reads fails. The check FAILS CLOSED: an unknown answer is
 *     suppressed, never encouraged.
 *
 * The public tier ladder with no member attached is not member encouragement
 * and is not gated here (the TV ladder and the Check My Rewards ladder stay).
 */
import { checkPlayerSelfExclusion, evaluateMemberSelfExclusionNotes } from './selfExclusionGuard';

export const RG_SUPPRESSED_STATUSES = Object.freeze(['suspended', 'banned', 'excluded', 'self_excluded']);
const LIMIT_KEYS = ['daily_limit', 'weekly_limit', 'monthly_limit', 'session_limit', 'loss_limit', 'time_limit_hours', 'session_duration_limit'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True when a spending-limit row is an active voluntary limit or cool-off. */
export function isActiveVoluntaryLimit(row) {
  if (!row || typeof row !== 'object' || row.enabled === false) return false;
  if (row.cooling_off_enabled === true) return true;
  return LIMIT_KEYS.some((k) => Number(row[k]) > 0);
}

/**
 * Pure verdict from what was read. `failed` (any read error) suppresses.
 * @returns {{ suppressed: boolean, reason: string|null }}
 */
export function evaluateRgSuppression({ member = null, exclusion = null, limitRows = [], failed = false, nowMs = Date.now() } = {}) {
  if (failed) return { suppressed: true, reason: 'check_unavailable' };
  if (!member || typeof member !== 'object') return { suppressed: true, reason: 'member_unknown' };
  const status = String(member.membership_status || '').trim().toLowerCase();
  if (RG_SUPPRESSED_STATUSES.includes(status)) return { suppressed: true, reason: 'member_status' };
  if (evaluateMemberSelfExclusionNotes(member, nowMs).excluded) return { suppressed: true, reason: 'self_exclusion' };
  if (exclusion?.unavailable) return { suppressed: true, reason: 'check_unavailable' };
  if (exclusion?.excluded) {
    const type = String(exclusion.exclusion_type || '').toLowerCase();
    return { suppressed: true, reason: type.includes('cool') ? 'cool_off' : 'self_exclusion' };
  }
  if ((Array.isArray(limitRows) ? limitRows : []).some(isActiveVoluntaryLimit)) return { suppressed: true, reason: 'voluntary_limit' };
  return { suppressed: false, reason: null };
}

/**
 * Read and decide for one member of one room. `member` may be passed when the
 * caller already holds the row (it needs id, venue_id, user_id,
 * membership_status, notes); otherwise it is read here. Never throws.
 * @returns {Promise<{ suppressed: boolean, reason: string|null }>}
 */
export async function checkRgSuppression(sb, { venueId, memberId, member = null, nowMs = Date.now() } = {}) {
  try {
    if (!sb || typeof sb.from !== 'function') return evaluateRgSuppression({ failed: true });
    let row = member;
    const needsRead = !row || !('membership_status' in row) || !('notes' in row) || !('user_id' in row);
    if (needsRead) {
      if (!memberId || !UUID.test(String(memberId))) return evaluateRgSuppression({ member: null });
      const { data, error } = await sb.from('commander_members')
        .select('id, venue_id, user_id, membership_status, notes')
        .eq('id', String(memberId)).eq('venue_id', Number(venueId)).maybeSingle();
      if (error) return evaluateRgSuppression({ failed: true });
      row = data;
    }
    if (!row) return evaluateRgSuppression({ member: null });

    const early = evaluateRgSuppression({ member: row, nowMs });
    if (early.suppressed) return early;

    const exclusion = await checkPlayerSelfExclusion(sb, {
      venueId,
      memberId: row.id,
      playerId: row.user_id || null,
    });
    if (exclusion?.excluded || exclusion?.unavailable) return evaluateRgSuppression({ member: row, exclusion, nowMs });

    const ids = [row.id, row.user_id].filter(Boolean).map(String).filter((v) => UUID.test(v));
    const reads = [
      sb.from('commander_spending_limits').select('*').in('player_id', ids).limit(20),
      sb.from('commander_spending_limits').select('*').in('member_id', ids).limit(20),
    ];
    const results = await Promise.all(reads);
    const rows = [];
    for (const r of results) {
      if (r?.error) {
        // A deployment without member_id on limits still answers on player_id.
        if (String(r.error.code || '') === '42703') continue;
        return evaluateRgSuppression({ failed: true });
      }
      if (Array.isArray(r?.data)) rows.push(...r.data);
    }
    return evaluateRgSuppression({ member: row, exclusion, limitRows: rows, nowMs });
  } catch {
    return evaluateRgSuppression({ failed: true });
  }
}

/**
 * A member-facing play_rewards summary with every encouragement removed: no
 * next tier, no points or hours to it, no promo multiplier, no tier-up
 * celebration. Tier, points, hours and the current perk stay (they are the
 * member's own record, not a nudge).
 */
export function stripRewardsEncouragement(rewards) {
  if (!rewards || typeof rewards !== 'object') return rewards;
  const out = { ...rewards };
  delete out.recent_tier_up;
  out.next_tier = null;
  out.next_tier_label = null;
  out.points_to_next = 0;
  out.hours_to_next = 0;
  out.promo_multiplier = 1;
  out.promo_multiplier_label = '';
  out.encouragement_suppressed = true;
  return out;
}

/** The public ladder as shown beside a suppressed member: no bonus or promo prompts. */
export function stripLadderEncouragement(ladder) {
  if (!ladder || typeof ladder !== 'object') return ladder;
  return {
    ...ladder,
    promo_multiplier: 1,
    promo_multiplier_label: '',
    bonus_windows: [],
    game_multipliers: [],
    streak_days: 0,
    streak_bonus: 0,
    referral_bonus: 0,
    birthday_bonus: 0,
    season_reset: null,
    encouragement_suppressed: true,
  };
}

/**
 * Starting membership for a new or imported member.
 *
 * QA 2026-12-07 (O-8): every new and imported member was given an active Daily
 * or Weekly membership with no payment and no expiry, so the room appeared to
 * have sold plans it never sold. A member now starts on 'standard' (no paid
 * plan, shown as "No Plan"). A paid tier is kept only when it arrives with its
 * expiry date (an import of an existing plan, or a plan sold at sign-up);
 * gold/platinum/vip are room status tiers, not time plans, and are kept.
 */
export const NO_PLAN_TIER = 'standard';
const TIME_PLAN_TIERS = new Set(['daily', 'weekly', 'monthly', 'yearly']);
const STATUS_TIERS = new Set(['standard', 'gold', 'platinum', 'vip']);

export function startingMembershipTier(rawTier, expiresAt) {
  const tier = String(rawTier || '').trim().toLowerCase();
  if (STATUS_TIERS.has(tier)) return tier;
  if (TIME_PLAN_TIERS.has(tier) && expiresAt) return tier;
  return NO_PLAN_TIER;
}

// Account standing also governs non-plan activities. A usable account alone
// does not establish a current membership period.
export function membershipPlanStatus(member, now = Date.now()) {
  const status = member?.membership_status;
  if (status !== 'active') return status;
  const tier = member.membership_tier;
  if (!TIME_PLAN_TIERS.has(tier) && tier !== 'vip') return null;
  if (member.membership_expires) {
    const end = Date.parse(member.membership_expires);
    if (!Number.isFinite(end)) return 'inactive';
    if (end <= now) return 'expired';
  } else if (TIME_PLAN_TIERS.has(tier)) {
    return 'inactive';
  }
  return 'active';
}

export function filterCurrentPlans(query, nowIso, expiringSoon) {
  const plans = query.eq('membership_status', 'active').in('membership_tier', [...TIME_PLAN_TIERS, 'vip']);
  if (expiringSoon) return plans.gt('membership_expires', nowIso);
  return plans.or(`membership_expires.gt.${nowIso},and(membership_expires.is.null,membership_tier.eq.vip)`);
}

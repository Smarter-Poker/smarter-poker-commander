/**
 * Lightweight earned-reward boundary helpers split from venueRewards.js so
 * high-traffic screens (such as /commander/cashier) do not bundle the full
 * reward templates, customizer fields, or palette normaliser on first load.
 * src/lib/commander/venueRewards.js re-exports every symbol here.
 */

export const REWARD_TIERS = Object.freeze(['Standard', 'Gold', 'Platinum', 'VIP']);
export const ALL_REWARD_TIERS = Object.freeze(['Standard', 'Gold', 'Platinum', 'VIP', 'Tier5']);
export const STANDARD_MEMBERSHIP_PERIODS = Object.freeze(['daily', 'weekly', 'monthly', 'yearly']);

// Matches the database's active-plan boundary. Names and slugs can use separators.
const REWARD_PLAN = /^(?:standard|gold|platinum|vip)(?:[\s_-]+(?:reward|rewards|member|membership|plan|pass|tier|status|perks|access|club|card|level))*$/i;

export function isEarnedRewardPlan({ tier, name } = {}) {
  return [tier, name].some((value) => typeof value === 'string' && REWARD_PLAN.test(value.trim()));
}
